import { mkdir, stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import type { AppInfo, CoreMode, ServerConfig } from '@shared/types/server'
import type { TerminalData, TerminalExit } from '@shared/types/terminal'
import type { MindeckPaths } from '../lib/paths'
import type { Platform } from '../platform/types'
import { openInVsCode } from '../lib/openInVsCode'
import { Router } from '../../ipc/router'
import { registerProjectIpc } from '../../ipc/projects.ipc'
import { registerSystemIpc } from '../../ipc/system.ipc'
import { registerContextIpc } from '../../ipc/context.ipc'
import { registerMemoryIpc } from '../../ipc/memory.ipc'
import { registerTerminalIpc } from '../../ipc/terminal.ipc'
import { registerFilesIpc } from '../../ipc/files.ipc'
import { registerScmIpc } from '../../ipc/scm.ipc'
import { registerSearchIpc } from '../../ipc/search.ipc'
import { registerLspIpc } from '../../ipc/lsp.ipc'
import { registerDebugIpc } from '../../ipc/debug.ipc'
import { registerToolsIpc } from '../../ipc/tools.ipc'
import { registerMigrateIpc } from '../../ipc/migrate.ipc'
import { registerLiveIpc } from '../../ipc/live.ipc'
import { registerSftpIpc } from '../../ipc/sftp.ipc'
import { SftpService } from '../services/sftp/SftpService'
import { registerGitHubIpc } from '../../ipc/github.ipc'
import { GitHubService, loginShellGh } from '../services/github/GitHubService'
import { registerMongoIpc } from '../../ipc/mongo.ipc'
import { MongoService } from '../services/mongo/MongoService'
import { SyncService } from '../services/cloud/SyncService'
import { CloudMemory } from '../services/memory/CloudMemory'
import { InboxService } from '../services/cloud/InboxService'
import { registerRemoteIpc } from '../../ipc/remote.ipc'
import { RemoteService } from '../services/remote/RemoteService'
import { bakedBundleHashes, bundleSource } from '../services/remote/bundle'
import { registerLintIpc } from '../../ipc/lint.ipc'
import { bundledPrettier, LintService } from '../services/lint/LintService'
import { registerNotebookIpc } from '../../ipc/notebook.ipc'
import { NotebookService } from '../services/notebook/NotebookService'
import { registerTestsIpc } from '../../ipc/tests.ipc'
import { TestService } from '../services/tests/TestService'
import { LiveServerService } from '../services/live/LiveServerService'
import { SassService } from '../services/live/SassService'
import { registerAgentsIpc } from '../../ipc/agents.ipc'
import { registerBrowserIpc } from '../../ipc/browser.ipc'
import { registerPasswordsIpc } from '../../ipc/passwords.ipc'
import { registerMailIpc } from '../../ipc/mail.ipc'
import { registerFinderIpc } from '../../ipc/finder.ipc'
import { BrowserService } from '../services/browser/BrowserService'
import { PasswordService } from '../services/passwords/PasswordService'
import { MailService } from '../services/mail/MailService'
import { MailAssist } from '@shared/mail/assist'
import { askAbout } from '../services/mail/assist'
import { mailClients } from '../services/mail/clients'
import { MusicService } from '../services/music/MusicService'
import { mediaRemoteAdapter } from '../services/music/adapter'
import { registerMusicIpc } from '../../ipc/music.ipc'
import { tunnelTarget } from '../services/browser/devServers'
import { FinderService, spotlightFor } from '../services/finder/FinderService'
import { BROWSER_TOOLS, browserTools } from '../services/ai/tools/browser'
import { MAIL_TOOLS, mailTools } from '../services/ai/tools/mail'
import { TERMINAL_TOOLS, terminalTools } from '../services/ai/tools/terminal'
import { EventHub } from './EventHub'
import { ProjectRegistry } from '../services/projects/registry'
import { ProjectService } from '../services/projects/ProjectService'
import { WorkspaceTrust } from '../services/projects/trust'
import { SystemService } from '../services/system/SystemService'
import { ContextStore } from '../services/context/contextStore'
import { ContextService } from '../services/context/ContextService'
import { VaultService } from '../services/memory/VaultService'
import { TerminalService } from '../services/terminal/TerminalService'
import { SettingsService } from '../services/settings/SettingsService'
import { FsService } from '../services/fs/FsService'
import { FilesService } from '../services/files/FilesService'
import { ScmService } from '../services/scm/ScmService'
import { SearchService } from '../services/search/SearchService'
import { LspService } from '../services/lsp/LspService'
import { DebugService } from '../services/debug/DebugService'
import { ToolsService } from '../services/tools/ToolsService'
import { MigrateService, appDataDir } from '../services/migrate/MigrateService'
import { AuthService } from '../services/auth/AuthService'
import { EventBus } from '../services/events/EventBus'
import { EventLog } from '../services/events/EventLog'
import { ServerController } from '../server/ServerController'
import { Certificates } from '../server/Certificates'
import { RemoteAccess } from '../server/RemoteAccess'
import { RemoteScope } from '../server/RemoteScope'
import { RemoteActivity } from '../server/RemoteActivity'
import { SecretStore, type Cipher } from '../services/ai/SecretStore'
import { AiService, releasedAnthropic, type ProviderFactory } from '../services/ai/AiService'
import { InlineService } from '../services/ai/InlineService'
import { ConversationStore } from '../services/ai/ConversationStore'
import { RunStore } from '../services/ai/RunStore'
import { PermissionService } from '../services/ai/PermissionService'
import { ContextBuilder } from '../services/ai/ContextBuilder'
import { AssistantService } from '../services/ai/AssistantService'
import { ToolRegistry } from '../services/ai/tools/registry'
import { builtinTools } from '../services/ai/tools/builtin'
import { GitService } from '../services/git/GitService'
import { LocalAgentServer } from '../services/agents/LocalAgentServer'
import { AgentSessionService } from '../services/agents/AgentSessionService'
import { createMcpHandler, MEMORY_TOOLS } from '../services/agents/mcp'
import { vaultJournal } from '../services/agents/journal'
import { acpSpawner } from '../services/agents/acp'
import { CloudService } from '../services/cloud/CloudService'
import { PushService } from '../services/cloud/PushService'
import { cloudConfig, type CloudConfig } from '../services/cloud/config'
import { isLicenseFree } from '@shared/types/cloud'
import { WallpaperService } from '../services/wallpaper/WallpaperService'

export interface CoreOptions {
  mode: CoreMode
  version: string
  paths: MindeckPaths
  platform: Platform
  /** Standalone server: fixed config from the environment. Desktop: from settings. */
  serverConfig?: ServerConfig
  /** Built web UI the network API serves at `/`. */
  webRoot?: string
  /** An own TLS certificate for the network API (PEM files) instead of the self-signed one. */
  tlsFiles?: { cert: string; key: string }
  /** Encrypts stored secrets (desktop: OS keychain via Electron safeStorage). */
  cipher?: Cipher
  /** Injected LLM provider factory (tests). */
  providerFactory?: ProviderFactory
  /**
   * A packaged desktop app: the environment names no program to start and no address for its key.
   * Whoever sets it could otherwise run code as the signed app, with its macOS permissions. E2E and
   * `npm run dev` run unpackaged; the server entry doesn't set this, its environment is its admin's.
   */
  released?: boolean
  /** Tell the user something (an agent needs them, new mail) — desktop: a notification while the window is in the background; clicked, `onClick`. */
  notify?: (title: string, body: string, onClick?: () => void) => void
  /** Mindeck Cloud: address, entitlement key, whether a license is required. Default: dev settings. */
  cloud?: CloudConfig & { fetch?: typeof fetch }
  /** The Mac app: the folder with the MediaRemote adapter, and how to bring another app to the front. */
  music?: { adapterDir: string; openApp: (bundle: string) => Promise<void> }
  /** Someone looks at Mindeck (desktop: its window has focus) — then no push goes to the phone. */
  isFocused?: () => boolean
  /** Someone is using Mindeck at this machine (desktop: not idle, its window in front). What a device does counts as use, too. */
  isUserActive?: () => boolean
  /** Nobody is at this machine, whatever is on its screen (desktop: no keyboard or mouse): a remote window left open counts for nothing then. */
  isUserAway?: () => boolean
}

export interface Core {
  router: Router
  hub: EventHub
  events: EventBus
  settings: SettingsService
  system: SystemService
  terminal: TerminalService
  vault: VaultService
  server: ServerController
  auth: AuthService
  assistant: AssistantService
  agents: AgentSessionService
  cloud: CloudService
  /** Jobs the phones left while this core was off: looked for when the machine wakes up, too (`look`). */
  inbox: InboxService
  /** The browser's core; the desktop app attaches its web views (`browser.attach`). */
  browser: BrowserService
  /** E-mail: the desktop tells it when the machine wakes up (`resume`). */
  mail: MailService
  /** What plays on this computer. */
  music: MusicService
  info(): AppInfo
  dispose(): Promise<void>
}

/**
 * Builds the Mindeck core — every service, wired and registered on one Router —
 * independent of its host. The Electron app binds the Router to its window's
 * IPC; the standalone server (and the desktop's optional embedded server)
 * exposes the same Router over HTTP + WebSocket.
 */
export async function createCore(opts: CoreOptions): Promise<Core> {
  const { paths, platform } = opts
  // Only the user may look into Mindeck's data (transcripts, grants, tokens).
  await mkdir(paths.dataDir, { recursive: true, mode: 0o700 })

  const settings = new SettingsService(paths.settingsFile)
  await settings.init()

  const hub = new EventHub()

  // Every MindeckEvent: kept in the EventLog (the newest in memory and in a file
  // in the data folder) and pushed live to every client for the activity timeline.
  const eventLog = new EventLog(paths.eventsFile)
  await eventLog.load()
  const events = new EventBus({ sink: eventLog, broadcast: (event) => hub.publish('events:event', event) })
  const runs = new RunStore(paths.runsFile)
  await runs.load()

  const projects = new ProjectService(new ProjectRegistry(paths.dataDir), platform)
  const projectById = (id: string) => projects.list().find((p) => p.id === id)
  await projects.init()
  // Workspace trust (BE-SEC-01): a project's own tools run only once the user trusts it.
  const trust = new WorkspaceTrust(() => projects.list())

  const system = new SystemService((snapshot) => hub.publish('system:tick', snapshot))

  const context = new ContextService({
    store: new ContextStore(paths.dataDir),
    resolvePath: (id) => projects.getProjectPath(id),
    onProgress: (progress) => hub.publish('context:progress', progress)
  })

  // Memory = Obsidian-compatible markdown vault; created lazily, never at boot.
  const vault = new VaultService({
    settings,
    platform,
    defaultRoot: paths.defaultVaultRoot,
    onChange: (change) => {
      hub.publish('memory:changed', change)
      cloudMemory.changed()
    },
    cloudVault: () => cloudMemory.vault,
    // The desktop UI reports its language to the browser service at start (browser:ui).
    locale: () => browser.hostEvents().locale()
  })

  // Passwords (like Apple's): in the keychain-encrypted store, opened with Touch ID; the browser fills and offers them.
  const passwords: PasswordService = new PasswordService({
    file: join(paths.dataDir, 'passwords.json'),
    cipher: opts.cipher,
    auth: platform.authenticate,
    publish: (event, payload) => hub.publish(event, payload),
    fill: (tabId, login): boolean => browser.fillLogin(tabId, login),
    reason: () => (browser.hostEvents().locale() === 'de' ? 'deine Passwörter anzeigen' : 'show your passwords'),
    devices: () => auth.devices()
  })

  // The browser (§12.9): tabs, history and sessions here; the desktop app attaches the web views.
  const browser = new BrowserService({
    passwords,
    dir: join(paths.dataDir, 'browser'),
    settings,
    publish: (channel, payload) => hub.publish(channel, payload),
    openExternal: platform.openExternal,
    appForUrl: platform.appForUrl,
    openPath: platform.openPath,
    revealPath: platform.revealPath,
    pickFolder: platform.pickFolder,
    // The Chromium inside Electron (the Web Store serves extensions per Chrome version).
    chromeVersion: process.versions.chrome,
    // Other browsers' profiles are the desktop user's; a headless core has none to import.
    ...(platform.kind === 'desktop' ? { importEnv: { home: homedir(), platform: process.platform, env: process.env } } : {})
  })
  await browser.init()

  // Interactive shells for the user (phase PT) — not an agent tool (§8.1). Their
  // output also tells the browser which dev servers just started.
  const terminal: TerminalService = new TerminalService({
    emit: (channel, payload) => {
      hub.publish(channel, payload as never)
      if (channel === 'terminal:exit') return browser.devServers.exit((payload as TerminalExit).id)
      if (channel !== 'terminal:data') return
      const { id, data } = payload as TerminalData
      browser.devServers.feed({ id, projectId: terminal.info(id)?.projectId }, data)
    },
    resolveProject: projectById,
    settings,
    dir: paths.dataDir
  })

  const fs = new FsService()
  // The editor's project files — paths resolve against the project registry.
  // Deleted project files go to the OS trash (a headless core keeps its own in the data folder).
  const fileTrash = join(paths.dataDir, 'file-trash')
  const files = new FilesService(
    (id) => projects.getProjectPath(id),
    (abs) => platform.trashItem(abs, fileTrash)
  )
  const scm = new ScmService((id) => projects.getProjectPath(id), undefined, (root) => trust.folder(root))
  // Language servers and debuggers Mindeck installs live in its data folder.
  const devTools = new ToolsService({ dir: join(paths.dataDir, 'tools'), publish: hub.publish.bind(hub, 'tools:progress') })
  const lsp = new LspService({
    resolveRoot: (id) => projects.getProjectPath(id),
    trusted: (id) => trust.project(id),
    node: platform.node,
    servers: { tools: devTools, onDiagnostics: hub.publish.bind(hub, 'lsp:diagnostics') }
  })
  // Trusted (or restricted again): TypeScript switches to the project's own (or Mindeck's), other servers restart.
  projects.onTrustChange((p) => void lsp.retrust(p.id))
  const debug = new DebugService({
    resolveRoot: (id) => projects.getProjectPath(id),
    publish: (channel, payload) => hub.publish(channel, payload as never),
    tools: devTools,
    lsp,
    node: platform.node
  })
  // A headless core has no desktop to give roles: its first paired device is admin.
  const auth = new AuthService(paths.devicesFile, undefined, opts.mode === 'server')

  // The router asks the server controller whether remote shells are allowed,
  // the cloud whether Mindeck is licensed, and RemoteAccess what a device may
  // reach (only ever called per request, after all of them exist).
  // What paired devices may reach: the shared folders and the desktop's projects, never keys or system folders.
  const remoteAccess = new RemoteAccess({
    roots: () => controller.remoteRoots(),
    projects: () => projects.list(),
    remoteShell: () => controller.remoteTerminal(),
    dirs: (path) => fs.dirs(path),
    protectedDirs: [paths.dataDir]
  })
  // …and what they see of the core's activity: sessions, conversations, approvals and events of those projects only.
  const conversations = new ConversationStore(paths.dataDir)
  const remoteScope = new RemoteScope({
    access: remoteAccess,
    sessionProject: (id) => agents.projectOf(id),
    sessionFolder: (id) => agents.folderOf(id),
    conversationProject: (id) => conversations.projectOf(id),
    pending: () => permissions.list()
  })
  // What devices do with the computer's files: into the audit log.
  const remoteActivity = new RemoteActivity({
    devices: () => auth.devices(),
    log: (type, deviceId, payload) => events.emit(type, { actor: { kind: 'device', id: deviceId }, payload }),
    used: () => cloud.deviceUsed()
  })

  const router = new Router({
    remoteTerminal: () => controller.remoteTerminal(),
    licensed: (channel) => isLicenseFree(channel) || cloud.allowed(),
    guard: (channel, payload) => remoteScope.guard(channel, payload),
    shape: (channel, data) => remoteScope.result(channel, data),
    observe: (channel, payload, data, ctx) => remoteActivity.observe(channel, payload, data, ctx)
  })

  const controller: ServerController = new ServerController({
    mode: opts.mode,
    version: opts.version,
    router,
    hub,
    auth,
    settings: opts.serverConfig ? undefined : settings,
    fixedConfig: opts.serverConfig,
    webRoot: opts.webRoot,
    certificates: new Certificates({ dir: paths.tlsDir, files: opts.tlsFiles }),
    onClients: (count) => system.setRemoteClients(count),
    scope: remoteScope.event.bind(remoteScope),
    // A phone's browser opens a dev server through the core: one a terminal here started, as far as remote shells reach.
    forward: (_device, port) => {
      if (!controller.remoteTerminal()) return { error: 'remote-terminal-disabled' }
      // Never the core's own doors, whatever a terminal printed — nor a Remote-SSH tunnel (another machine's core, which sees it as its own loopback).
      if (port === controller.port() || port === local.port || remote.list().some((r) => r.url && Number(new URL(r.url).port) === port)) return { error: 'forbidden' }
      return tunnelTarget(browser.devServers.list(), port) ?? { error: 'not-a-dev-server' }
    },
    // Away access: the relay finds the core by its install id, with the core's own session.
    relay: { cloudUrl: () => cloudCfg.url, token: () => cloud.sessionToken(), installId: () => cloud.installId() }
  })

  const info = (): AppInfo => {
    const relay = controller.relayInfo()
    return {
      mode: opts.mode,
      version: opts.version,
      platform: process.platform,
      hostname: hostname(),
      remoteTerminal: controller.remoteTerminal(),
      ...(relay ? { relay } : {})
    }
  }

  // The assistant: provider, context engine, tools behind the permission gate.
  // One store for every secret (LLM key, cloud session) — one writer per file.
  const secrets = new SecretStore(paths.secretsFile, opts.cipher)
  // Without a key of one's own, the assistant asks Mindeck Cloud (signed in, with the account's AI credit).
  const ai = new AiService({
    settings,
    secrets,
    factory: opts.providerFactory ?? (opts.released ? releasedAnthropic : undefined),
    cloud: { baseUrl: `${(opts.cloud ?? cloudConfig(false)).url}/ai`, token: () => cloud.sessionToken(), info: () => cloud.aiInfo() }
  })

  // The Mindeck account: sign-in, the trial clock and the license (Mindeck Cloud).
  const cloudCfg: CloudConfig & { fetch?: typeof fetch } = opts.cloud ?? cloudConfig(false)
  const cloud: CloudService = new CloudService({
    baseUrl: cloudCfg.url,
    publicKey: cloudCfg.publicKey,
    enforced: cloudCfg.enforced,
    follower: cloudCfg.follower,
    leasesOnly: cloudCfg.leasesOnly,
    client: opts.mode,
    version: opts.version,
    deviceName: hostname(),
    platform: process.platform,
    file: paths.cloudFile,
    secrets,
    isUserActive: opts.isUserActive,
    isUserAway: opts.isUserAway,
    onStatus: (status) => {
      hub.publish('cloud:status', status)
      // Signed in or out: the relay link goes with the core's session.
      controller.relayRefresh()
    },
    fetch: cloudCfg.fetch
  })
  await cloud.init()
  // The memory synced through Mindeck Cloud, end-to-end encrypted: off until the user turns it on.
  const cloudMemory: CloudMemory = new CloudMemory({
    file: join(paths.dataDir, 'memory-cloud.json'),
    secrets,
    cloud,
    store: vault.synced(hostname().replace(/\.local$/, '')),
    place: vault.place.bind(vault),
    onStatus: (status) => hub.publish('memory:cloudStatus', status)
  })
  await cloudMemory.init()
  const permissions = new PermissionService({
    file: paths.grantsFile,
    events,
    onRequest: (req) => hub.publish('permission:request', req),
    onResolved: (res) => hub.publish('permission:resolved', res)
  })
  const tools = new ToolRegistry([...builtinTools({ vault, projects, context, system }), ...browserTools(browser), ...terminalTools({ terminal, projects }), ...mailTools(() => mail)])
  // Mail is offered only to the agents the user turned it on for.
  const mailFor = (agentId: string): boolean => mail.agents().some((a) => a === agentId)
  const agentTools = opts.mode === 'desktop' ? [...MEMORY_TOOLS, ...BROWSER_TOOLS, ...TERMINAL_TOOLS] : MEMORY_TOOLS
  const contextBuilder = new ContextBuilder({
    user: () => system.user(),
    projects: () => projects.list(),
    projectContext: (id) => context.get(id),
    vaultStatus: () => vault.status(),
    search: (q) => vault.search(q)
  })
  const assistant = new AssistantService({
    ai,
    store: conversations,
    runs,
    tools,
    permissions,
    events,
    mail: mailFor,
    context: contextBuilder,
    publish: (channel, payload) => hub.publish(channel, payload),
    remoteShell: () => controller.remoteTerminal(),
    remoteAccess
  })

  // The agent cockpit: the user's own coding agents (Claude Code), each in a
  // PTY, reporting back through hooks and reading Mindeck's memory over MCP —
  // both on a this-computer-only endpoint with a token per session.
  // Pushes to the phone (Mindeck Cloud) when an agent needs the user and Mindeck is in the background.
  const push = new PushService({
    baseUrl: cloudCfg.url,
    token: () => cloud.sessionToken(),
    settings,
    focused: opts.isFocused ?? (() => false),
    fetch: cloudCfg.fetch
  })
  const local: LocalAgentServer = new LocalAgentServer({
    hook: (id, body, signal) => agents.handleHook(id, body, signal),
    mcp: (id, body) => agents.handleMcp(id, body)
  })
  const agents: AgentSessionService = new AgentSessionService({
    dir: paths.agentsDir,
    // Pasted images in the data folder (0700), not in a /tmp other users share.
    tempDir: join(paths.agentsDir, 'images'),
    worktreesDir: paths.worktreesDir,
    chatsDir: paths.chatsDir,
    terminal,
    git: new GitService({ trusted: (dir) => trust.folder(dir) }),
    server: local,
    permissions,
    events,
    projects: projectById,
    publish: (channel, payload) => hub.publish(channel, payload),
    // The browser lives in the desktop window, and so do the terminals an agent's commands show up in:
    // only a desktop core offers them to agents. Their write tools pass Mindeck's own approval, whatever the agent's settings.
    mcp: createMcpHandler(tools, opts.version, (agentId) => (mailFor(agentId) ? [...agentTools, ...MAIL_TOOLS] : agentTools), permissions),
    journal: vaultJournal(vault),
    notify:
      opts.notify &&
      ((title: string, body: string) => {
        void music.duck()
        opts.notify?.(title, body)
      }),
    push: push.send.bind(push),
    vaultRoot: async () => (await vault.status()).root,
    // npx in a folder of Mindeck's: never the adapter (or registry) a cloned repository brings.
    spawnAcp: acpSpawner(join(paths.agentsDir, 'npm')),
    claudeBin: (!opts.released && process.env.MINDECK_CLAUDE_BIN) || undefined,
    openFolder: (path) => openInVsCode(path, platform)
  })
  await Promise.all([agents.init(), local.start()])
  // What the paired phones left in Mindeck Cloud while this core was off.
  const inbox = new InboxService({
    file: join(paths.dataDir, 'inbox.json'),
    secrets,
    cloud,
    devices: auth.devices.bind(auth),
    dispatch: router.dispatch.bind(router),
    push: push.send.bind(push),
    log: (id, payload) => events.emit('device.inbox', { actor: { kind: 'device', id }, payload })
  })

  registerProjectIpc(router, projects, remoteAccess)
  registerSystemIpc(router, system)
  registerContextIpc(router, context)
  registerMemoryIpc(router, vault, cloudMemory)
  registerTerminalIpc(router, terminal)
  registerFilesIpc(router, files)
  registerScmIpc(router, scm)
  const search = new SearchService({ resolveRoot: (id) => projects.getProjectPath(id), publish: hub.publish.bind(hub, 'search:progress') })
  registerSearchIpc(router, search, remoteAccess)
  registerLspIpc(router, lsp)
  registerDebugIpc(router, debug)
  registerToolsIpc(router, devTools)
  registerMigrateIpc(router, new MigrateService({ home: homedir(), appData: appDataDir(), settings, snippetsFile: join(paths.dataDir, 'snippets.json') }))
  const editorSettings = () => settings.get().editor
  const liveServer = new LiveServerService({
    resolveRoot: (id) => projects.getProjectPath(id),
    settings: () => editorSettings()?.liveServer,
    // Pages open in Mindeck's own browser (the system's when the user prefers it, or without a window).
    open: async (url) => {
      if (!browser.openFromApp(url)) await platform.openExternal?.(url)
    },
    publish: (servers) => {
      browser.setLivePorts(servers.map((s) => s.port))
      hub.publish('liveServer:changed', servers)
    }
  })
  registerSftpIpc(router, new SftpService({ resolveRoot: (id) => projects.getProjectPath(id), trusted: (id) => trust.project(id), publish: hub.publish.bind(hub, 'sftp:progress') }))
  registerGitHubIpc(router, new GitHubService({ resolveRoot: (id) => projects.getProjectPath(id), trusted: (dir) => trust.folder(dir), gh: loginShellGh, scm: (id) => scm.status(id) }))
  const mongo = new MongoService({ secrets })
  registerMongoIpc(router, mongo)
  registerLiveIpc(router, liveServer, new SassService((id) => projects.getProjectPath(id), () => editorSettings()?.sass))
  registerAgentsIpc(router, agents, push)
  registerBrowserIpc(router, browser)
  registerPasswordsIpc(router, passwords)
  registerFinderIpc(
    router,
    new FinderService({
      alsoWritable: [paths.homeDir],
      openPath: platform.openPath,
      revealPath: platform.revealPath,
      openExternal: platform.openExternal,
      trash: (path) => platform.trashItem(path, dirname(path)),
      restorableTrash: platform.restorableTrash,
      clipboard: platform.fileClipboard,
      spotlight: spotlightFor(process.platform),
      progress: hub.publish.bind(hub, 'finder:progress')
    })
  )
  router.register('app:info', () => info())
  router.register('devServers:list', () => browser.devServers.list())
  router.register('fs:dirs', ({ path }, ctx) => (ctx.transport === 'remote' ? remoteAccess.dirs(path) : fs.dirs(path)))
  router.register('server:status', () => controller.status())
  router.register('server:configure', async ({ remoteRoots, ...patch }) =>
    controller.configure(remoteRoots ? { ...patch, remoteRoots: await remoteAccess.validateRoots(remoteRoots) } : patch)
  )
  router.register('server:createPairingCode', ({ role }) => controller.createPairingCode(role))
  router.register('server:devices', () => controller.devices())
  router.register('server:inboxKey', (_req, ctx) => (ctx.deviceId ? inbox.keyFor(ctx.deviceId) : null))
  router.register('server:revokeDevice', ({ id }, ctx) => {
    // Unpairing itself is every device's right; removing others is an admin's.
    if (ctx.transport === 'remote' && ctx.role !== 'admin' && id !== ctx.deviceId) {
      throw Object.assign(new Error('Removing other devices needs the admin role'), { code: 'admin-only' })
    }
    return controller.revoke(id)
  })
  router.register('server:setDeviceRole', ({ id, role }) => controller.setDeviceRole(id, role))
  router.register('ai:status', () => ai.status())
  router.register('ai:setKey', ({ key }) => ai.setKey(key))
  router.register('ai:clearKey', () => ai.clearKey())
  router.register('ai:configure', (patch) => ai.configure(patch))
  router.register('ai:agents', () => assistant.agents())
  router.register('ai:tools', () => tools.info())
  router.register('ai:conversations', () => assistant.conversations())
  router.register('ai:conversation', ({ id }) => assistant.conversation(id))
  router.register('ai:send', (req, ctx) => assistant.send(req, ctx))
  router.register('ai:cancel', ({ conversationId }) => assistant.cancel(conversationId))
  router.register('ai:deleteConversation', ({ id }) => assistant.remove(id))
  router.register('ai:runs', ({ limit }) => assistant.runs(limit))
  const inline = new InlineService({ ai, publish: hub.publish.bind(hub, 'ai:inlineDelta') })
  router.register('ai:inlineComplete', (req) => inline.complete(req))
  router.register('ai:inlineEdit', (req, ctx) => inline.edit(req, ctx))
  router.register('ai:inlineCancel', ({ requestId }) => inline.cancel(requestId))
  // "Always allow" is the desktop's to give: devices are not offered it.
  router.register('permission:pending', (_req, ctx) => permissions.list().map((r) => (ctx.transport === 'remote' ? { ...r, allowAlways: false } : r)))
  router.register('permission:respond', ({ id, decision }, ctx) =>
    permissions.respond(id, decision, ctx.transport === 'remote' ? { deviceId: ctx.deviceId, shells: controller.remoteTerminal() } : undefined)
  )
  router.register('permission:grants', () => permissions.grants())
  router.register('permission:revoke', ({ agentId, toolName, projectId }) => permissions.revoke(agentId, toolName, projectId))
  router.register('events:recent', (q) => eventLog.recent(q))
  router.register('cloud:status', () => cloud.status())
  router.register('cloud:login', (req) => cloud.login(req))
  router.register('cloud:register', (req) => cloud.register(req))
  router.register('cloud:logout', () => cloud.logout())
  router.register('cloud:refresh', () => cloud.refresh())
  router.register('cloud:resendVerification', () => cloud.resendVerification())
  router.register('cloud:forgotPassword', (req) => cloud.forgotPassword(req))
  router.register('cloud:checkout', ({ waiver }) => cloud.checkout(waiver === true))
  router.register('cloud:waiver', () => cloud.waiver())
  router.register('cloud:adopt', ({ token, account, revokedKids }) => cloud.adopt(token, account, revokedKids))
  router.register('cloud:installId', () => ({ installId: cloud.installId() }))
  // Settings Sync: the account keeps one copy of the editor settings, snippets, look and language.
  const sync = new SyncService({ cloud, settings, snippetsFile: join(paths.dataDir, 'snippets.json') })
  router.register('cloud:syncStatus', () => sync.status())
  router.register('cloud:syncPush', ({ force, ...ui }) => sync.push(ui, force))
  router.register('cloud:syncPull', () => sync.pull())
  // The look the desktop, its web UI and the paired phones share: who changes it, changes it everywhere.
  // Transparent on the phones: the desktop's wallpaper behind their panels — watched while it is the shared look.
  const wallpaper = new WallpaperService({ source: opts.platform.wallpaper, publish: (id) => hub.publish('wallpaper:changed', { id }), stat: (path) => stat(path) })
  wallpaper.watch(settings.get().appearance?.surface === 'clear')
  router.register('appearance:get', () => settings.get().appearance ?? null)
  router.register('appearance:set', async ({ accent, surface }) => {
    const appearance = { accent, surface }
    await settings.update({ appearance })
    hub.publish('appearance:changed', appearance)
    wallpaper.watch(surface === 'clear')
    return appearance
  })
  router.register('wallpaper:get', ({ have }) => wallpaper.get(have))
  // Remote-SSH and Dev Containers: this core starts Mindeck elsewhere and opens a window on it.
  const remote = new RemoteService({
    version: opts.version,
    licensed: cloudCfg.enforced,
    deviceName: hostname(),
    bundle: bundleSource({ version: opts.version, dir: join(paths.dataDir, 'remote'), devDir: join(__dirname, '..', 'remote'), sha256: bakedBundleHashes() }),
    secrets,
    entitlement: cloud.entitlement.bind(cloud),
    followerLease: cloud.followerLease.bind(cloud),
    openWindow: opts.platform.openRemoteWindow,
    publish: (list) => {
      hub.publish('remote:changed', list)
      cloud.setRemoteSessions(list.filter((c) => c.state === 'ready').length)
    },
    // ProxyCommand and LocalCommand in it run when connecting.
    sshConfig: (!opts.released && process.env.MINDECK_SSH_CONFIG) || undefined,
    node: platform.node
  })
  hub.subscribe((channel) => {
    if (channel === 'cloud:status') remote.licenseChanged()
  })
  registerRemoteIpc(router, remote, (id) => projects.getProjectPath(id), (id) => trust.project(id))
  // ESLint and Prettier: the project's own, in a worker per project.
  const lint = new LintService({ resolveRoot: (id) => projects.getProjectPath(id), trusted: (id) => trust.project(id), prettier: bundledPrettier(), node: platform.node })
  registerLintIpc(router, lint)
  // The test explorer: the project's runners, Mindeck's debugger.
  const notebooks = new NotebookService({ resolveRoot: (id) => projects.getProjectPath(id), trusted: (id) => trust.project(id), publish: hub.publish.bind(hub, 'notebook:event') })
  registerNotebookIpc(router, notebooks)
  registerTestsIpc(router, new TestService({ resolveRoot: (id) => projects.getProjectPath(id), publish: hub.publish.bind(hub, 'tests:changed'), debug: debug.start.bind(debug) }))

  // E-mail (docs/MAIL_PLAN.md): the user's accounts over IMAP, cached in files; passwords with the other secrets.
  const mail: MailService = new MailService({
    dir: join(paths.dataDir, 'mail'),
    secrets,
    publish: hub.publish.bind(hub),
    notify: opts.notify,
    locale: browser.hostEvents().locale,
    openPath: platform.openPath,
    projectById,
    openExternal: platform.openExternal,
    oauthClients: mailClients(),
    // New mail on the phone: through the same pushes as the agents' (off with them, quiet while Mindeck is in front).
    push: push.send.bind(push),
    signedIn: async () => !!(await cloud.sessionToken())
  })
  await mail.init()
  registerMailIpc(
    router,
    mail,
    new MailAssist({
      mail,
      ask: askAbout(ai),
      context: contextBuilder.build.bind(contextBuilder),
      vault,
      projects,
      locale: browser.hostEvents().locale
    })
  )

  // Music (docs/MUSIC_PLAN.md): what plays on this computer, favorites and project soundtracks.
  const music: MusicService = new MusicService({
    file: join(paths.dataDir, 'music.json'),
    adapter: opts.music && mediaRemoteAdapter(opts.music.adapterDir),
    openApp: opts.music?.openApp,
    publish: hub.publish.bind(hub, 'music:changed')
  })
  await music.init()
  registerMusicIpc(router, music)

  events.emit('app.started', { payload: { version: opts.version, mode: opts.mode } })

  // Last: everything a job may call is there now.
  inbox.start()

  return {
    router,
    hub,
    events,
    settings,
    system,
    terminal,
    vault,
    server: controller,
    auth,
    assistant,
    agents,
    cloud,
    inbox,
    browser,
    mail,
    music,
    info,
    async dispose() {
      await mail.dispose()
      await music.dispose()
      wallpaper.dispose()
      cloud.dispose()
      await assistant.dispose()
      await agents.dispose()
      await local.close()
      system.dispose()
      cloudMemory.dispose()
      inbox.dispose()
      vault.dispose()
      lsp.dispose()
      liveServer.dispose()
      debug.dispose()
      await mongo.dispose()
      remote.dispose()
      lint.dispose()
      search.dispose()
      notebooks.dispose()
      terminal.killAll()
      await terminal.saved()
      await browser.dispose()
      await controller.stop()
      await eventLog.flush()
    }
  }
}
