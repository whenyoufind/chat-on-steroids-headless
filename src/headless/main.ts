import { resolve } from 'node:path';
import { pinShippedCompanion } from '../main/extension-path.js';
declare const __COS_NODE_COMPANION_BUILD__: string;
import { mkdir, lstat } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { importDesktop, verifyDesktopImport, verifyImportedTelegramToken } from './import-desktop.js';
import { validLink } from '../main/telegram-app.js';
import { importedTopicLedgerMatches } from '../main/telegram-topics.js';
import { parseArgs } from 'node:util';
import { defaultProfile, acquireProfile } from './profile.js';
import { initNodeSecrets } from './secret-storage.js';
import { setNodeProfile } from './platform-adapter.js';
import { initConfigPath, loadConfig, getConfig, saveConfig, enableHeadlessWorkerCompletion } from '../main/config.js';
import { initSecretsPath, setSecret, getSecret, storedSecretsUnreadable } from '../main/secrets.js';
import { enableNodeWorkspaceSettings, initBrowserWorkspace } from '../main/browser-workspace.js';
import { approveFolder, onApprovedFoldersChange } from '../main/approved-folders.js';
import { addProject } from '../main/projects.js';
import { initDurableStore, readDurable, writeDurableNow, writeDurableSoon, flushDurable } from '../main/durable.js';
import { initSessionStore, flushSessions, getSessionOrNullIfMissing, getSession, listSessions, readRecentEvents, setRecordingStorageLimit } from '../main/session/store.js';
import { flushRecorder, setAgentBinder, setAgentConversationLookup, queueDeterministicAttributionRepair, onSessionChange } from '../main/session/recorder.js';
import { initConnectorProofPath, loadConnectorProof, notePluginInstalled } from '../main/connector-proof.js';
import { initBrowserProofPath, loadBrowserProof } from '../main/browser-proof.js';
import { initWorkerArchivePath, loadWorkerArchive, queueWorkerArchives, WORKER_ARCHIVE_AFTER_FINISH_MS } from '../main/worker-archive.js';
import { initSkillsPath } from '../main/skills.js';
import { initUvRuntime } from '../main/plugins/uv-runtime.js';
import { pluginManager } from '../main/plugins/manager.js';
import { loadConnectorIdentity } from '../main/connector-identity.js';
import { enrolledPluginSurfaces } from '../main/plugin-refresh.js';
import { restoreChatModels } from '../main/chat-models.js';
import { restoreRequestCorrelations } from '../main/session/correlation.js';
import { restoreBlockedChats } from '../main/session/blocked-chats.js';
import { restoreTrustedChats } from '../main/session/trusted-chats.js';
import { restoreRouteHold } from '../main/tunnel/route-settle.js';
import { openInPreferredBrowser } from '../main/browser.js';
import { startBridge, shutdownBridge, setBrowserOpener, publishRecoveredResume } from '../main/bridge.js';
import { wakeBrowserWork } from '../main/browser-wake.js';
import { connect, getStatus, onStatusChange, shutdownConnection, setConnectionLossNotifier } from '../main/connection.js';
import { initControlApiPath, startControlApi, shutdownControlApi } from '../main/control-api.js';
import { startAgentRuntimeGc, stopAgentRuntimeGc } from '../main/runtime-gc.js';
import { restoreManagedWorktrees } from '../main/worktrees/index.js';
import { agentConversation, bindConversation, archiveWorkerAssignments, managedWorkerRecoveryIdentities,
  onWorkerFinished, onWorkerChatsRetired, onSwarmPersist, onSwarmPersistNow, onRetiredWorkersPersist,
  onRetiredWorkersPersistNow, restoreRetiredWorkers, restoreSwarm, snapshotSwarm, snapshotRetiredWorkers,
  pauseSwarmForDisable, repairPrimeConversationAfterRecovery, primeFleetIn, reconcileAgentRequestOwners, waitingForSubAgents, pendingPrimeCompletionWakes,
  type SwarmSnapshot, type RetiredWorkersSnapshot } from '../main/agents.js';
import { goalSwitchEnabledFor, restoreGoalObjectives, restoreGoalSwitches, restoreGoalOutcomes, restoreGoalReplies, restoreGoalHelperSize,
  GOAL_OBJECTIVES_STATE, GOAL_SWITCHES_STATE, GOAL_OUTCOMES_STATE, GOAL_REPLIES_STATE, GOAL_HELPER_SIZE_STATE,
  type GoalObjectivesSnapshot, type GoalSwitchesSnapshot, type GoalOutcomesSnapshot, type GoalRepliesSnapshot } from '../main/goal.js';
import { CONTINUATIONS_STATE, restoreContinuations, setContinuationRecoveryHooks, type ContinuationSnapshot } from '../main/session/continuation.js';
import { runDueSchedules, safeFailureReason, type RunnerDeps } from '../main/scheduled-runs.js';
import { enqueueInput, listInputs, deliveryProof } from '../main/session/input.js';
import { stopInputStartup } from '../main/session/start-input.js';
import { unifiedExecManager } from '../main/codex/manager.js';
import { workspaceTerminalsExited } from '../main/workspace-terminal.js';
import { closeRemoteSessions } from '../main/remote/ssh.js';
import { runShutdownSequence } from '../main/shutdown.js';
import { initLogFile, logInfo, logWarn, logError, flushLogBeforeExit } from '../main/logger.js';
import { DEFAULT_RECORDING_STORAGE_GIB } from '../shared/session.js';
import { setupApiKeySlot } from '../shared/setup-profile.js';
import { TUNNEL_ID_PATTERN } from '../main/tunnel/index.js';
import { startTelegramRuntime } from '../main/telegram-runtime.js';
import { connectTelegram, disconnectTelegram, telegramView, stopTelegram, noteTelegramSessionChange, telegramDestination } from '../main/telegram-app.js';
import { DEFAULT_PHONE_PUSH, installPhonePush, pushToPhone } from '../main/phone-push.js';
import { createTurnNotifier } from '../main/turn-notifications.js';
import { approvalCardView } from '../main/approval-wait.js';
import { setFinishNotifier } from '../main/session/finish.js';
import { setStuckNotifier } from '../main/stuck-notice.js';
import { connectionLossLine } from '../main/connection-loss-notice.js';
import { mainText, restoreMainTextTranslations } from '../main/main-texts.js';

const help = `Chat On Steroids — Node daemon (Linux)
  init --tunnel-id ID [--folder PATH] [--keep-urls]  create a new profile for an OpenAI tunnel
  init --manual [--folder PATH] [--keep-urls]       use your own supported tunnel
  key [--provider openai|openrouter|custom]   read a provider key from stdin
  import-desktop PATH                import a stopped desktop profile into a NEW --profile
  activate-import                    initialize imported profile's private keyring
  telegram-import-token              verify same bot via getMe and save token from stdin
  approve PATH                       approve a local folder (daemon stopped)
  project-add PATH                   register an already approved local project (daemon stopped)
  control-api off|read-only|allow-actions  configure local API explicitly (daemon stopped)
  telegram-link [--allow-control] [--include-details] [--notifications]
                                     link a bot from private stdin (daemon stopped)
  telegram-unlink                    forget bot and account (daemon stopped)
  telegram-status                    show link state (daemon stopped)
  companion-build                    show this bundle's verified companion stamp
  check                              validate profile and required credential (daemon stopped)
  serve [--bridge-only]              run in foreground, no Electron
  --profile PATH                     select a separate private Node profile
  --show-url                         show private connector URL in your own terminal
  --help                             display this message`;

function assertLinux(): void {
  if (process.platform !== 'linux' || process.versions.electron)
    throw new Error('This daemon requires Linux and standalone Node.js, not Electron.');
}

async function restoreRuntime(directory: string): Promise<void> {
  initDurableStore(directory);
  initSessionStore(directory);
  restoreMainTextTranslations(await readDurable<unknown>('main-texts'));
  initConnectorProofPath(directory);
  initBrowserProofPath(directory);
  initWorkerArchivePath(directory);
  initControlApiPath(directory);
  initUvRuntime(directory);
  await initBrowserWorkspace(directory);
  enableNodeWorkspaceSettings(() => getStatus().state);
  await initSkillsPath(directory);
  await loadConnectorIdentity();
  await restoreChatModels();
  setRecordingStorageLimit(getConfig().sessions.storageLimitGiB ?? DEFAULT_RECORDING_STORAGE_GIB);
  await loadConnectorProof();
  await loadBrowserProof();
  await loadWorkerArchive();
  for (const surface of await enrolledPluginSurfaces()) notePluginInstalled(surface);
  await pluginManager.initialize(directory);
  onWorkerFinished(conversationId => {
    queueWorkerArchives([conversationId], Date.now(), WORKER_ARCHIVE_AFTER_FINISH_MS);
    if (getConfig().multiAgent.wakePrimeOnWorkerFinish === true) wakeBrowserWork();
  });
  onWorkerChatsRetired(conversationIds => queueWorkerArchives(conversationIds));
  restoreGoalObjectives(await readDurable<GoalObjectivesSnapshot>(GOAL_OBJECTIVES_STATE));
  restoreGoalSwitches(await readDurable<GoalSwitchesSnapshot>(GOAL_SWITCHES_STATE));
  restoreGoalOutcomes(await readDurable<GoalOutcomesSnapshot>(GOAL_OUTCOMES_STATE));
  restoreGoalReplies(await readDurable<GoalRepliesSnapshot>(GOAL_REPLIES_STATE));
  restoreGoalHelperSize(await readDurable(GOAL_HELPER_SIZE_STATE));
  // Restore access policy and caller identity before starting either HTTP listener.
  await restoreRequestCorrelations();
  await restoreBlockedChats();
  await restoreTrustedChats();
  await restoreRouteHold();
  setAgentConversationLookup(agentConversation);
  setAgentBinder(bindConversation);
  setBrowserOpener(async (url, separateWindow) => { await openInPreferredBrowser(url, { separateWindow }); });
  onSwarmPersist(() => writeDurableSoon('swarm', snapshotSwarm()));
  onSwarmPersistNow(snapshot => writeDurableNow('swarm', snapshot));
  onRetiredWorkersPersist(() => writeDurableSoon('retired-workers', snapshotRetiredWorkers()));
  onRetiredWorkersPersistNow(snapshot => writeDurableNow('retired-workers', snapshot));
  restoreRetiredWorkers(await readDurable<RetiredWorkersSnapshot>('retired-workers'));
  const saved = await readDurable<SwarmSnapshot>('swarm');
  await archiveWorkerAssignments(saved);
  restoreSwarm(saved);
  if (getConfig().roots.length) await restoreManagedWorktrees(getConfig().roots, managedWorkerRecoveryIdentities());
  if (!getConfig().multiAgent.enabled) {
    pauseSwarmForDisable('multi-agent mode is disabled');
    await writeDurableNow('swarm', snapshotSwarm());
  }
  setContinuationRecoveryHooks({ repairPrimeTransfer: repairPrimeConversationAfterRecovery, hasPrimeFleet: primeFleetIn, onRecoveredResume: publishRecoveredResume });
  await restoreContinuations(await readDurable<ContinuationSnapshot>(CONTINUATIONS_STATE));
  await reconcileAgentRequestOwners();
  startAgentRuntimeGc();
  queueDeterministicAttributionRepair();
}

function startSchedules(): ReturnType<typeof setInterval> {
  const deps: RunnerDeps = {
    session: async id => {
      const summary = await getSessionOrNullIfMissing(id);
      return summary ? { id: summary.id, conversationId: summary.conversationId ?? null, activeTurnId: summary.activeTurnId ?? null } : null;
    },
    enqueue: (input, options) => enqueueInput(input, undefined, options),
    inputs: async () => (await listInputs()).map(row => ({
      id: row.id, state: row.state, deliveredAt: row.deliveredAt, scheduled: row.scheduled,
      sendAuthorizedAt: row.sendAuthorizedAt, deliveryProof: deliveryProof(row)
    })),
    log: logInfo,
    changed: () => {}
  };
  const check = () => void runDueSchedules(Date.now(), deps).catch(error => logWarn(`scheduled runs: ${safeFailureReason(error)}`));
  check();
  return setInterval(check, 30_000);
}

/** The daemon has no app window or idle state. Desktop delivery uses the session bus. */
async function startNodePhone(): Promise<() => void> {
  installPhonePush({ settings: () => ({ ...DEFAULT_PHONE_PUSH, ...getConfig().ui.phonePush }),
    token: () => getSecret('ntfyToken'), now: Date.now, idleState: () => 'unknown',
    post: async (url, body, headers) => {
      const reply = await fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
      return { ok: reply.ok, status: reply.status };
    }, log: logInfo, telegram: telegramDestination });
  const unsubscribe = await startTelegramRuntime({ fetch }).catch(() => {
    logWarn('Telegram startup failed; Core continues');
    return () => {};
  });
  const turnNotifier = createTurnNotifier({ getSession,
    lastAnswer: async id => { const [answer] = await readRecentEvents(id, 1, { kinds: ['assistant_message'] });
      return answer?.kind === 'assistant_message' ? answer.message.text : null; },
    enabled: () => getConfig().ui.turnNotifications !== false && Boolean(process.env.DBUS_SESSION_BUS_ADDRESS),
    focused: () => false,
    automated: id => goalSwitchEnabledFor(id) || waitingForSubAgents(id) || pendingPrimeCompletionWakes(id).length > 0,
    recentlyNotified: () => false,
    show: (title, body) => {
      const plain = (value: string) => value.replace(/\0/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      execFile('notify-send', ['--app-name=Chat On Steroids', '--', plain(title), plain(body)], { timeout: 5000 }, error => {
        if (error) logWarn('Desktop completion notification failed');
      });
    },
    turnStartedAt: async id => { const [start] = await readRecentEvents(id, 1, { kinds: ['turn_start'] }); return start?.time ?? null; },
    phone: event => { void pushToPhone({ kind: 'finished', ...event }); }
  });
  turnNotifier.seed(await listSessions().catch(() => []));
  const unlisten = onSessionChange(change => {
    const ids = change.sessionIds ?? [];
    void turnNotifier.handle(ids).catch(() => logWarn('phone: turn notification failed'));
    noteTelegramSessionChange(ids);
  });
  const needsYou = (id: string) => {
    void getSession(id).catch(() => null).then(summary => {
      const card = summary?.conversationId ? approvalCardView(summary.conversationId) : null;
      return pushToPhone({ kind: 'needs-you', sessionId: id, chatTitle: summary?.title || 'Chat On Steroids',
        conversationId: summary?.conversationId ?? null,
        ...(card && !card.answer ? { approval: { sessionId: id, cardId: card.id } } : {}) });
    }).catch(() => logWarn('phone: approval notification failed'));
    return false;
  };
  setFinishNotifier((_title, _body, id) => needsYou(id));
  setStuckNotifier((_title, _body, id) => needsYou(id));
  setConnectionLossNotifier(surface => { void pushToPhone({ kind: 'failed', detail: connectionLossLine(surface, mainText) }); return false; });
  return () => { stopTelegram(); unsubscribe(); unlisten(); setFinishNotifier(null); setStuckNotifier(null); setConnectionLossNotifier(null); };
}

/** Pair without a second bridge/tunnel; never output the bot token. */
async function telegramSetup(directory: string, command: string, options: { control: boolean; details: boolean; notifications: boolean }): Promise<void> {
  initDurableStore(directory);
  initSessionStore(directory);
  const unsubscribe = await startTelegramRuntime({ fetch, offlineSetup: true });
  try {
    if (command === 'telegram-status') { console.log('Telegram: ' + (telegramView().botName && telegramView().userName ? 'linked' : 'off')); return; }
    if (command === 'telegram-unlink') { await disconnectTelegram(); console.log('Telegram unlinked.'); return; }
    const view = await connectTelegram(await readKey());
    if (view.state !== 'pairing' || !view.code || !view.codeUntil) throw new Error('Telegram pairing did not start');
    console.log(`In your private Telegram conversation with ${view.botName}, send /start ${view.code}`);
    // Do not admit ordinary remote commands during offline pairing; stop as soon as linked.
    let interrupted = false;
    const cancel = () => { interrupted = true; stopTelegram(); };
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    try {
      while (!interrupted && Date.now() < view.codeUntil && telegramView().state !== 'linked') {
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      if (telegramView().state !== 'linked') throw new Error('Telegram pairing not completed. Run telegram-link again.');
      stopTelegram();
      const config = getConfig();
      const push = { ...DEFAULT_PHONE_PUSH, ...config.ui.phonePush };
      await saveConfig({ ...config, ui: { ...config.ui, phonePush: { ...push,
        ...(options.control ? { telegramSteer: true } : {}), ...(options.details ? { includeDetails: true } : {}),
        ...(options.notifications ? { enabled: true, ntfy: false, onlyWhenAway: false } : {}) } } });
      console.log('Telegram linked. Start the regular Node service.');
    } finally { process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel); }
  } finally { stopTelegram(); unsubscribe(); await flushDurable(); }
}

async function serve(directory: string, bridgeOnly: boolean, showUrl: boolean): Promise<void> {
  // No embedded browser, native input approvals or desktop update code in this runtime.
  if (getConfig().ui.chatBrowser === 'cos' || getConfig().ui.linuxDesktopEnabled)
    throw new Error('Node mode requires an external browser and native Linux Desktop disabled.');
  if (process.env.CLF_BRIDGE_PORTS !== '0')
    execFileSync(process.execPath, [resolve(__dirname, '../../scripts/headless-openrc-guard.mjs')], { stdio: 'inherit' });
  process.env.COS_BROWSER_WORKSPACE = '1';
  process.env.COS_GUIX_MANAGED = '1';
  let schedules: ReturnType<typeof setInterval> | null = null;
  let stopPhone: (() => void) | null = null;
  let stopping = false;
  let stopResolve!: () => void;
  const stopped = new Promise<void>(resolve => { stopResolve = resolve; });
  const requestStop = () => { stopping = true; stopResolve(); };
  process.once('SIGINT', requestStop);
  process.once('SIGTERM', requestStop);
  try {
    await restoreRuntime(directory);
    if (stopping) return;
    const port = await startBridge();
    if (port === null) throw new Error('Browser bridge could not listen on loopback');
    console.log(`Node daemon PID ${process.pid}; browser bridge 127.0.0.1:${port}`);
    console.log(`Workspace key file: ${directory}/browser-workspace.key`);
    if (stopping) return;
    if (getConfig().controlApi.enabled) await startControlApi();
    if (!bridgeOnly) {
      try { stopPhone = await startNodePhone(); } catch { logWarn('Notification startup failed; Core continues'); }
      let last = '';
      let displayedUrl = '';
      onStatusChange(status => {
        if (status.state !== last) { last = status.state; console.log(`Core: ${status.state}`); }
        const url = status.publicUrl ?? (getConfig().tunnel.kind === 'manual' ? status.localUrl : null);
        if (showUrl && status.state === 'connected' && url && url !== displayedUrl) {
          displayedUrl = url;
          console.log(`Private connector URL (do not share): ${url}`);
        }
      });
      onApprovedFoldersChange(removed => {
        if (!stopping && !removed && getStatus().state === 'disconnected')
          void connect(() => !stopping).catch(() => logWarn('Core connection failed after folder approval'));
      });
      void connect(() => !stopping).catch(() => logWarn('Core connection failed; inspect local app.log'));
    }
    if (!bridgeOnly) schedules = startSchedules();
    await stopped;
  } finally {
    stopping = true;
    process.removeListener('SIGINT', requestStop);
    process.removeListener('SIGTERM', requestStop);
    if (schedules) clearInterval(schedules);
    stopPhone?.();
    stopInputStartup();
    await runShutdownSequence([
      { name: 'admission/drain', budgetMs: 40_000, run: () => [shutdownConnection(), shutdownBridge(), shutdownControlApi(), stopAgentRuntimeGc()] },
      { name: 'process cleanup', budgetMs: 15_000, run: () => [unifiedExecManager.terminateAllProcesses(), workspaceTerminalsExited(), pluginManager.close(), Promise.resolve().then(closeRemoteSessions)] },
      { name: 'recorder flush', budgetMs: 10_000, run: () => [flushRecorder()] },
      { name: 'durable flush', budgetMs: 10_000, run: () => [flushSessions(), flushDurable()] }
    ], { info: logInfo, warn: logWarn, error: logError, exit: () => {} });
  }
}

async function readKey(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('Read the key without echo in your shell and pipe it to the key command.');
  let value = '';
  for await (const chunk of process.stdin) {
    value += String(chunk);
    if (value.length > 4096) throw new Error('Key input too long');
  }
  if (!value.trim()) throw new Error('No key supplied');
  return value.trim();
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' }, profile: { type: 'string' }, 'tunnel-id': { type: 'string' },
    manual: { type: 'boolean' }, folder: { type: 'string' }, 'keep-urls': { type: 'boolean' }, 'bridge-only': { type: 'boolean' },
    'show-url': { type: 'boolean' }, provider: { type: 'string' }, 'allow-control': { type: 'boolean' }, 'include-details': { type: 'boolean' }, notifications: { type: 'boolean' }
  } });
  const [command, argument, ...extra] = positionals;
  if (values.help || !command) { console.log(help); return; }
  assertLinux();
  process.umask(0o077);
  const companion = __COS_NODE_COMPANION_BUILD__;
  pinShippedCompanion(resolve(__dirname, 'companion', companion), companion);
  if (command === 'companion-build' && !argument && !extra.length) { console.log(companion); return; }
  if (!['init', 'key', 'approve', 'project-add', 'control-api', 'check', 'serve', 'telegram-link', 'telegram-unlink', 'telegram-status', 'import-desktop', 'activate-import', 'telegram-import-token'].includes(command) || extra.length || (['approve', 'project-add', 'control-api', 'import-desktop'].includes(command) ? !argument : !!argument))
    throw new Error('Invalid command; use --help');
  if (command === 'init' && (Boolean(values.manual) === Boolean(values['tunnel-id']) ||
      (values['tunnel-id'] && !TUNNEL_ID_PATTERN.test(values['tunnel-id']))))
    throw new Error('Choose exactly one: --manual or a valid --tunnel-id.');
  if (command !== 'init' && (values.manual || values['tunnel-id'] || values.folder || values['keep-urls'])) throw new Error('Setup flags require init');
  if (command !== 'serve' && (values['bridge-only'] || values['show-url'])) throw new Error('Runtime flags require serve');
  if (values.provider && (command !== 'key' || !['openai', 'openrouter', 'custom'].includes(values.provider)))
    throw new Error('Use --provider openai, openrouter or custom only with the key command.');
  if (command !== 'telegram-link' && (values['allow-control'] || values['include-details'] || values.notifications)) throw new Error('Telegram options require telegram-link');
  const requested = values.profile ?? defaultProfile();
  if (command === 'init' && !values.profile) await mkdir(resolve(requested, '..'), { recursive: true, mode: 0o700 });
  if (command === 'import-desktop') {
    if (!values.profile) throw new Error('Specify a new --profile directory for the import.');
    // The existing production guard also detects a still-running desktop executable.
    execFileSync(process.execPath, [resolve(__dirname, '../../scripts/headless-openrc-guard.mjs')], { stdio: 'inherit' });
    const result = await importDesktop(argument!, requested);
    console.log(`Imported ${result.files} verified files; Telegram link: ${result.telegram ? 'retained' : 'absent'}. Run activate-import; re-enter credentials privately.`);
    return;
  }
  const owned = await acquireProfile(requested, command === 'init');
  try {
    setNodeProfile(owned.path);
    initConfigPath(owned.path);
    initSecretsPath(owned.path);
    initLogFile(resolve(owned.path, 'app.log'));
    let existingConfig = false;
    try {
      const info = await lstat(resolve(owned.path, 'config.json'));
      if (!info.isFile() || info.uid !== process.getuid?.()) throw new Error('Node profile config must be an owned regular file.');
      existingConfig = true;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (command === 'init' && existingConfig) throw new Error('Profile already initialized; existing settings were not changed.');
    if (command !== 'init' && !existingConfig) throw new Error('Initialize this Node profile first.');
    const imported = await lstat(resolve(owned.path, 'migration-receipt.json')).then(stat => stat.isFile(), () => false);
    if (command === 'activate-import') {
      if (!imported) throw new Error('Not an imported desktop profile.');
      await verifyDesktopImport(owned.path);
    }
    await initNodeSecrets(owned.path, command === 'init' || command === 'activate-import');
    if (command === 'activate-import') { console.log('Imported profile keyring ready. Re-enter credentials privately.'); return; }
    enableHeadlessWorkerCompletion();
    await loadConfig();
    if (command === 'init') {
      const config = getConfig();
      await saveConfig({ ...config, tunnel: { ...config.tunnel,
        kind: values.manual ? 'manual' : 'openai', tunnelId: values['tunnel-id'] ?? '' },
        ui: { ...config.ui, chatBrowser: 'firefox', linuxDesktopEnabled: false },
        mcp: { ...config.mcp, persistentUrls: values['keep-urls'] === true },
        multiAgent: { ...config.multiAgent, wakePrimeOnWorkerFinish: true } });
      if (values.folder) await approveFolder(resolve(values.folder));
      console.log(`Node profile initialized: ${owned.path}`);
    } else if (command === 'key') {
      const slot = values.provider === 'openrouter' ? 'openRouterApiKey'
        : values.provider === 'custom' ? 'customProviderApiKey' : setupApiKeySlot(getConfig().tunnel.profileId);
      await setSecret(slot, await readKey());
      console.log('Provider API key saved in encrypted storage.');
    } else if (command === 'approve') {
      await approveFolder(resolve(argument!));
      console.log('Folder approved.');
    } else if (command === 'project-add') {
      initDurableStore(owned.path);
      const project = await addProject(resolve(argument!), { chatgpt: 'later' });
      await flushDurable();
      console.log(JSON.stringify({ id: project.id, name: project.name, path: project.path }));
    } else if (command === 'control-api') {
      if (!['off', 'read-only', 'allow-actions'].includes(argument!)) throw new Error('Use control-api off, read-only or allow-actions.');
      await saveConfig({ ...getConfig(), controlApi: { enabled: argument !== 'off', allowActions: argument === 'allow-actions' } });
      console.log('Local Control API setting saved: ' + argument + '. Changes apply at next daemon start.');
    } else if (command === 'telegram-import-token') {
      if (!imported) throw new Error('Not an imported desktop profile.');
      initDurableStore(owned.path);
      const link = validLink(await readDurable<unknown>('telegram-link', { strict: true }));
      const ledger = await readDurable<unknown>('telegram-topics', { strict: true });
      if (!link || (ledger && !importedTopicLedgerMatches(ledger, link))) throw new Error('Imported Telegram identity or topic ledger invalid.');
      const token = await readKey();
      await verifyImportedTelegramToken(token, link);
      const previous = await getSecret('telegramBotToken');
      if (previous && previous !== token) throw new Error('A different bot credential already exists; no credential changed.');
      await setSecret('telegramBotToken', token);
      console.log('Imported bot credential verified; original link and topic ledger unchanged.');
    } else if (command.startsWith('telegram-')) {
      if (command === 'telegram-link')
        execFileSync(process.execPath, [resolve(__dirname, '../../scripts/headless-openrc-guard.mjs')], { stdio: 'inherit' });
      if (imported && command === 'telegram-link') {
        initDurableStore(owned.path);
        if (await readDurable<unknown>('telegram-link', { strict: true }))
          throw new Error('Use telegram-import-token to preserve the existing topic bindings.');
      }
      await telegramSetup(owned.path, command, { control: values['allow-control'] === true, details: values['include-details'] === true, notifications: values.notifications === true });
    } else {
      if (imported && !values['bridge-only']) {
        initDurableStore(owned.path);
        const link = await readDurable<unknown>('telegram-link', { strict: true });
        if (link && (!validLink(link) || !await getSecret('telegramBotToken')))
          throw new Error('Imported Telegram link requires telegram-import-token before serving.');
      }
      const apiKey = await getSecret(setupApiKeySlot(getConfig().tunnel.profileId));
      if (storedSecretsUnreadable()) throw new Error('Encrypted Node credentials are unreadable.');
      if (!values['bridge-only'] && getConfig().tunnel.kind === 'openai' && !apiKey)
        throw new Error('Set the restricted OpenAI API key with the key command before connecting.');
      if (command === 'check') {
        if (getConfig().ui.chatBrowser === 'cos' || getConfig().ui.linuxDesktopEnabled)
          throw new Error('Node mode requires an external browser and native Linux Desktop disabled.');
        console.log('Node profile and required credentials are ready.');
      } else {
        await serve(owned.path, values['bridge-only'] === true, values['show-url'] === true);
      }
    }
  } finally {
    await flushLogBeforeExit();
    await owned.release();
  }
}

void main().then(() => process.exit(0), error => {
  // No credentials, connection URLs, or raw provider output in error messages.
  console.error(error instanceof Error ? error.message : 'Node daemon failed');
  process.exit(1);
});
