import { conversationAsking, conversationWaiting, isHelper, isLocked, type Conversation, type TaskStatus } from '@antumi/protocol'

// Live updates deliver internal conversations so approval alerts can still open their chat;
// the main list mirrors conversations.list(includeTasks, includeDelegates) and shows delegated
// members only while they wait on the user. An agent's open platform conversations are listed, as
// they are on the desktop; locked ones only answer questions there and are not.
export function isListedMobileConversation(conversation: Conversation, taskStatus?: TaskStatus): boolean {
  if (isHelper(conversation) || conversation.archivedAt != null || isLocked(conversation)) return false
  if (conversation.squadRunId || conversation.discussionId) return false
  if (taskStatus === 'done' || taskStatus === 'abandoned') return false
  return !conversation.parentConversationId || conversationWaiting(conversation) || conversationAsking(conversation)
}
