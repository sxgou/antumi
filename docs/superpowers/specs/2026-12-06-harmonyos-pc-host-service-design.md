# 鸿蒙 PC：宿主作为系统/用户级服务（方案 B）设计

> 状态：待批准。日期：2026-12-06。承接 [[2026-12-05-harmonyos-pc-host-autostart-design]]（方案 A）。
> 用户选定 B：在系统侧一次性安装一个真正的用户级/登录服务，由它启动宿主；应用只做客户端。
> 本文结论：**本机当前没有任何可安装的登录/开机触发点**。下面记录证据、唯一可能的一次性 root 通道、需要系统侧提供的能力，以及仓库侧现在就能落地的那一半。

## 1. 意图

打开应用即可用：不需要先开终端，也不要求终端一直开着。B 的做法是让宿主成为登录/开机服务，与任何终端会话和应用的 cgroup 都无关；应用只连接 `127.0.0.1`。

## 2. 目标 / 非目标 / 反目标

目标：

- 登录后宿主自动运行，不需要终端。
- 关闭所有终端不影响宿主、core、daemon 与 Agent。
- 应用保持纯客户端，不启动任何进程。
- 已有宿主在跑时不产生第二个。

非目标：

- 不改宿主、core、daemon 的启动协议与日志。
- 不为自启放宽 `~/.antumi` / `~/.config` 的权限。
- 不持久化宿主输出（其中含带 token 的页面地址）。

反目标：

- 依赖用户每次开机手动打开终端。
- 要求某个终端窗口常驻。

## 3. 已知事实与约束（2026-12-06 本机实测）

**没有可写的登录/开机钩子：**

- 桌面 `com.hmflow.twindesk` 不执行 `~/.config/autostart/*.desktop`（探针标记文件不存在，见 AUTOSTART-LIMITS §1）。
- `/system` 是 erofs 只读；`/system/etc/init` 连列目录都 Permission denied，root 也不能在只读分区加 init 服务。
- `/etc/profile` 是符号链接 → `/data/service/el1/public/startup/profile`：root 拥有、`0645`，所在目录 `drwx--x--x root:root`，用户不可写；而且它只是登录 shell 的 profile，系统开机不读它。
- 没有 systemd / systemctl / launchd / cron。harmonybrew 的 `brew services` 只有 launchd 与 systemctl 两个后端（`services/system/systemctl.rb`，`services/system.rb` 里没有其他分支），本机两者都不存在。
- `/data/service/el1/startup/*` 是 appspawn 的共享内存目录，不是配置钩子。
- HNP：`hnp.json` 只有 `install.links`，没有服务/启动字段；`/system/bin/hnp` 是 `hnp_exec`，直接执行 Permission denied。`const.startup.hnp.*` 参数不是用户可用的启动钩子。

**没有用户级服务身份：**

- `/etc/passwd` 里没有人类用户账号；桌面与终端都以应用沙箱 uid 表示，所有 shell 进程都在应用 cgroup 里。
- `bridge-watchdog.sh`、`hdc -m -s uds` 与宿主都被确认在 `com.huawei.hmos.hishell` 的 app cgroup（`pids:/100/.../app_11207`、`memory:/100/...`）。

**脱离 cgroup / 提权：**

- 移动 cgroup 需要 root。
- `/opt`、`/usr/local` 是 userdata hmfs、`nosuid`；`/system` 只读。因此不能放自定义 setuid helper。
- 唯一的一次性 root 通道是华为的 `/bin/sudo`（setuid root），用**屏幕锁密码**交互认证；无 tty 无法自动化（pty 下 `sudo -n` 挂起，setuid 子进程无法杀掉）。它是否支持 `NOPASSWD` 未验证。

**应用自身：**

- 应用不能在沙箱外 fork/exec（EXEC-POLICY 8 条路径全部失败）。
- 应用跨应用 `startAbility` 到 HiShell 未观察到生效（AUTOSTART-LIMITS §3）。

## 4. 方案与取舍

| 方案 | 做法 | 结论 |
|---|---|---|
| **B1** 系统/用户级登录服务 | 系统在登录/开机时用用户身份启动宿主 | 架构正确，但本机没有可安装的触发点（§3） |
| B2 `sudo` + 脱离 cgroup | 一次性 `sudo` 授权，登录 shell 里用 root 把宿主移出 HiShell 的 cgroup | 只解决「终端可关」，仍需每次开机开一次终端；`sudo` 需交互，`NOPASSWD` 未验证 |
| B3 应用内嵌 Node / native child | 宿主跑在应用进程里 | 仍不能 exec Agent（EXEC-POLICY T6），且关应用即停，触犯反目标 |
| B4 远程 core/daemon | 宿主在另一台机器，应用连网络 | 可行但改变产品形态，不是「本机开应用即用」 |

**选定：B1 是正确方向，但本机阻塞。** 仓库侧先做能做的（§5.1）；系统侧按 §5.3 提供任意一条后，现有启动器即可接入，无需改架构。

## 5. 设计

### 5.1 仓库侧现在能做的（小改动）

1. **确认等待页不会永久卡住。** 当前 `Index.ets` 已有 `startExpired`（15s）在轮询里清 `starting`，理论上会恢复；用户遇到的是旧版本现象。先在当前版本上验证：点「启用并启动」→ 若 HiShell 未拉起，15s 后应出现手动命令且按钮恢复。若在真机上仍卡住（例如后台冻结导致轮询不跑），再加一个不依赖轮询的兜底：给 `openLoginShell` 包一层超时，到时清 `starting`。纯逻辑放 `StartWatch.ts`，先写失败测试。
2. **保留 `--install-autostart`**（`.zshrc` 标记块）——它仍是本机唯一可用的自动启动方式，也是 §5.3 第 4 条的现成实现。
3. **文档**：AUTOSTART-LIMITS 补充本轮证据（`/etc/profile` 权限、`brew services` 后端、`/etc/passwd`、`sudo` 交互、`hnp` 受限）。

### 5.2 不在仓库做

不写「安装系统服务」的代码：本机没有任何可写的目标位置，写了也无法验证。等系统侧能力就绪再设计安装方式。

### 5.3 系统侧契约（任意一条即可）

1. **登录执行 `~/.config/autostart/*.desktop`** 或等价的用户登录启动项，且以能读 `~/.antumi` 与 harmonybrew `node` 的 uid 执行；启动项必须丢弃宿主输出（含 token 的 URL），不能写日志。
2. **允许应用启动沙箱外目标**（HiShell 或进程），或提供向沙箱外启动进程的能力。
3. **允许用户进程脱离应用 cgroup**，或 HiShell 关闭时不杀其子进程，或提供用户级后台服务管理器（能读家目录下用户可写配置）。
4. **终端/登录 shell 的 `Exec` 型启动项**（打开任意终端即执行脚本，不依赖 `.zshrc`）。

接入方式：现有 `antumi-host --autostart` 已满足 1/3/4 的启动语义（探活、静默、`</dev/null`、不写日志）；系统侧只需触发它。

## 6. 验证

系统侧改动后：

1. 重启，登录桌面，**不打开终端**，直接打开应用。
2. 应直接连上宿主并载入看板；`ps -ef` 中宿主 uid 为桌面用户，`~/.antumi/host.json` 的 mtime 接近登录时间。
3. 关闭所有终端窗口，确认宿主仍在运行。
4. 若失败，记录触发点是否被执行、以什么 uid 执行；**不反复试探权限**。

仓库侧：`node node_modules/vitest/vitest.mjs run packages/harmony-pc` 与 `tsc -p packages/harmony-pc/tsconfig.json`。

## 7. 风险与未决

1. 系统侧是否提供上述任一条，未知；这是 B 能否成立的全部。
2. `sudo` 的 `NOPASSWD` 未验证；即使可用，也没有开机时触发点，只能解决「终端可关」。
3. 5.1 的超时兜底只是体验修复，不改变「仍需开一次终端」的现状。

## 8. 文档与变更记录

- `README.md`、`VERIFY.md`、`AUTOSTART-LIMITS.md` 指向本文。
- 按用户要求不主动提交；本文先留在工作区待审。
