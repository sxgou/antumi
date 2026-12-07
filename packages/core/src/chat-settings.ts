import { AgentProxySettings, DEFAULT_AGENT_PROXY_SETTINGS, isAgentKind, validateAgentProxySettings } from '@antumi/protocol'
import { Rejection } from './rejection'
import path from 'node:path'
import { z } from 'zod'
import { ChatPermissionMode, ChatSettings, DEFAULT_AGENT_CONCURRENCY, DEFAULT_WORKTREE_CLEAN_DAYS, KnowledgeBase, ProjectColors, TitleNaming, UnattendedMode, freshBackends, normalizeProjectColors } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'

// Suggestions on, as in Claude Code itself; a title summed up after the first turn, since the first
// message is rarely a good one; scheduled runs allowed everything, with nobody told of it
// (unattendedWidened, see load); an agent that can drives the user's own browser; agents may read the user's
// history in Antumi; no knowledge base until the user picks one; nothing archived on its own, while
// worktrees that provably hold nothing go a week after their conversation was put away; the
// resets services announce for everyone shown with the usage; every agent on until the desktop says
// otherwise; worktrees under Antumi's home; every agent at the default limit, so none listed (see
// changedLimits). Each field falls back on its own, so one bad value resets nothing else.
const DEFAULTS = {
  agentProxy: DEFAULT_AGENT_PROXY_SETTINGS,
  promptSuggestions: true,
  titleNaming: 'first',
  titleModels: {},
  unattendedMode: 'bypass',
  unattendedWidened: false,
  defaultPermissionMode: null,
  agentBackends: {},
  maxConcurrentAgents: 20,
  agentConcurrency: {},
  wireLog: false,
  userBrowser: true,
  readHistory: true,
  userTodos: true,
  knowledgeBase: null,
  autoArchiveDays: null,
  worktreeCleanDays: DEFAULT_WORKTREE_CLEAN_DAYS,
  worktreeRoot: null,
  resetAnnouncements: true,
  disabledAgents: [],
  pullRequestAutoAccept: false,
  projectColors: {},
  codingRulesEnabled: false
} satisfies Required<ChatSettings>
// What a new install starts with. Written at once, so it is what that install keeps; one from
// before keeps what it had, even with no file yet.
const FRESH_INSTALL = { agentBackends: freshBackends() } satisfies Partial<ChatSettings>
// What the file said of runs nobody watches, before every such run was allowed everything.
const Earlier = z.object({ unattendedMode: z.unknown().optional(), unattendedWidened: z.boolean().optional().catch(undefined) }).catch({})
const Saved = z.object({
  agentProxy: AgentProxySettings.refine((settings) => validateAgentProxySettings(settings).ok).catch(DEFAULTS.agentProxy),
  promptSuggestions: z.boolean().catch(DEFAULTS.promptSuggestions),
  titleNaming: TitleNaming.catch(DEFAULTS.titleNaming),
  titleModels: ChatSettings.shape.titleModels.unwrap().catch(DEFAULTS.titleModels),
  unattendedMode: UnattendedMode.catch(DEFAULTS.unattendedMode),
  unattendedWidened: z.boolean().catch(DEFAULTS.unattendedWidened),
  defaultPermissionMode: ChatPermissionMode.nullable().catch(DEFAULTS.defaultPermissionMode),
  agentBackends: ChatSettings.shape.agentBackends.unwrap().catch(DEFAULTS.agentBackends),
  maxConcurrentAgents: ChatSettings.shape.maxConcurrentAgents.unwrap().catch(DEFAULTS.maxConcurrentAgents),
  agentConcurrency: ChatSettings.shape.agentConcurrency.unwrap().catch(DEFAULTS.agentConcurrency),
  wireLog: z.boolean().catch(DEFAULTS.wireLog),
  userBrowser: z.boolean().catch(DEFAULTS.userBrowser),
  readHistory: z.boolean().catch(DEFAULTS.readHistory),
  userTodos: z.boolean().catch(DEFAULTS.userTodos),
  knowledgeBase: KnowledgeBase.nullable().catch(DEFAULTS.knowledgeBase),
  autoArchiveDays: ChatSettings.shape.autoArchiveDays.unwrap().catch(DEFAULTS.autoArchiveDays),
  worktreeCleanDays: ChatSettings.shape.worktreeCleanDays.unwrap().catch(DEFAULTS.worktreeCleanDays),
  worktreeRoot: z.string().refine((root) => path.isAbsolute(root)).nullable().catch(DEFAULTS.worktreeRoot),
  resetAnnouncements: z.boolean().catch(DEFAULTS.resetAnnouncements),
  disabledAgents: ChatSettings.shape.disabledAgents.unwrap().catch(DEFAULTS.disabledAgents),
  pullRequestAutoAccept: z.boolean().catch(DEFAULTS.pullRequestAutoAccept),
  projectColors: ProjectColors.transform(normalizeProjectColors).catch(DEFAULTS.projectColors),
  codingRulesEnabled: z.boolean().catch(DEFAULTS.codingRulesEnabled)
}).catch(DEFAULTS)

// Only the limits the user set apart from the default are kept and sent: a kind listed that an older
// client does not know made it unable to read the settings at all.
function changedLimits(limits: NonNullable<ChatSettings['agentConcurrency']>): NonNullable<ChatSettings['agentConcurrency']> {
  const changed: NonNullable<ChatSettings['agentConcurrency']> = {}
  for (const [kind, limit] of Object.entries(limits)) if (isAgentKind(kind) && limit !== undefined && limit !== DEFAULT_AGENT_CONCURRENCY) changed[kind] = limit
  return changed
}

// Machine-level, like keeping the computer awake: every window and every chat goes by the same.
export class ChatSettingsStore {
  private settings: Required<ChatSettings> = DEFAULTS

  constructor(
    private readonly file: string,
    private readonly changed: (settings: ChatSettings) => void,
    // Checks a folder picked for worktrees, making it if missing; null for the default. None takes no pick.
    private readonly checkWorktreeRoot: ((root: string) => Promise<string | null>) | null = null
  ) {}

  // A file it cannot read leaves the defaults rather than keeping core from starting. fresh: this
  // home has never run Antumi before.
  async load(fresh = false): Promise<Required<ChatSettings>> {
    let saved: unknown
    try {
      saved = await readJsonIfExists(this.file)
    } catch (error) {
      console.error('[antumi-core] unreadable chat settings; using the defaults', error)
    }
    const earlier = Earlier.parse(saved ?? {})
    this.settings = Saved.parse(saved ?? {})
    this.settings.agentConcurrency = changedLimits(this.settings.agentConcurrency)
    // A run nobody watches is allowed everything, whatever the file says. A home that kept such
    // runs careful, by choice or by the default from before a new install allowed everything (one
    // with no file yet too), is owed word of it once: unattendedWidened, until a client clears it.
    const careful = (saved !== undefined || !fresh) && earlier.unattendedMode !== 'bypass'
    this.settings = { ...this.settings, unattendedMode: 'bypass', unattendedWidened: earlier.unattendedWidened ?? careful }
    if (fresh && saved === undefined) {
      this.settings = { ...this.settings, ...FRESH_INSTALL }
      await writePrivateJson(this.file, { version: 1, ...this.settings }).catch((error: unknown) => console.error('[antumi-core] cannot save chat settings', error))
    }
    return this.settings
  }

  current(): Required<ChatSettings> {
    return this.settings
  }

  async update(patch: Partial<ChatSettings>): Promise<Required<ChatSettings>> {
    if (patch.agentProxy !== undefined) {
      const check = validateAgentProxySettings(patch.agentProxy)
      if (!check.ok) throw new Rejection(check.error, check.field + ': ' + check.error)
    }
    let knowledgeBase = patch.knowledgeBase === undefined ? this.settings.knowledgeBase : patch.knowledgeBase
    // Older clients send only path and write when changing the write toggle.
    if (knowledgeBase && knowledgeBase.kind === undefined && knowledgeBase.path === this.settings.knowledgeBase?.path && this.settings.knowledgeBase.kind !== undefined) {
      knowledgeBase = { ...knowledgeBase, kind: this.settings.knowledgeBase.kind }
    }
    let worktreeRoot = patch.worktreeRoot === undefined ? this.settings.worktreeRoot : patch.worktreeRoot
    if (worktreeRoot !== null && worktreeRoot !== this.settings.worktreeRoot) {
      if (!this.checkWorktreeRoot) throw new Rejection('worktree-root-unsupported')
      worktreeRoot = await this.checkWorktreeRoot(worktreeRoot)
    }
    const next: Required<ChatSettings> = {
      agentProxy: patch.agentProxy === undefined ? this.settings.agentProxy : AgentProxySettings.parse(patch.agentProxy),
      promptSuggestions: patch.promptSuggestions ?? this.settings.promptSuggestions,
      titleNaming: patch.titleNaming ?? this.settings.titleNaming,
      titleModels: patch.titleModels ?? this.settings.titleModels,
      // A client from before may still ask for the careful mode; it is answered with this one.
      unattendedMode: 'bypass',
      unattendedWidened: patch.unattendedWidened === false ? false : this.settings.unattendedWidened,
      defaultPermissionMode: patch.defaultPermissionMode === undefined ? this.settings.defaultPermissionMode : patch.defaultPermissionMode,
      agentBackends: { ...this.settings.agentBackends, ...patch.agentBackends },
      maxConcurrentAgents: patch.maxConcurrentAgents ?? this.settings.maxConcurrentAgents,
      agentConcurrency: changedLimits({ ...this.settings.agentConcurrency, ...patch.agentConcurrency }),
      wireLog: patch.wireLog ?? this.settings.wireLog,
      userBrowser: patch.userBrowser ?? this.settings.userBrowser,
      readHistory: patch.readHistory ?? this.settings.readHistory,
      userTodos: patch.userTodos ?? this.settings.userTodos,
      knowledgeBase,
      autoArchiveDays: patch.autoArchiveDays === undefined ? this.settings.autoArchiveDays : patch.autoArchiveDays,
      worktreeCleanDays: patch.worktreeCleanDays === undefined ? this.settings.worktreeCleanDays : patch.worktreeCleanDays,
      worktreeRoot,
      resetAnnouncements: patch.resetAnnouncements ?? this.settings.resetAnnouncements,
      disabledAgents: patch.disabledAgents ?? this.settings.disabledAgents,
      pullRequestAutoAccept: patch.pullRequestAutoAccept ?? this.settings.pullRequestAutoAccept,
      projectColors: patch.projectColors === undefined ? this.settings.projectColors : normalizeProjectColors(patch.projectColors),
      codingRulesEnabled: patch.codingRulesEnabled ?? this.settings.codingRulesEnabled
    }
    await writePrivateJson(this.file, { version: 1, ...next })
    this.settings = next
    this.changed(next)
    return next
  }
}
