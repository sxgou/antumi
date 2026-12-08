# 鸿蒙 PC：宿主随登录自动启动（方案 A）设计

> 状态：已批准。日期：2026-12-05。本文承接 [[2026-12-04-harmonyos-pc-outhost-design]]：宿主已在沙箱外，但每次开机仍需用户在终端先运行 `sh ~/.antumi/bin/antumi-host`。

## 1. 意图

应用启动时只读 `~/.antumi/host.json` 连接宿主，宿主不在就停在提示页。希望在用户登录桌面后宿主自动在后台跑起来，打开应用即可用，不再需要先开终端。

## 2. 目标 / 非目标 / 反目标

目标：

- 登录后宿主自动启动，无需终端、无需点击。
- 保留现有手动启动方式，两者可共存。
- 已有宿主在跑时，自动启动不产生第二个宿主。
- 自动路径绝不持久化宿主标准输出（其中含带 core token 的地址）。

非目标：

- 不在应用里启动/停止宿主（沙箱限制，见 4.4）。
- 不改宿主、core、daemon 的启动协议与日志。
- 不做 Windows / macOS 的启动项。

反目标：

- 为了自启放宽 `~/.antumi` 或 `~/.config` 的权限。
- 为了自启把宿主输出写进任何文件。

## 3. 已知事实与约束

设备实测（2026-12-05）：

- 没有 systemd / gnome；`/etc/xdg` 不存在；`~/.config/autostart` 尚不存在。
- 运行中的桌面是 `com.hmflow.twindesk`（pid 54235，uid **20020284**）；它的 `/proc/54235/environ` 拒绝读取，所以既不知道它的 `XDG_CONFIG_HOME`，也**未验证**它是否读取 `~/.config/autostart`。这是本方案的关键未知，重启一次即可判定。
- 终端会话（hishell）uid 为 **20020074**；`~/.antumi`、`~/.config` 属 `20001006:file_manager`。`~/.config` 是 `2771`（other 只有穿越权限）。
- `~/.config` 下已有「`.desktop` 的 `Exec` 指向家目录脚本」的先例（`claude-code-url-handler.desktop` → `~/.local/bin/claude`），但没有证据表明桌面会执行它。
- `~/.antumi/bin/antumi-host` 是 `0660`，other 不可读；`~/.harmonybrew/opt/node@24/bin/node` 是 `0770`，other 不可执行；`~/.antumi/runtime/current`、`runtime/versions/<ver>/backend/host.mjs` 为 `0660`/`0664`。**若桌面以 20020284 启动且该 uid 不在 `file_manager` 组，这些文件都读不到，方案 A 即失败。**
- 单例风险：`listenWeb` 在首选端口被占用时会静默回退到临时端口，`writeHostFile` 没有「已在运行」保护。第二个宿主会改写 `host.json` 并再起一套 core/daemon。
- 宿主启动时向 stdout 打印 `[antumi] host listening at http://127.0.0.1:<port>/?...token=...`。该输出曾泄漏进 `~/.antumi/logs/host.log`。

## 4. 方案与取舍

| 方案 | 做法 | 取舍 |
|---|---|---|
| **A（选定）** | `~/.config/autostart/antumi-host.desktop` 指向启动器的 `--autostart` 模式 | 唯一真正「随登录」；依赖桌面是否读该目录、以及它的启动 uid 权限 |
| B | 在桌面/文件管理器放一个可点启动项 | 每次会话点一下；且若走桌面的执行器，同样有 uid 权限问题 |
| C | 在登录 shell 的启动文件里调用同一 `--autostart` | 打开任意终端即自动启动；不需要终端时不会发生 |
| D | 由 HAP 直接拉起宿主 | 设备上 EXEC-POLICY 的 8 种路径全部失败，不可行 |

A 失败时的退路是 **C + B'**：C 覆盖「先开终端再用应用」的日常；B' 是 `Terminal=true` 的启动项，点一下开终端并启动宿主，绕开桌面 uid 的权限限制。

## 5. 设计

只改 `packages/harmony-pc/scripts/antumi-host.sh`（随 HAP 导出到 `~/.antumi/bin/antumi-host`），新增两个模式。不加锁文件、不加常驻进程。

### 5.1 `antumi-host --autostart`

1. `HOME` 未设置时，从脚本所在目录向上找到第一个含 `.antumi` 的目录作为 `HOME`（兼容副本位于 `~/.config/` 与原件位于 `~/.antumi/bin/` 两种深度）。
2. 用 `"$NODE" -e '<probe>' "$HOME/.antumi/host.json"` 探活：读 `webPort`，以 800ms 超时 TCP 连接 `127.0.0.1:webPort`；连上即 `exit 0`（已有宿主，什么都不做），任何失败即继续。
3. 否则按现有逻辑定位 runtime 与 node，然后
   `exec "$NODE" "$HOST" </dev/null >/dev/null 2>&1`。
4. 自动模式下所有提示写到 `/dev/null`，结果只用退出码表达：runtime 未导出、node 缺失都安静地 `exit 1`。

探活必须在启动前做：`host.json` 在 core 应答前不会写出，所以它存在且可连，就说明宿主活着。

### 5.2 `antumi-host --install-autostart`

由用户执行一次：

1. `mkdir -p "$HOME/.config/autostart"`，该目录 `chmod 0755`（`~/.config` 本身 2771，other 可穿越）。
2. 把**本脚本自身**逐字复制到 `"$HOME/.config/antumi-host-autostart"`，`chmod 0755`。原件 0660 不可读，所以自动路径必须用这份世界可读的副本。
3. 写 `"$HOME/.config/autostart/antumi-host.desktop"`（`chmod 0644`）：

```ini
[Desktop Entry]
Type=Application
Name=Antumi Host
Comment=Starts the Antumi host in the background
Exec=/system/bin/sh "<HOME>/.config/antumi-host-autostart" --autostart
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
```

`<HOME>` 是安装时的绝对路径。用 `/system/bin/sh` 的绝对路径，避免登录环境的 `PATH` 为空。`~/.config` 对 other 只可穿越，所以 `.desktop` 放在 `0755` 的子目录里、自身 `0644`。

4. 幂等：内容相同就不重写；权限总是校正。成功时打印一行 `Installed login autostart: <path>`（不含任何 token）；不需要 runtime 已导出。

### 5.3 应用侧

只改一处提示文案（`Index.ets`）：宿主不可达时，除现有的启动命令外，补一句「希望登录后自动启动，可运行 `sh ~/.antumi/bin/antumi-host --install-autostart`」。不在应用里写 `~/.config`：那段逻辑在这个设备上不可测，且沙箱写入结果同样未知。

### 5.4 副本的时效

副本是启动器的完整拷贝，它的契约只有「读 `runtime/current`、挑 node、exec 宿主」，与应用版本无关，因此应用升级不影响自启。仅当启动器自身逻辑改变时，需要重新运行一次 `--install-autostart`；README 写明。

### 5.5 并发

登录只触发一条入口，探活覆盖「用户又手动启动一次」的情况。两个登录会话同时拉起宿主的竞态未处理（现实中不存在），记为已知限制。

## 6. 验证

### 单元测试（`launcher.test.ts`，沿用现有 spawn 模式）

1. `--autostart` 安静启动：假 `host.mjs` 打印一行带 `token=` 的内容并写标记文件；断言退出码 0、stdout 与 stderr 均为空、标记文件存在、`ANTUMI_HOME` 正确。
2. 已有宿主时不启动第二个：测试进程监听一个端口并写入 `host.json`；断言假 `host.mjs` 未运行、输出为空、退出码 0。
3. `host.json` 指向无监听端口时照常启动：断言标记文件存在。
4. 安装结果：`.desktop` 含 `Exec=/system/bin/sh "<home>/.config/antumi-host-autostart" --autostart` 与 `Terminal=false`；副本内容与启动器源文件逐字相同；权限 `0755` / `0644`。
5. 安装幂等：连跑两次，内容不变、两次退出码 0；未导出 runtime 时也能安装。

运行：`node node_modules/vitest/vitest.mjs run packages/harmony-pc/src/host/launcher.test.ts`。

### 设备验证

1. 重新构建并安装 HAP（新启动器进入 rawfile），打开应用让 runtime 重新导出。
2. 终端运行 `sh ~/.antumi/bin/antumi-host --install-autostart`，用 `ls -l` 核对三个文件与权限。
3. 重启。
4. 不打开终端，直接打开 Antumi：能连上即方案 A 成立。记录宿主/node 进程的属主（`ps`）、`host.json` 的修改时间、`~/.antumi/logs` 的时间戳。
5. 连不上：先确认条目到底有没有被执行、以什么 uid 执行；**不反复试探权限**，把结论记进遗留事项，转到 C + B'。

## 7. 风险与未决

1. **桌面是否读取 `~/.config/autostart`**——未知，重启一次判定。
2. **启动 uid 的权限**——若以 20020284 且不在 `file_manager` 组，`node`、`runtime/current` 均不可读，A 失败。`/proc` 无权读取，无法预先确认；这是 A 最可能失败的地方。
3. 登录早期启动时 harmonybrew 可能尚未挂载，node 找不到。脚本安静退出，不重试（本设计不做延迟重试）。
4. 启动器逻辑变化后副本过期，需重跑 `--install-autostart`。
5. 两个会话同时登录的竞态（见 5.5）。

## 8. 文档与变更记录

- `packages/harmony-pc/README.md`：第一次运行改为「终端执行一次 `--install-autostart`，此后登录自启」，保留手动命令与副本时效说明。
- `packages/harmony-pc/VERIFY.md`：加入自启验证步骤（含重启与属主记录）。
- `CHANGELOG.md` 的 `### 改进`：一句用户可见说明。仅当设备上验证通过后才写。
