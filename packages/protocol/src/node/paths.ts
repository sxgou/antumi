import os from 'node:os'
import path from 'node:path'
import { DAEMON_PROTOCOL_VERSION } from './daemon-protocol'

export function antumiHome(env: NodeJS.ProcessEnv = process.env, homedir: string = os.homedir()): string {
  return env.ANTUMI_HOME ? path.resolve(env.ANTUMI_HOME) : path.join(homedir, '.antumi')
}

export type AntumiPaths = {
  home: string
  database: string
  coreEndpoint: string
  worktrees: string
  // Every folder worktrees were laid out under, the user's picks among them, so none is lost track of.
  worktreeRoots: string
  // Where the daemon says it listens and with which token; owner-only.
  daemonEndpoint: string
  // Taken by a starting daemon so two cannot serve the same home.
  daemonLock: string
  // Task source instances and their settings; no secrets.
  sourcesConfig: string
  // Credential records for task sources; owner-only.
  credentials: string
  // Machine-level behavior owned by core, not by a particular desktop window.
  awakeConfig: string
  // How chats run: whether agents suggest the user's next message.
  chatSettings: string
  // Where the first Jira integration kept its settings and token; migrated on start.
  legacyJiraConfig: string
  // Images, by content hash; owner-only.
  attachments: string
  sessions: string
  // The hosted browser: where the desktop app says its host listens (owner-only), for core to
  // connect to. Earlier versions kept a Chromium download and profile here too.
  browser: string
  browserHostFile: string
  // Agent Skills Antumi installed: their repositories, the lock that pins them, and the bundles
  // built from them for agents.
  skills: string
  // The user's MCP servers; their secrets are in credentials.
  mcpServers: string
  modelProviders: string
  // The agents' accounts, and the config folder of each but the user's own.
  agentAccounts: string
  agentAccountHomes: string
  // Which projects' setup and check commands the user allowed, by a hash of them.
  projectTrust: string
  // WorkBuddy's plugins, installed by its CLI into a config folder of their own that every WorkBuddy account shares.
  workbuddyPlugins: string
}

export function antumiPaths(home: string = antumiHome()): AntumiPaths {
  return {
    home,
    database: path.join(home, 'antumi.db'),
    coreEndpoint: path.join(home, 'core.json'),
    worktrees: path.join(home, 'worktrees'),
    worktreeRoots: path.join(home, 'worktree-roots.json'),
    daemonEndpoint: path.join(home, `daemon-v${DAEMON_PROTOCOL_VERSION}.json`),
    daemonLock: path.join(home, `daemon-v${DAEMON_PROTOCOL_VERSION}.lock`),
    sourcesConfig: path.join(home, 'sources.json'),
    credentials: path.join(home, 'credentials.json'),
    awakeConfig: path.join(home, 'awake.json'),
    chatSettings: path.join(home, 'chat-settings.json'),
    legacyJiraConfig: path.join(home, 'jira.json'),
    attachments: path.join(home, 'attachments'),
    sessions: path.join(home, 'sessions'),
    browser: path.join(home, 'browser'),
    browserHostFile: path.join(home, 'browser', 'host.json'),
    skills: path.join(home, 'skills'),
    mcpServers: path.join(home, 'mcp-servers.json'),
    modelProviders: path.join(home, 'model-providers.json'),
    agentAccounts: path.join(home, 'agent-accounts.json'),
    agentAccountHomes: path.join(home, 'agent-accounts'),
    projectTrust: path.join(home, 'project-trust.json'),
    workbuddyPlugins: path.join(home, 'workbuddy-plugins')
  }
}
