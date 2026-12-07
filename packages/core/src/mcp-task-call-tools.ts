import { z } from 'zod'
import { AgentKind, DelegationMode, MAX_TASK_REPOS, TASK_CALL_TOOLS, TaskCallBrief, TaskCallMessageText, TaskCallTitle, type RpcConnection, type TaskCall } from '@antumi/protocol'

const schemas = {
  dispatch: z.object({
    title: TaskCallTitle, brief: TaskCallBrief, ref: z.string().min(1).max(200),
    profileId: z.string().uuid().optional(), agent: AgentKind.optional(), model: z.string().trim().min(1).max(200).optional(), effort: z.string().trim().min(1).max(200).optional(),
    projects: z.array(z.string().trim().min(1).max(4000)).min(1).max(MAX_TASK_REPOS).optional(), plan: z.boolean().optional()
  }),
  status: z.object({}),
  message: z.object({ callId: z.string().uuid(), text: TaskCallMessageText }),
  cancel: z.object({ callId: z.string().uuid() })
}
// On a core that takes the mode a caller names for the task; an older one would drop it.
const dispatchInMode = schemas.dispatch.extend({ permissionMode: DelegationMode.optional() })
const KINDS = ['dispatch', 'status', 'message', 'cancel'] as const
type Kind = typeof KINDS[number]
const descriptions: Record<Kind, string> = {
  dispatch: '把一件代码活派成看板上的任务，立即返回记录。任务在项目的独立 worktree 和分支里做，和你的目录互不影响，几件互不相关的活可以各派一个同时进行。' +
    'title 一句话；brief 写清目标、必要背景、文件范围和验收标准，任务看不到这条会话的历史。交给谁：用户配置的开发型智能体传 profileId（antumi_agent_list 里 capability 为 develop 的），或本机可直接调用的外部智能体传 agent（可选 model、effort），二者只传其一；只读智能体不能接任务。' +
    'projects 可选，取当前会话的项目，不传就是它可写的项目；每个都要是 Git 项目。默认直接执行；活大、要先想清楚的传 plan: true，它先给出计划、自动批准后接着做，计划留在任务上。' +
    '权限按那个智能体设定的模式，没设就跟当前会话的模式，要用户确认的操作会停下等用户，你答不了。' +
    'ref 为这件活自定的唯一引用，重试沿用。' +
    '派出后结束这一轮：任务做完交回待验收、失败或被取消时，结果会作为新消息回来；它的提问也会回来，用 antumi_agent_reply 回答。验收由用户来做，你不能替用户接受。',
  status: '查看这条会话派出的任务的状态和结果。不要反复轮询，结果会自动交回；在这里看到的结果不会再交回。',
  message: '给派出的任务发后续要求：在它原来的会话里接着做，不另建任务。任务还在做时排在这一轮之后；交回待验收或失败后发，它会回到执行中接着改，改完再交回。对还开着的任务的追加和修改都用它，不要另派新任务。任务在等你回答问题时先用 antumi_agent_reply 回答。',
  cancel: '取消这条会话派出的一个任务：停止它的智能体，任务记为已取消；它的会话、worktree 和分支都保留。'
}
const PICKED_MODE = '那个智能体没设模式时可以传 permissionMode（ask、acceptEdits、auto、bypass 之一），不能比当前会话的模式宽，宽了会被拒绝。'
// The call as the caller reads it: what it needs to go on, not the record's bookkeeping.
const summary = (call: TaskCall) => ({
  callId: call.id, taskId: call.taskId, title: call.title, givenTo: call.name, state: call.state, plan: call.plan,
  ...(call.result ? { result: call.result } : {}), ...(call.error ? { error: call.error } : {}),
  ...(call.outcomes.length ? { branches: call.outcomes.map((each) => ({ project: each.path, branch: each.branch, commits: each.outcome.commits, uncommitted: each.outcome.changes })) } : {})
})

// A conversation's board tasks, on a core with task-calls. features: what the core serves; naming
// the task's mode needs caller-permission-mode.
export function taskCallToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, id: string, features: readonly string[] = []) {
  const modes = features.includes('caller-permission-mode')
  const schema = (kind: Kind) => kind === 'dispatch' && modes ? dispatchInMode : schemas[kind]
  return KINDS.map((kind) => ({
    spec: { name: TASK_CALL_TOOLS[kind], description: kind === 'dispatch' && modes ? descriptions[kind].replace('你答不了。', `你答不了。${PICKED_MODE}`) : descriptions[kind], inputSchema: z.toJSONSchema(schema(kind)),
      annotations: { readOnlyHint: kind === 'status', destructiveHint: kind === 'cancel', idempotentHint: kind !== 'message', openWorldHint: false } },
    run: async (raw: Record<string, unknown>) => {
      const parsed = schema(kind).safeParse(raw)
      if (!parsed.success) return { content: [{ type: 'text' as const, text: `参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}` }], isError: true }
      try {
        const result = await withCore(async (rpc) => {
          if (kind === 'status') return (await rpc.call('taskCalls.list', { id, read: true })).map(summary)
          if (kind === 'dispatch') return summary(await rpc.call('taskCalls.dispatch', { id, ...(modes ? dispatchInMode : schemas.dispatch).parse(raw) }))
          if (kind === 'message') return summary(await rpc.call('taskCalls.message', { id, ...schemas.message.parse(raw) }))
          return summary(await rpc.call('taskCalls.cancel', { id, ...schemas.cancel.parse(raw) }))
        })
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: false }
      } catch (error) {
        return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }
      }
    }
  }))
}
