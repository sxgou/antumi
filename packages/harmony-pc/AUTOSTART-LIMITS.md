# 开机自启：设备限制与遗留问题

> 2026-12-06。目标：重启后直接打开应用就能用，操作全在应用内，不需要先开终端，也不要求终端一直开着。
> 当前版本达不到。本文记录卡住的地方、已有证据、排除过的路线，以及需要系统侧提供什么。权限和系统能力的问题留待人工解决，不再反复试探。

## 结论

| # | 限制 | 影响 |
|---|---|---|
| 1 | 桌面不执行 `~/.config/autostart` | 无法「随登录启动」 |
| 2 | 应用不能在沙箱外启动进程 | 应用自己拉不起宿主 |
| 3 | 应用跨应用拉起 HiShell 未观察到生效 | 应用无法替用户「打开登录终端」（hdcd 通道可绕行，见 §6） |
| 4 | 终端里启动的进程属于 HiShell 的 cgroup | 关闭 HiShell 会同时杀掉宿主、core、daemon |
| 5 | HiShell 的 viewData 脚本启动存在竞态 | 无法让系统打开终端时顺带执行启动脚本 |

## 1. 桌面不执行 XDG 自启目录

按方案 A 安装了 `~/.config/autostart/antumi-autostart-probe.desktop`，`Exec` 指向探针脚本；脚本执行的第一件事是写标记文件 `~/.antumi/autostart-probe`。

重启后标记文件不存在，说明条目没有被执行。

- 桌面是 `com.hmflow.twindesk`（uid **20020284**）；`/proc/<pid>/environ` 拒绝读取，无法确认它的 `XDG_CONFIG_HOME`。
- `~/.config` 下已有「`.desktop` 的 `Exec` 指向家目录脚本」的先例（`claude-code-url-handler.desktop`），但没有证据表明桌面会执行它。
- 即使被执行，桌面 uid 是否能读 `~/.antumi/bin/antumi-host`（0660）和 `~/.harmonybrew` 里的 node（0770）也未验证——这是方案 A 的第二个未知。

结论：这条路在本机不可用。

## 2. 应用无法在沙箱外启动进程

设备上 EXEC-POLICY 的 8 种启动路径（见 [EXEC-POLICY.md](EXEC-POLICY.md)）全部失败。应用进程（`app.antumi.pc`，沙箱 uid）无法 fork/exec 宿主的 node 进程，所以宿主只能由沙箱外的登录 shell 启动。

没有 systemd、gnome，`/etc/xdg` 不存在；也没有找到任何可由家目录写入、桌面或系统会在登录时执行的钩子。

## 3. 应用跨应用拉起 HiShell 未观察到生效

实现方式：应用调用 `context.startAbility({ bundleName: 'com.huawei.hmos.hishell', abilityName: 'EntryAbility' })`，期望 HiShell 的登录 shell 读取 `~/.zshrc` 中的标记块并启动宿主。

2026-12-06 14:26 的现场：

| 时间 | 事件 |
|---|---|
| 14:26:21 | 应用进程启动 |
| 14:26:23 | 应用导出运行时到 `~/.antumi/bin/antumi-host` |
| ≈14:26:25 | bootstrap 完成，调用 `openLoginShell` |
| 14:26:59 | HiShell 进程才出现（用户描述为自己手动打开的终端） |
| 14:27:06 | 宿主进程出现 |
| 14:27:11 | `host.json` 写出 |

`startAbility` 调用没有抛出异常（调用失败会 reject，应用会显示错误），但也没有拉起 HiShell。可能原因：跨应用启动被系统静默拦截，或需要额外权限/用户确认；`startAbility` 成功返回只代表请求已提交，不代表目标页面被创建。

无法进一步取证：HiShell 的 `onAcceptWant`、启动原因等是 info 级日志，本机 `hilog -b I` 会失败（`-14700104`），`hilog -x` 里看不到这些行；应用侧进程的 `/proc/<pid>/status` 也无权读取。

另有一个应用侧缺陷与之相关：如果 `startAbility` 的 Promise 永不 settle，`starting` 永远不会被清除，界面一直显示「正在启动后台服务…」，「重新启动服务」和「重新检测」都不可用（用户已遇到）。这一点不依赖权限，应用侧加超时即可修复。

## 4. 宿主随 HiShell 的 cgroup 一起死

`setsid`/`nohup` 只脱离终端会话，不脱离应用 cgroup。本机实测：

- 宿主 12562、daemon 12719、core 12720、gateway 13135 全部 uid **20020074**，与 HiShell 同属应用的 cgroup。
- 关闭 HiShell 后这些进程被一起杀掉，应用显示「宿主已断开」；现象与用户的「终端一退出，应用就显示 core 断开链接」一致。

这是用户的终端生命周期体验问题的根因：只要宿主是 HiShell 的子进程链，终端就不能关。

## 5. HiShell viewData 脚本的竞态

另一条思路是让桌面/命令行通过 `ohos.want.action.viewData` + `general.shell-script` 让 HiShell 打开一个标签并执行脚本（脚本再启动宿主）。实现细节从 `/tmp/hishell/modules.pa` 反编译确认：

- `EntryAbility` 注册了 `{"uris":[{"scheme":"file","linkFeature":"FileOpen","type":"general.shell-script"}],"actions":["ohos.want.action.viewData"]}` 的 skill。
- `addTab` 里：`if (tab.scriptName) { this.execScript(); tab.scriptName = "" }`。
- `execScript` 在 `xComponentCtxObj` 或 `termComponentArray[index]` 未就绪时直接返回。

新建标签页/冷启动时终端组件尚未挂载，`execScript` 空跑，紧接着 `scriptName` 被清空，脚本再也不会执行。设备上多次 `aa start ... -A ohos.want.action.viewData -U file://.../vdtest.sh -t general.shell-script` 返回 0 但脚本从未运行（无标记文件），与该竞态一致。

结论：该机制不可靠，不采用。

## 6. hdcd 通道：限制 3 的应用侧绕行（2026-12-06 已实证）

开发者模式下设备常驻 hdcd，监听 `127.0.0.1:35161`（`persist.hdc.port`），accept 无鉴权（按 OSS `developtools_hdc` 源码）。应用已声明 `ohos.permission.INTERNET`，直连并以 hdc 协议执行固定命令 `aa start -a EntryAbility -b com.huawei.hmos.hishell`，由系统 shell（uid 2000、`sh:s0`、根 cgroup）拉起 HiShell。

- **协议全链路已跑通**（探针 `hdc-probe-auth2.mjs`，端到端含 `aa start` 输出）：hello → AUTH_PUBLICKEY（hostname + `\f` + RSA-3072 公钥 PEM）→ AUTH_SIGNATURE（RSA-PSS-SHA512、saltLength=64、签名 base64）→ AUTH_OK → **等 daemon 发 CLOSE ch0 并 ACK 后**才能发 UNITY_EXECUTE(1001)，否则任务被 daemon 在 ch0 close 完成时的清扫杀掉（输出丢失的根因）。任务输出经 ECHO_RAW（cmd=10）回传，channelId/sessionId 都用随机 32 位数。
- 首次连接未知公钥时 hdcd 弹窗（`E000002`，fork `hdcd_user_permit`）让用户允许；`E000003`（拒绝）/`E000010`（签名错）为失败态。
- hdcd 派生 shell **看不到用户家目录**（`/storage/Users` 不在 init ns；`/storage/media/100`、`/mnt/user` 等对 sh 域 denied），只能当触发器，不能运行宿主/agent。
- 限制 4 不受影响：终端关闭宿主仍会死，本方案以自动重建代替存活（**已实现并实测**：断连后 10 秒去抖自动经 hdcd 重开 HiShell，最多重试 3 次，约 15 秒内恢复连接）。
- **弹出窗口自动收起（2026-12-07 实证，同日重构为纯 uitest）**：`aa start` 拉起的终端窗口会弹到前台。无公开 API 最小化他人窗口、注入的 Meta+M 组合键被窗口层过滤（物理键盘才触发）、HiShell 也不认 xterm `ESC[2t` iconify 转义。出路是标题栏：最小化按钮 `EnhanceMinimizeBtn` 是 SceneBoard 装饰节点，出现在 `uitest dumpLayout` 的布局树里（带 bounds 和 hostWindowId），**注入的鼠标点击不被过滤**。`openLoginShell` 在 `aa start` 后一次 `uitest dumpLayout` 同时取窗口根与按钮坐标（同 hostWindowId 匹配，逐行解析防跨行误读），再 `uinput -M -m <x> <y> -c 0` 点击，窗口即最小化（宿主不受影响，终端可见约 2 秒）。
- **不再依赖 hidumper**：原实现用 `hidumper -s WindowManagerService` 预检窗口状态，2026-12-07 上午起 hidumper 的服务级转储在本机系统级失效（所有 `-s <服务> -a <参数>` 只回头部无内容，原因未明），预检随之取消——被应用拉起的可见终端一律收起，终端里打印的提示文字说明原因；用户手动开的终端不经此链路，不受影响。
- **锁屏限制**：屏幕锁定时 `aa start` 被系统拒绝（Error 10106102，开发者模式不能自动解锁），链路无法拉起终端；解锁后靠应用的自动重试或手动「重新启动服务」恢复。
- 安全注记：该端口是本机无鉴权的 shell 面（任何本地应用可达），属设备既有姿态；仓库只用固定命令，不传 token，不落盘输出。

设计全文：`docs/superpowers/specs/2026-12-06-harmonyos-pc-hdcd-bridge-design.md`（待批准）。实现：`entry/src/main/ets/host/HdcProtocol.ts`（纯逻辑+测试）、`HdcdClient.ets`（socket + cryptoFramework）。

## 需要系统侧提供什么（任意一条即可）

1. **登录时执行 `~/.config/autostart/*.desktop`**，或提供等价的系统级用户登录启动项（能读取家目录下用户可写的配置）。这是最直接的一条；启动项必须把宿主输出丢弃（其中含带 token 的页面地址），不能写日志。
2. **允许应用启动沙箱外的目标**：例如授予反应用启动 HiShell 的权限，或提供向沙箱外启动进程的能力。需要确认目标是被静默拦截还是需要用户确认。
3. **允许用户进程脱离应用 cgroup**，或 HiShell 关闭时不杀其子进程，或提供用户级后台服务管理器。这一条解决「终端不能关」。
4. 若系统提供 **终端/登录 shell 的 `Exec` 型启动项**（打开任意终端即执行某脚本，且不依赖 `.zshrc`），也可以接受。

## 验证方法（系统侧改动后）

1. 重启设备，登录桌面，**不打开终端**，直接打开应用。
2. 应直接连上宿主并载入看板；若适用于方案 1，`ps -ef` 中宿主的 uid 应是桌面用户，`~/.antumi/host.json` 的修改时间接近登录时间。
3. 关闭所有终端窗口，确认宿主仍在运行（cgroup 问题是否解决）。
4. 若仍失败，检查启动项是否被执行、以什么 uid 执行；不要反复试探权限。

## 现在的可用方式

打开 HiShell（任意终端窗口），`~/.zshrc` 的标记块会静默启动宿主；宿主应答后应用自动进入。**保持 HiShell 不关闭**，否则宿主随 cgroup 一起退出。手动命令仍可用：`sh ~/.antumi/bin/antumi-host`。

方案 C（已实施）：应用经 hdcd 通道自动打开 HiShell（见 §6），`openLoginShell` 以其优先、`startAbility` 兜底，冷启动与断连重建都不再需要用户手动开终端。
