# HarmonyOS PC 应用执行外部二进制的限制 — 实测记录

记录日期：2026-12-04。目的：把"应用内启动 host，再由 host 用 harmonybrew 跑 agent"这条路走不通的原因完整留档，供后续决策。

## 结论

在**自签名侧载 HAP** 中，应用进程及其派生进程**只能执行系统分区内的可执行文件**（如 `/system/bin/sh`）。用户目录里 harmonybrew 安装的任何二进制（node、git、claude 等）以及系统 HNP 目录里的二进制，`execve` 一律被安全策略拒绝。应用清单里也没有任何权限可以放开这一点。

因此，M0 方案的核心前提——HAP 启动 host 进程，host 再以子进程方式运行 agent——在当前分发方式下不可行。这是平台策略，不是实现缺陷。

| 依赖 exec 的能力 | 状态 |
| --- | --- |
| HAP 构建、安装、启动 | PASS（真机） |
| 读取 `~/.harmonybrew` 文件 | PASS（应用可 stat/read） |
| 执行 harmonybrew 的 node | **FAIL（EPERM）** |
| host / core / agent 进程 | 无法进入（都依赖执行 node） |
| PTY、git、登录命令等 | 同上，全部被 exec 阻断 |

应用此刻的行为：启动进入 M0 外壳与诊断页，host 启动失败，页面上显示 bootstrap 失败原因。

## 测试环境

- 设备：HUAWEI MateBook Pro `HAD-W32`，2in1，API 26
- hdc：`127.0.0.1:35161`
- 包名：`app.antumi.pc`，版本 `0.0.0-m0`，应用 uid `20020298`
- 签名：本机自签名 debug 证书（签名材料不在仓库内）
- 应用侧沙箱路径：
  - `context.filesDir` = `/data/storage/el2/base/haps/entry/files`
  - 设备物理视图 = `/data/app/el2/100/base/app.antumi.pc/haps/entry/files`
  - HAP 解包库路径 = `/data/storage/el1/bundle/libs/arm64/`
- 应用侧 `HOME` = `/storage/Users/currentUser`（应用可读写；hdc root shell 因权限看不到该路径，故 shell 侧观察不能替代应用侧结论）

## 实测清单

每条都是应用进程内真实执行的结果，日志取自 `filesDir/logs/`。

### T1 直接执行 harmonybrew 的 node

方法：`spawnDetached()`（fork + setsid + `execve`），目标 `~/.harmonybrew/Cellar/node/26.14.0/bin/node`。

```
execve failed /storage/Users/currentUser/.harmonybrew/Cellar/node/26.14.0/bin/node: errno=1 (Operation not permitted)
```

结论：EPERM 来自安全策略，不是文件权限位或 noexec 挂载（后者通常是 EACCES）。文件本身可读、可 stat。

### T2 经系统 shell 中转

方法：`spawnDetached('/system/bin/sh', ['-c', 'exec <node> -e ...'])`。

```
/system/bin/sh: /storage/Users/currentUser/.harmonybrew/Cellar/node/26.14.0/bin/node: Operation not permitted
```

结论：`/system/bin/sh` 本身可以执行；由它再去执行 node 同样被拒。shell 中转不能绕过。

### T3 复制到应用沙箱并加执行位后执行

方法：把仅 5.8 KB 的 `libprobe_exec.so` 复制到 `filesDir/runtime-cache/probe_exec`，调用已弃用的 `@ohos.fileio` `chmodSync(copy, 0o755)`，再 `execve`。

结果：`chmodSync` 未抛异常，但设备上文件模式仍是 `-rw-r--r--`（0644），执行返回：

```
execve failed /data/storage/el2/base/haps/entry/files/runtime-cache/probe_exec: errno=13 (Permission denied)
```

结论：
- `fileIO.chmodSync` 在该沙箱路径上**实际没有生效**，x 位没加上，因此 EACCES 来自权限位。
- 这一条不能证明沙箱内"有 x 位"的文件是否还能执行；要回答需要能让 chmod 真正生效（当前未解决）。
- 更早一次对 133 MB node 的复制尝试曾记录到 EPERM，但当时无法确认 x 位真的写入，故以本次可复现结果为准。

### T4 直接执行 HAP 内的 `.so`

方法：HAP 打入 `libprobe_exec.so`，应用侧确认路径存在（`/data/storage/el1/bundle/libs/arm64/libprobe_exec.so`，`exists=true`）后 `execve`。

```
execve failed /data/storage/el1/bundle/libs/arm64/libprobe_exec.so: errno=13 (Permission denied)
```

结论：bundle 为只读挂载，文件没有 x 位，EACCES。

### T5 用 `executableBinaryPaths` 声明为可执行

方法：`module.json5` 增加

```json5
"executableBinaryPaths": [{ "path": "libs/arm64-v8a/libprobe_exec.so" }]
```

结果：安装失败，hdc 返回错误码 **9568260**。hilog 中：

```
CheckCertHasBinaryCertExtension: Binary cert extension not found in certificate
BSS Read result failed, code is: 8
ProcessHapBinInstall failed 1006206110
process bin files failed 8522713
```

结论：该字段要求应用证书包含华为签发的 **Binary cert extension**；自签名/调试证书没有，BMS 在安装期直接拒绝。已移除该声明并恢复可安装。这也意味着官方开放的这条路对开源侧载用户不成立，除非分发端拿到华为的二进制证书。

### T6 系统原生子进程

方法：`childProcessManager.isNativeChildProcessSupported()` 返回 `true`；调用
`startNativeChildProcess('libhost_spawn.so:Main', { entryParams })`，让 AppSpawn 创建的原生子进程加载 HAP 内 `.so` 并执行 `Main`，在子进程里 `execve` node。

子进程确实跑起来了（日志 `native child started`），然后：

```
supported=true
node=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin/node  appSees=true  log=execve failed ... errno=1 (Operation not permitted)
node=/storage/Users/currentUser/.harmonybrew/Cellar/node/26.14.0/bin/node appSees=true log=execve failed ... errno=1 (Operation not permitted)
```

结论：原生子进程不改变安全域，与应用进程同样被拒。系统 HNP 目录下的 SDK node 也一样。

### T7 权限定义检索

`toolchains/lib/PermissionDefinitions.json` 中检索 exec / process / shell / binary 相关权限：**无任何匹配**。不存在"申请即可执行外部二进制"的权限。

### T8 SELinux 标签观察

从 hdc root shell（`u:r:sh:s0`，系统 shell 域）：

```
ls -Z /system/bin/sh  → u:object_r:sh_exec:s0
ls -Z files/          → u:object_r:debug_hap_data_file:s0
```

结论（机制理解）：HarmonyOS 用 `*_exec` 文件类型标记"可执行"，系统二进制属于该类型；应用数据属于 `*_data_file`，不是可执行类型。第三方应用只能执行系统提供的可执行类型。标签由系统在安装期/镜像里决定，应用无法自行更改。

## 机制小结

- `execve` 的 EACCES 来自文件权限位或挂载属性；EPERM 在实测中来自安全策略（SELinux/sandbox）对非系统分区文件的执行拒绝。
- 原生子进程由 AppSpawn 创建，但仍以该应用的 token/标签运行，不产生域转换。
- HAP 内文件默认只读、无可执行位；`executableBinaryPaths` 会把声明文件重标记为可执行，但前置条件是华为签发的二进制证书扩展，自签名无法满足。
- 系统 HNP 目录下的文件对应用可读，但执行同样被拒；未验证第三方 HNP 包是否不同（见下）。

## 已排除的路线

1. 应用进程直接 exec 用户二进制 —— EPERM
2. `/system/bin/sh` 中转 —— EPERM
3. 复制进沙箱加执行位 —— chmod 未生效（0644），且未证明策略是否允许
4. HAP 内 `.so` 直接执行 —— 无 x 位，EACCES
5. `executableBinaryPaths` —— 安装被拒（缺华为二进制证书扩展）
6. 原生子进程（AppSpawn）—— EPERM
7. 系统 HNP 目录二进制 —— EPERM
8. exec 相关权限 —— 平台不存在
9. ArkTS 子进程（`startChildProcess` / `startArkChildProcess`）—— 运行的是 ArkTS 运行时，无法承载 Node host，按设计排除（未实测执行外部程序）

## 仍可能成立的方向（留待判断，本轮未继续尝试）

- 华为 **Binary cert extension** 的申请条件：是否只面向上架/审核应用，企业或开源发行版能否申请。
- 官方 **HNP** 分发：第三方 `.hnp` 包中的二进制是否以可执行类型安装、是否允许三方应用 exec、签名要求是什么。本机未找到 hnp 打包工具或 `.hnp` 包。
- 企业 MDM / 2in1 特殊策略、开发者模式是否有放开 exec 的开关。
- 系统是否提供"运行进程/终端"的 IPC 能力供三方应用调用。
- **宿主作为用户级后台服务**：host/core 以普通进程在 PC 的用户环境运行（登录自启），HAP 只做客户端，经 `127.0.0.1` + token 连接。不受 exec 限制，但应用无法自行启动它。
- **远程 core/daemon**：HAP 纯客户端，agent 跑在服务器或另一台机器。

## 当前代码状态（诊断代码位置）

- `entry/src/main/ets/host/HostProcess.ets`
  - `probeKernelExec()`：T3/T4（bundle `.so` 与沙箱复制）
  - `probeNativeChildExec()`：T6（原生子进程，两个候选路径）
  - `executableNode()`：T1/T2/T3 的启动前探测（M0 正常启动逻辑）
- `entry/src/main/ets/setup/BrewProbe.ets`
  - `probeExec()`：原地 → 经 sh → 复制三步探测
- `entry/src/main/cpp/src/host_spawn.cpp`：`spawnDetached`
- `entry/src/main/cpp/src/host_child.cpp`：原生子进程 `Main`；**编入 `libhost_spawn.so`**（hvigor 只打包被 ArkTS 依赖声明的 native 库，独立 `.so` 不会进 HAP）
- `entry/src/main/cpp/CMakeLists.txt`
- `entry/libs/arm64-v8a/libprobe_exec.so`：5.8 KB 诊断探针（T4/T5 用）
- `entry/src/main/module.json5`：`executableBinaryPaths` 已移除
- 设备日志：`/data/app/el2/100/base/app.antumi.pc/haps/entry/files/logs/{probe,probe-sh,probe-copy,kernel-exec,kernel-copy,native-child}.{log,result}`

## 复现步骤（在 `packages/harmony-pc` 下）

```bash
NODE_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin \
DEVECO_SDK_HOME=/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk \
/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/hvigor/bin/hvigorw assembleHap \
  --mode module -p product=default -p module=entry@default -p buildMode=debug --no-daemon

hdc -t 127.0.0.1:35161 install -r entry/build/default/outputs/default/entry-default-signed.hap
hdc -t 127.0.0.1:35161 shell "aa force-stop app.antumi.pc; aa start -a EntryAbility -b app.antumi.pc"

# 约 8 秒后读取探针结果
hdc -t 127.0.0.1:35161 shell "cat /data/app/el2/100/base/app.antumi.pc/haps/entry/files/logs/kernel-exec.result"
hdc -t 127.0.0.1:35161 shell "cat /data/app/el2/100/base/app.antumi.pc/haps/entry/files/logs/native-child.result"
```

注意：`hdc shell` 是系统 shell 域（`u:r:sh:s0`），看不到应用虚拟化的 `HOME` 路径，也不能用它代替应用进程做 exec 判断。
