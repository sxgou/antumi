import { describe, expect, it } from 'vitest'
import { ALLOW_EVERYTHING } from './agent-permissions'
import type { AgentPermissions } from './agent-profile'
import type { Conversation } from './conversation'
import { callerFenced, callerMode, canDelegate, checkCallerMode, handedOutMode } from './delegation-policy'

describe('canDelegate', () => {
  const conversation = (fields: Partial<Conversation>): Conversation => ({
    id: '00000000-0000-4000-8000-000000000001', title: 't', agent: 'claude', projectPath: '/p', projectPaths: ['/p'], workspacePath: '/p',
    sessionId: null, createdAt: 0, updatedAt: 0, ...fields
  }) as Conversation
  const profile = (permissions: AgentPermissions | null) => ({ permissions })

  it('lets a routine\'s run delegate only as an agent the user lets delegate with nobody watching', () => {
    const routineId = '00000000-0000-4000-8000-000000000002'
    expect(canDelegate(conversation({}))).toBe(true)
    expect(canDelegate(conversation({ routineId }))).toBe(false)
    expect(canDelegate(conversation({ routineId }), false, profile(null))).toBe(false)
    expect(canDelegate(conversation({ routineId }), false, profile(ALLOW_EVERYTHING))).toBe(true)
    // What else keeps a conversation from delegating still does.
    expect(canDelegate(conversation({ routineId, parentConversationId: '00000000-0000-4000-8000-000000000003' }), false, profile(ALLOW_EVERYTHING))).toBe(false)
    expect(canDelegate(conversation({ routineId }), true, profile(ALLOW_EVERYTHING))).toBe(false)
  })

  it.each([
    ['an open platform conversation of an agent that delegates unattended', true, { unattendedDelegation: true }, true],
    ['an open platform conversation of an agent that does not', true, null, false],
    ['an open platform conversation of an agent that opens it but no more', true, { channels: 'open' as const }, false],
    ['a locked platform conversation, whatever its agent allows', false, ALLOW_EVERYTHING, false]
  ])('%s', (_name, open, permissions, expected) => {
    const channel = { channelId: '00000000-0000-4000-8000-000000000004', platform: 'slack' as const, asker: 'U1', place: 'C1', ...(open ? { open } : {}) }
    expect(canDelegate(conversation({ channel }), false, profile(permissions))).toBe(expected)
  })
})

describe('the mode handed-out work runs in', () => {
  const all = ['ask', 'acceptEdits', 'auto', 'bypass', 'plan', 'readOnly']
  it.each([
    // user (set on the agent), picked (by the caller), caller's mode, caller may bypass, offered → mode
    ['the caller\'s own, with nothing set or picked', null, null, 'acceptEdits', false, all, 'acceptEdits'],
    ['asking, for a caller with no mode', null, null, null, false, all, 'ask'],
    ['accepting edits, for a caller in bypass without leave for it', null, null, 'bypass', false, all, 'acceptEdits'],
    ['the caller\'s pick over its own', null, 'ask', 'bypass', true, all, 'ask'],
    ['the user\'s over the caller\'s pick', 'acceptEdits', 'ask', 'bypass', true, all, 'acceptEdits'],
    ['the user\'s, wider than the caller\'s', 'bypass', null, 'ask', false, all, 'bypass'],
    ['the caller\'s own where its pick is wider than it now', null, 'bypass', 'ask', false, all, 'ask'],
    ['the next one down the agent has', null, 'auto', 'bypass', true, ['ask', 'acceptEdits', 'bypass'], 'acceptEdits'],
    ['asking where the agent has nothing that far down', 'bypass', null, 'ask', false, ['readOnly'], 'ask'],
    ['asking, for a caller that plans', null, null, 'plan', false, all, 'ask']
  ] as const)('is %s', (_name, user, picked, caller, allowsBypass, offered, expected) => {
    expect(handedOutMode({ user, picked, caller, allowsBypass, offered })).toBe(expected)
  })

  it.each([
    ['bypass', 'bypass', true, null],
    ['bypass', 'bypass', false, 'mode-wider-than-caller'],
    ['bypass', 'ask', true, 'mode-wider-than-caller'],
    ['auto', 'acceptEdits', true, 'mode-wider-than-caller'],
    ['acceptEdits', 'auto', false, null],
    ['ask', 'acceptEdits', false, null],
    ['ask', null, false, null],
    ['ask', 'plan', false, 'mode-wider-than-caller'],
    ['ask', 'readOnly', false, 'mode-wider-than-caller']
  ] as const)('lets a caller pick %s while it runs in %s (bypass allowed: %s): %s', (picked, caller, allowsBypass, expected) => {
    expect(checkCallerMode(picked, caller, allowsBypass)).toBe(expected)
  })

  it('reads a caller\'s mode as far as it may go', () => {
    expect(callerMode('bypass', true)).toBe('bypass')
    expect(callerMode('bypass', false)).toBe('acceptEdits')
    expect(callerMode(undefined, false)).toBe('ask')
  })

  it('fences what a caller hands out only where the caller is fenced, plans or runs in a read-only mode', () => {
    expect(callerFenced({ workspaceReadOnly: true })).toBe(true)
    expect(callerFenced({ workspaceReadOnly: true, readOnlyByInstruction: true, chatOptions: { permissionMode: 'bypass', model: null, effort: null } })).toBe(false)
    expect(callerFenced({ planOnly: true })).toBe(true)
    expect(callerFenced({ chatOptions: { permissionMode: 'plan', model: null, effort: null } })).toBe(true)
    expect(callerFenced({ chatOptions: { permissionMode: 'acceptEdits', model: null, effort: null } })).toBe(false)
  })
})
