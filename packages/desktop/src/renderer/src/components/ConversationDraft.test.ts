import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StateCreator } from 'zustand'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentProfile, createRpcClient, type ChatCatalog, type ConversationConfiguration, type ModelProvider, type RpcConnection } from '@antumi/protocol'
import { useCore } from '../core-store'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { providerChoiceKey } from '../draft-choices'
import { setLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { ConversationDraft, initialDraftPicks, resolveDraftModel, resolveDraftPermissionMode } from './ConversationDraft'

vi.hoisted(() => {
  vi.stubGlobal('window', { antumi: undefined, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})
vi.mock('zustand', async (load) => {
  const zustand = await load<typeof import('zustand')>()
  return { ...zustand, create: <T>() => (initializer: StateCreator<T>) => {
    const store = zustand.create(initializer)
    return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
  } }
})

beforeEach(() => {
  const client = createRpcClient(() => {})
  const rpc: RpcConnection = { ...client, features: ['chat-images', 'source-investigate', 'source-investigate-images'], close() {}, closed: new Promise(() => {}) }
  useCore.setState({ ...useCore.getInitialState(), rpc, conversationDraftIssue: { provider: 'demo', instance: 'default', source: 'Demo', key: 'D-1', title: 'Issue', url: 'https://example.test/issues/D-1' } }, true)
  saveComposerDraft(null, { ...EMPTY_DRAFT, images: [{ id: `${'a'.repeat(64)}.png`, width: 8, height: 6 }] })
})

describe('investigation draft images', () => {
  const render = () => renderToStaticMarkup(createElement(ConversationDraft))

  it('shows attached images with remove and add controls in an investigation draft', () => {
    const html = render()
    expect(html).toContain('chat-draft-source')
    expect(html).toContain('class="chat-images"')
    expect(html).toContain('class="chat-image-remove"')
    expect(html).toContain('class="chat-add-button"')
  })

  it('hides investigation image controls on older cores while ordinary drafts still support images', () => {
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({ rpc: { ...rpc, features: ['chat-images', 'source-investigate'] } })
    expect(render()).not.toContain('class="chat-add-button"')
    expect(render()).not.toContain('class="chat-images"')
    useCore.setState({ conversationDraftIssue: null })
    expect(render()).toContain('class="chat-add-button"')
    expect(render()).toContain('class="chat-images"')
  })
})

it('opens an agent-specific draft without agent selection or group chat controls', () => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', description: '检查代码并提出建议', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({ rpc: { ...rpc, features: [...rpc.features, 'discussions'] }, conversationDraftIssue: null, draftProfileId: profile.id, agentProfiles: { [profile.id]: profile } })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).toContain('代码审查</h2>')
  expect(html).toContain('检查代码并提出建议')
  expect(html).toContain('agent-avatar')
  expect(html).not.toContain('role="radiogroup"')
  expect(html).not.toContain('chat-draft-invite')
  expect(html).not.toContain('chat-draft-agent"')

  useCore.setState({ draftProfileId: null })
  const ordinary = renderToStaticMarkup(createElement(ConversationDraft))
  expect(ordinary).toContain('aria-label="agent"')
  expect(ordinary).toContain('chat-draft-mode')
  expect(ordinary).toContain('chat-draft-invite')
})

it.each(['archived', 'channels', 'agent-changed', 'deleted'] as const)('degrades a reused draft when its profile is %s', (change) => {
  const profile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: '代码审查', agent: 'codex', archivedAt: null, createdAt: 1, updatedAt: 1 })
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'chat-options'] }, conversationDraftIssue: null, draftProfileId: profile.id,
    agentProfiles: change === 'deleted' ? {} : { [profile.id]: { ...profile,
      ...(change === 'archived' ? { archivedAt: 2 } : {}),
      ...(change === 'channels' ? { audience: 'channels' as const } : {}),
      ...(change === 'agent-changed' ? { agent: 'claude' as const } : {})
    } },
    conversationDraftFrom: { key: 'copied', title: 'Original', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'plan', model: 'gpt-6', effort: 'high', profileId: profile.id } }
  })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  expect(html).not.toContain('代码审查</h2>')
  expect(html).not.toContain('class="agent-avatar"')
  expect(html).toContain('role="radiogroup"')
  expect(html).toContain('aria-label="权限模式：规划"')
})

it.each([
  { provider: 'provider-b', model: 'model-b', effort: 'low', expectedModel: 'model-b', expectedEffort: 'low' },
  { provider: 'provider-b', model: 'model-b', effort: null, expectedModel: 'model-b', expectedEffort: undefined },
  { provider: 'provider-b', model: null, effort: null, expectedModel: undefined, expectedEffort: undefined },
  { provider: 'provider-a', model: 'profile-default', effort: 'low', expectedModel: 'model-a', expectedEffort: 'high' }
])('scopes reused draft picks to $provider with model $model and effort $effort', ({ provider, model, effort, expectedModel, expectedEffort }) => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', modelProvider: provider,
    model, effort, archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const initial: ConversationConfiguration = {
    agent: 'codex', projectPaths: [], modelProvider: 'provider-a', model: 'model-a', effort: 'high', permissionMode: 'plan', profileId: profile.id
  }
  expect(initialDraftPicks(initial, profile, null, provider)).toEqual({
    [`codex|${provider}`]: { model: expectedModel, effort: expectedEffort }
  })
})

it('resolves a changed profile provider without reusing the previous provider picks', () => {
  const profile = AgentProfile.parse({
    id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex',
    modelProvider: 'provider-a', model: 'model-a', effort: 'high', archivedAt: null, createdAt: 1, updatedAt: 1
  })
  const picks = initialDraftPicks(undefined, profile, null, 'provider-a')
  const updatedProfile = { ...profile, modelProvider: 'provider-b', model: 'model-b', effort: 'low' }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', updatedProfile, undefined, undefined)).toEqual({
    pick: { model: 'model-b', effort: 'low' }, selectedModel: 'model-b', modelId: 'model-b'
  })
})

it('falls back to the catalog default when a picked model is absent from the loaded catalog', () => {
  const picks = { 'codex|provider-b': { model: 'model-a', effort: 'high' } }
  const catalog: ChatCatalog = { models: [
    { id: 'model-b', label: 'Model B', description: null, efforts: ['low'], isDefault: true }
  ] }
  expect(resolveDraftModel(picks, 'codex', 'provider-b', null, undefined, catalog)).toEqual({
    pick: { model: 'model-a', effort: 'high' }, selectedModel: null, modelId: 'model-b'
  })
})

it('restores remembered permission mode and uses the agy-cli backend modes for Antigravity on a Gemini provider', () => {
  setLocale('zh-CN')
  const provider: ModelProvider = {
    id: 'gemini-custom',
    name: 'My Gemini',
    preset: 'custom',
    anthropic: null,
    openai: null,
    gemini: { baseUrl: 'https://generativelanguage.googleapis.com' },
    models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', contextWindow: null, maxOutput: null, efforts: ['low', 'high', 'xhigh'] }],
    defaultModel: 'gemini-4-neon',
    smallModel: 'gemini-4-neon',
    agents: ['antigravity'],
    headers: {},
    smallJobs: 'provider',
    hasKey: true,
    revision: 1,
    createdAt: 1,
    updatedAt: 1
  }
  const rpc = useCore.getState().rpc
  if (!rpc) throw new Error('missing test connection')
  useCore.setState({
    rpc: { ...rpc, features: [...rpc.features, 'chat-options', 'model-providers', 'model-provider-gemini'] },
    conversationDraftIssue: null,
    modelProviders: [provider],
    environment: {
      checkedAt: 1,
      searchPath: [],
      checks: [{ tool: 'antigravity', status: 'ok', version: '1.0.0', path: '/bin/agy', signedIn: false, runtime: { active: 'managed-acp', available: ['agy-cli', 'managed-acp'] } }],
      detectedAgents: []
    },
    conversationDraftCarry: { text: '', projects: [], agent: 'antigravity', modelProvider: provider.id, model: null }
  })
  usePreferences.setState({
    ...usePreferences.getState(),
    draftChoices: { antigravity: { mode: 'ask' } },
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'plan', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const html = renderToStaticMarkup(createElement(ConversationDraft))
  // Even though runtime.active is managed-acp (which has no plan mode), providerModes keeps plan offered and restored.
  expect(html).toContain('My Gemini')
  expect(html).toContain('aria-label="权限模式：规划"')

  usePreferences.setState({
    ...usePreferences.getState(),
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'auto', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const autoFallbackHtml = renderToStaticMarkup(createElement(ConversationDraft))
  // agy ACP under gemini-api-key does not offer auto mode, so a remembered auto falls back to ask.
  expect(autoFallbackHtml).not.toContain('自动判断')
  expect(autoFallbackHtml).toContain('逐项确认')

  usePreferences.setState({
    ...usePreferences.getState(),
    providerDraftChoices: { [providerChoiceKey('antigravity', provider.id)]: { mode: 'bypass', model: 'gemini-4-neon', effort: 'xhigh' } }
  })
  const bypassHtml = renderToStaticMarkup(createElement(ConversationDraft))
  expect(bypassHtml).toContain('全部放行')
})

describe('default permission mode in ConversationDraft', () => {
  it('resolves priority cleanly across global default, explicit override, fallback, and preserved flows', () => {
    const codexModes = ['ask', 'acceptEdits', 'plan', 'readOnly', 'bypass'] as const
    const claudeModes = ['ask', 'acceptEdits', 'plan', 'bypass'] as const
    const base: Parameters<typeof resolveDraftPermissionMode>[0] = {
      agent: 'codex',
      offeredModes: codexModes,
      profile: null,
      issue: false,
      reused: false,
      explicitMode: undefined,
      rememberedMode: 'bypass',
      investigationMode: null,
      globalDefault: null,
      catalogLoading: false
    }

    // No global default preserves remembered choice.
    expect(resolveDraftPermissionMode(base)).toEqual({ mode: 'bypass', fallbackFrom: null })
    // Global default applies over remembered choice for ordinary new conversations.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'plan' })).toEqual({ mode: 'plan', fallbackFrom: null })
    // Page-level explicit choice overrides global default.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'plan', explicitMode: 'ask' })).toEqual({ mode: 'ask', fallbackFrom: null })
    // An unsupported explicit choice falls back to the agent default rather than escalating back to globalDefault or remembered bypass.
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'bypass', explicitMode: 'auto' })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, reused: true, explicitMode: 'auto', rememberedMode: 'bypass' })).toEqual({ mode: 'ask', fallbackFrom: null })
    // Unsupported global default falls back to the agent's own default (not remembered bypass) and reports fallbackFrom.
    expect(resolveDraftPermissionMode({ ...base, globalDefault: 'auto' })).toEqual({ mode: 'acceptEdits', fallbackFrom: 'auto' })
    // Claude waiting for model catalog does not flash fallback notice for auto mode until catalog settles.
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'auto', catalogLoading: true })).toEqual({ mode: 'ask', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, agent: 'claude', offeredModes: claudeModes, globalDefault: 'auto', catalogLoading: false })).toEqual({ mode: 'ask', fallbackFrom: 'auto' })
    // Issue investigation, reused configuration, and read-only profiles keep their own rules.
    expect(resolveDraftPermissionMode({ ...base, issue: true, investigationMode: 'plan', globalDefault: 'bypass' })).toEqual({ mode: 'plan', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, reused: true, rememberedMode: 'ask', globalDefault: 'bypass' })).toEqual({ mode: 'ask', fallbackFrom: null })
    const readOnlyProfile = AgentProfile.parse({ id: '11111111-1111-4111-8111-111111111111', name: 'Reviewer', agent: 'codex', capability: 'readOnly', archivedAt: null, createdAt: 1, updatedAt: 1 })
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, globalDefault: 'bypass' })).toEqual({ mode: 'readOnly', fallbackFrom: null })
    // Held to reading by its instructions, it starts in the read-only mode where its agent has one, and the pick goes.
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, globalDefault: 'bypass', readsByInstruction: true })).toEqual({ mode: 'readOnly', fallbackFrom: null })
    expect(resolveDraftPermissionMode({ ...base, profile: readOnlyProfile, explicitMode: 'bypass', readsByInstruction: true })).toEqual({ mode: 'bypass', fallbackFrom: null })
    const geminiReader = AgentProfile.parse({ ...readOnlyProfile, agent: 'gemini' })
    expect(resolveDraftPermissionMode({ ...base, agent: 'gemini', offeredModes: ['ask', 'acceptEdits', 'plan'], profile: geminiReader, readsByInstruction: true })).toEqual({ mode: 'ask', fallbackFrom: null })
  })

  it('preselects the global default, explains fallback clearly, and highlights auto/bypass descriptions', () => {
    setLocale('zh-CN')
    const rpc = useCore.getState().rpc
    if (!rpc) throw new Error('missing test connection')
    useCore.setState({
      rpc: { ...rpc, features: [...rpc.features, 'chat-options'] },
      conversationDraftIssue: null,
      conversationDraftCarry: { text: '', projects: [], agent: 'codex', model: null },
      chatSettings: { promptSuggestions: true, defaultPermissionMode: 'plan' }
    })
    usePreferences.setState({ ...usePreferences.getState(), draftChoices: { codex: { mode: 'bypass' } } })

    // Supported global default ('plan') overrides remembered 'bypass'.
    const planHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(planHtml).toContain('aria-label="权限模式：规划"')
    expect(planHtml).not.toContain('chat-draft-permission-note')

    // Unsupported global default ('auto' on Codex) falls back to Codex default ('acceptEdits') with explanation.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'auto' } })
    const fallbackHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(fallbackHtml).toContain('aria-label="权限模式：自动"')
    expect(fallbackHtml).toContain('class="chat-draft-permission-note" data-tone="fallback"')
    expect(fallbackHtml).toContain('默认「自动判断」暂不被 Codex 支持，已采用「自动」')
    expect(fallbackHtml).toContain('在项目里自由修改，越界时才问')

    // Supported 'acceptEdits' (Codex's "自动") visibly explains which actions still ask.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'acceptEdits' } })
    const autoHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(autoHtml).toContain('class="chat-draft-permission-note"')
    expect(autoHtml).toContain('自动：在项目里自由修改，越界时才问')

    // High-privilege 'bypass' visibly explains its impact with bypass tone.
    useCore.setState({ chatSettings: { promptSuggestions: true, defaultPermissionMode: 'bypass' } })
    const bypassHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(bypassHtml).toContain('class="chat-draft-permission-note" data-tone="bypass"')
    expect(bypassHtml).toContain('全部放行：什么都不问，也不受沙箱限制')

    // Reused configuration keeps its own permissionMode instead of global 'bypass'.
    useCore.setState({
      conversationDraftFrom: { key: 'reused', title: 'Old', configuration: { agent: 'codex', projectPaths: [], permissionMode: 'ask', model: null, effort: null } }
    })
    const reusedHtml = renderToStaticMarkup(createElement(ConversationDraft))
    expect(reusedHtml).toContain('aria-label="权限模式：逐项确认"')
    expect(reusedHtml).not.toContain('data-tone="bypass"')
  })
})
