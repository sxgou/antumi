import { isOpenHarmony } from '@antumi/protocol/node'

// CodeBuddy CLI (also run as WorkBuddy) calls os.userInfo() while handling a prompt. On HarmonyOS
// the app's numeric uid has no /etc/passwd entry, so libuv's lookup fails with ENOENT. Preloaded
// before Node runs the CLI, this fills in the process identity when the lookup cannot find it.
const USER_INFO_POLYFILL = [
  "import os from 'node:os'",
  'const read = os.userInfo',
  'os.userInfo = (...args) => {',
  '  try { return read(...args) }',
  '  catch (error) {',
  "    if (!error || error.code !== 'ERR_SYSTEM_ERROR') throw error",
  "    return { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, username: process.env.USER || process.env.LOGNAME || 'antumi', homedir: os.homedir(), shell: null }",
  '  }',
  '}',
  ''
].join('\n')

export const OPENHARMONY_USER_INFO_NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(USER_INFO_POLYFILL).toString('base64')}`

export function withOpenHarmonyUserInfoEnv(
  env: Record<string, string>,
  platform: string = process.platform,
  inheritedNodeOptions: string | undefined = process.env.NODE_OPTIONS
): Record<string, string> {
  if (!isOpenHarmony(platform)) return env
  const current = env.NODE_OPTIONS ?? inheritedNodeOptions
  if (current?.includes(OPENHARMONY_USER_INFO_NODE_OPTIONS)) return env
  return { ...env, NODE_OPTIONS: current ? `${current} ${OPENHARMONY_USER_INFO_NODE_OPTIONS}` : OPENHARMONY_USER_INFO_NODE_OPTIONS }
}
