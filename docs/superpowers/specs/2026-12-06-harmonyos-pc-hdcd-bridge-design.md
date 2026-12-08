# 鸿蒙 PC：经 hdc 通道自动拉起宿主（方案 C）设计

> 状态：待批准。日期：2026-12-06。承接 [[2026-12-06-harmonyos-pc-host-service-design]]（方案 B）的结论：本机没有可安装的登录/开机触发点。
> 本文给出一条**利用设备既有 hdcd** 的自动拉起链：应用通过本地 hdc 端口让系统 shell 替它打开 HiShell，登录 shell 再读 `~/.zshrc` 标记块启动宿主。
> 与方案 B 的区别：不依赖系统侧改动，今天就能实现「应用启动自动调起」；「终端关闭不断联」以秒级自动重建代替（宿主随 HiShell 的 cgroup 死亡在本机不可逃逸，见 §3.5）。

## 1. 意图

打开应用即可用：应用自己触发宿主启动，不需要用户打开或保持终端操作。宿主消失（终端被关、崩溃）时应用自动重建并重连。

## 2. 目标 / 非目标

目标：

- 重启后不开终端、直接点开应用，宿主自动启动（终端窗口会自动弹出一次，可最小化）。
- 终端被用户关闭后，应用在数秒内自动重建宿主并恢复连接，无需用户干预。
- 保留 `.zshrc` 标记块、手动命令与 15 秒等待页作为兜底。

非目标：

- 不追求宿主进程在 HiShell 关闭后存活——本机不可行（§3.5），改为自动重建。
- 不改宿主、core、daemon 的协议与日志。
- 不持久化通道输出（其中可能含带 token 的地址）。

## 3. 新事实（2026-12-06 本机实测）

1. **hdcd 常驻并可从本地任意进程到达。** 设备 hdcd 监听 `127.0.0.1:35161`（`persist.hdc.port`），重启后仍在。`hdc shell` 派生的进程为 uid 2000、`u:r:sh:s0`、**根 cgroup（`pids:/`、`memory:/` 等）**、init mount ns。detached 子进程在 hdc 会话结束后存活（实测：`setsid` 的 15 秒标记进程 PPID 1，会话关闭后标记文件照常写出）。
2. **TCP accept 无鉴权（按源码）。** OSS `daemon_tcp.cpp` 的 `AcceptClient` 接入后直接发 `SP_START_SESSION` 控制串，未见鉴权；TLS 只存在于其他模式。应用侧直连所需的 `ohos.permission.INTERNET` 已在 module.json5。应用直连握手是否被华为私有改动拦截，待 §6.1 验证。
3. **hdcd 上下文看不到用户家，不能运行宿主/agent。** `/storage/Users` 不存在于 init ns；`/storage/media/100`、`/mnt/user`、`/data/service/el2/100/hmdfs` 对 sh 域均 denied。因此 hdcd 只能当「系统侧触发器」，不能当宿主宿体。
4. **能 exec 家目录二进制的只有 `hishell_hap`（登录 shell 一族）与 `ide_hap`（DevEco）。** 当前宿主一族全部 uid 20020074、`hishell_hap`。应用（debug_hap）依旧 EPERM，EXEC-POLICY 结论不变——即使拿到华为二进制证书，应用内嵌宿主也跑不了 brew agent，outhost 架构仍是终局。
5. **宿主死于 HiShell 的 cgroup 清扫，用户态不可逃逸。** 宿主在全局 pid ns、PPID 1，关 HiShell 后死亡与 cgroup 归属一致；freezer/pids 各层级对用户态不可见或不可写，移动 cgroup 需 root。`setsid`/`nohup` 无效（与既有记录一致）。
6. **`aa start` 经 hdcd 可拉起应用，且在这台机器上是既有事实。** EXEC-POLICY 的复现步骤一直用 `hdc -t 127.0.0.1:35161 shell "aa start -a EntryAbility -b app.antumi.pc"` 启动应用。同理可拉起 HiShell——这绕过了应用自身 `startAbility` 被静默拦截的问题（AUTOSTART-LIMITS §3：应用上下文不行，系统 shell 上下文行）。

## 4. 方案

```mermaid
flowchart LR
    A[antumi HAP<br/>ArkTS socket] -->|hdc 协议<br/>127.0.0.1:35161| D[hdcd<br/>系统 shell]
    D -->|aa start| H[HiShell 登录 zsh]
    H -->|~/.zshrc 标记块| L[antumi-host --autostart]
    L --> C[宿主 / core / daemon]
    C --> J[(~/.antumi/host.json)]
    J --> W[应用连接 + focusSelf]
```

每一环的必要性：只有应用能感知「宿主该起了」（§3.6 的直连通道）；只有系统能打开 HiShell（§3.6）；只有登录 shell 能 exec brew 二进制（§3.4）；`.zshrc` 块保证幂等与兜底（既有）。

## 5. 设计

### 5.1 应用侧 HdcdClient（纯 ArkTS，@ohos.net.socket）

- 连接 `127.0.0.1:35161`，实现最小 hdc 会话握手 + 单个 shell 任务；协议按设备 hdcd 版本（`hdc -v`）对照 developtools_hdc 对应源码实现，不引入二进制依赖。
- 只发送固定命令：`aa start -a EntryAbility -b com.huawei.hmos.hishell`。命令不含用户输入，不回显、不落盘任何输出。
- 整体超时 3 秒；失败返回 false，交由上层兜底，禁止重试风暴。

### 5.2 启动编排（改造现有 openLoginShell 调用点）

冷启动或断连重建时按序：

1. 探测 `host.json` + core 端口（现状）→ 就绪直连。
2. 未就绪 → `HdcdClient` 拉起 HiShell → 沿用 15 秒轮询（`startExpired`）→ 就绪后 `focusSelf`。
3. 通道失败 → 尝试应用自身 `startAbility`（保留，未来系统版本可能放行）→ 仍失败显示手动命令（现状）。

### 5.3 断连自动重建

- HostClient 断开并探测确认宿主消失 → 走 5.2 第 2 步。去抖 10 秒，连续失败指数退避。
- 用户关终端的场景：几秒内终端窗口重新出现、宿主重建、应用重连并回到前台。产品文案明确「终端窗口需保持运行（可最小化）」。

### 5.4 不做

- 不用 hdcd 运行宿主、agent 或任何读用户数据的命令（§3.3）。
- 不在通道里传 token、文件或用户输入；不自动改开发者选项、tmode 配置。
- 不为等待页新增任何永久「正在启动」状态（沿用 15 秒过期）。

## 6. 验证

1. **先单独验证应用直连**：临时在设置页加「测试通道」按钮，执行 shell `id`，仅显示成功/失败状态（不显示输出）。若被鉴权或 netsys 拦截，本方案退化为现状 + 文档，不再强推。
2. 重启后不开终端直接点应用：应自动弹出终端、宿主启动、应用自动进入并回前台。
3. 手动关闭终端：应用应在 ~5–10 秒内自动重建宿主并恢复。
4. 已有宿主时重复触发：`--autostart` 探活退出，不产生第二个宿主。
5. 关闭开发者选项回归：通道失败，应用显示手动指引，不崩溃。

## 7. 风险与未决

1. 华为 hdcd 与 OSS 协议可能有私有差异或鉴权 → §6.1 先行，一票否决。
2. `aa start` 拉起 HiShell 的前台表现（窗口弹出、焦点抢占、重复触发时的标签页行为）需真机确认。
3. 该端口本质是本机无鉴权的 shell 面（任何本地应用可达），属设备既有姿态；仓库只使用固定的一条命令，并在 AUTOSTART-LIMITS 记录此观察，不扩大使用面。
4. 未来系统若提供真正的登录自启（AUTOSTART-LIMITS 的系统侧契约），此桥整体退役，恢复 `.zshrc` 单一路径。

## 8. 文档与变更记录

- 新增知识库笔记「HarmonyOS PC hdc 通道（hdcd）」（证据）；AUTOSTART-LIMITS 增补 §hdcd 通道。
- 实施时 CHANGELOG 记一行：应用可自行拉起后台服务，不再要求手动开终端。
