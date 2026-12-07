import os from 'node:os'
import path from 'node:path'
import type { AgentAdapter } from '../agent-adapter'
import { AcpDriver } from '../acp/acp-driver'
import { parseCodexQuick } from '../../model-metering'
import { traeDialect } from './trae-dialect'
import { traeAccounts, hasTraeCredentials } from './trae-account'
import { detectTrae, requireTrae, traeAcpArgs, traeCatalog, traeInstallation, traeQuickCommand } from './trae-cli'
import { readTraeUsage } from './trae-usage'

export const trae: AgentAdapter = {
  kind: 'trae',
  nativeRuleFiles: (env) => {
    const root = env.TRAE_HOME || path.join(os.homedir(), '.trae')
    return [
      { path: path.join(root, 'AGENTS.md'), kind: 'AGENTS.md' },
      { path: path.join(root, 'rules'), kind: 'rules' }
    ]
  },
  // Its installer keeps each release under ~/.local/share/traecli, which `traecli update` replaces;
  // the latest stable public release is in the installer's own metadata.
  maintenance: { native: {
    roots: { darwin: ['.local/share/traecli'], linux: ['.local/share/traecli'], win32: ['AppData/Local/TraeCLI'] },
    args: ['update'],
    latestUrl: 'https://lf-cdn.trae.com.cn/obj/trae-com-cn/trae-cli/v2/public/stable/latest.json'
  } },
  createDriver: (stageId, options) => new AcpDriver(traeDialect, stageId, options),
  // Extra projects go in session/new as additionalDirectories, which its ACP takes.
  command: (launch) => ({ command: 'traecli', args: traeAcpArgs(launch) }),
  permissionModes: Object.keys(traeDialect.modes),
  fallbackMode: 'acceptEdits',
  // It offers session/fork over ACP, untried; a handoff gives the new session its own tools.
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  startTimeoutMs: 60_000,
  // Auto and Full Access approve MCP calls themselves; Antumi keeps its terminal approval policy.
  mcpApproval: 'antumi',
  catalog: traeCatalog,
  detect: detectTrae,
  usage: readTraeUsage,
  accounts: traeAccounts,
  signedIn: hasTraeCredentials,
  installation: traeInstallation,
  installWithoutApplication: true,
  launch: {
    mcp: (server) => server,
    prepare: async () => ({ command: await requireTrae() }),
    ready: async () => {}
  },
  turns: { serialized: true, stopAfterCancel: { cancelGraceMs: 3000, termGraceMs: 2000 }, retryByRestart: true, denialAsMessage: true },
  optionsFromState: true,
  // Small jobs (titles, translations, branch names) go through `traecli exec`, which takes Codex's
  // flags and prints its JSON events.
  quick: { command: traeQuickCommand, parse: parseCodexQuick },
  discovery: { commands: ['traecli'], applications: {} }
}
