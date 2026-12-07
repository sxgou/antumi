import { describe, expect, it } from 'vitest'
import { Conversation } from './conversation'
import { conversationAlert } from './conversation-alerts'

const base = Conversation.parse({ id: crypto.randomUUID(), title: 'Member', titleLocked: false, agent: 'claude', workspacePath: '/p', projectPaths: ['/p'],
  managedWorkspace: false, sessionId: 's', createdAt: 1, updatedAt: 1, parentConversationId: crypto.randomUUID(), agentCallId: crypto.randomUUID(), chat: { turn: 'running' } })
const waiting = { ...base, chat: { turn: 'awaiting' as const, request: { requestId: 'r', kind: 'approval' as const, tool: 'Bash', title: 'rm', decisions: ['allow' as const, 'deny' as const], open: 1 } } }

describe('a delegated member\'s request reaching the user', () => {
  // Desktop notifications and phone pushes both go by this: nobody need watch the caller.
  it('is told of when the member comes to wait on the user, and not when it only finishes', () => {
    expect(conversationAlert(base, waiting, () => false)).toBe('waiting')
    expect(conversationAlert(waiting, waiting, () => false)).toBeNull()
    expect(conversationAlert(base, { ...base, chat: { turn: 'idle' } }, () => false)).toBeNull()
  })
})
