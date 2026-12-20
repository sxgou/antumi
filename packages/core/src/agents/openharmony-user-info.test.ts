import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { OPENHARMONY_USER_INFO_NODE_OPTIONS, withOpenHarmonyUserInfoEnv } from './openharmony-user-info'

describe('OpenHarmony userInfo preload', () => {
  it('leaves other platforms untouched', () => {
    expect(withOpenHarmonyUserInfoEnv({ FOO: 'bar' }, 'linux', '--no-warnings')).toEqual({ FOO: 'bar' })
  })

  it('adds the preload to the existing NODE_OPTIONS once', () => {
    const first = withOpenHarmonyUserInfoEnv({ FOO: 'bar' }, 'openharmony', '--no-warnings')
    expect(first).toEqual({ FOO: 'bar', NODE_OPTIONS: `--no-warnings ${OPENHARMONY_USER_INFO_NODE_OPTIONS}` })
    expect(withOpenHarmonyUserInfoEnv(first, 'openharmony', '')).toEqual(first)
    expect(withOpenHarmonyUserInfoEnv({ NODE_OPTIONS: '--trace-warnings' }, 'openharmony', '--no-warnings'))
      .toEqual({ NODE_OPTIONS: `--trace-warnings ${OPENHARMONY_USER_INFO_NODE_OPTIONS}` })
  })

  it.skipIf(process.platform === 'win32')('lets Node read userInfo without a passwd entry', () => {
    const env = withOpenHarmonyUserInfoEnv({}, 'openharmony', '')
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(require("node:os").userInfo()))'], {
      env: { ...process.env, ...env },
      encoding: 'utf8'
    })
    expect(child.status, child.stderr).toBe(0)
    expect(JSON.parse(child.stdout)).toMatchObject({ uid: process.getuid?.(), gid: process.getgid?.() })
  })
})
