// Opt-in Linux smoke test: disposable profile and one temporary Secret Service item.
// No live ChatGPT account, external tunnel, or normal extension scanning ports are used.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const daemon = path.join(root, 'out/headless/main.cjs');
const temp = await mkdtemp(path.join(os.tmpdir(), 'cos-node-smoke-'));
const profile = path.join(temp, 'profile');
const project = path.join(temp, 'fixture');
const notice = path.join(temp, 'notice');
const codex = path.join(temp, 'codex');
const env = { ...process.env, CODEX_HOME: codex, CLF_BRIDGE_PORTS: '0', PATH: `${temp}:${process.env.PATH}`, COS_SMOKE_NOTICE: notice };
const cli = (...args) => execFileSync(process.execPath, [daemon, '--profile', profile, ...args], {
  cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 40_000
});
let running = null;
let sequence = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    if (running?.exitCode !== null) throw new Error('Node daemon exited before readiness');
    await sleep(50);
  }
  throw new Error('Node daemon readiness timed out');
}
async function start() {
  let stdout = '';
  running = spawn(process.execPath, [daemon, '--profile', profile, 'serve', '--show-url'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  running.stdout.on('data', chunk => { stdout += String(chunk); });
  // Never print raw output: the explicitly requested URL is a bearer credential.
  running.stderr.resume();
  const port = await waitFor(() => /browser bridge 127\.0\.0\.1:(\d+)/.exec(stdout)?.[1]);
  const url = await waitFor(() => /Private connector URL \(do not share\): (http:\/\/127\.0\.0\.1:[^\s]+)/.exec(stdout)?.[1]);
  return { bridge: `http://127.0.0.1:${port}`, url };
}
async function stop() {
  if (!running) return;
  const child = running;
  running = null;
  if (child.exitCode !== null) throw new Error('Daemon exited unexpectedly');
  const done = once(child, 'exit');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 80_000);
  try { const [code] = await done; assert.equal(code, 0, 'graceful exit'); }
  finally { clearTimeout(timer); }
}
const companion = execFileSync(process.execPath, [daemon, 'companion-build'], { encoding: 'utf8', cwd: root }).trim();
const staged = path.join(root, 'release/firefox-node', companion);
assert.equal((await readFile(path.join(staged, 'build-stamp.txt'), 'utf8')).trim(), companion);
const manifest = JSON.parse(await readFile(path.join(staged, 'manifest.json'), 'utf8'));
assert.equal(manifest.browser_specific_settings.gecko.id, 'companion-node@fxmfxmfx.github.com');
const protocol = /BRIDGE_PROTOCOL = (\d+)/.exec(await readFile(path.join(root, 'src/main/version.ts'), 'utf8'))[1];
async function bridgeCall(base, route, body, token, origin = 'moz-extension://11111111-2222-4333-8444-555555555555') {
  const headers = { origin, 'content-type': 'application/json', 'x-extension-version': manifest.version, 'x-extension-protocol': protocol,
    'x-extension-host': 'browser', 'x-extension-engine': 'gecko', 'x-extension-build': companion };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: await res.json() };
}
async function mcp(url, method, params = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method, params }), signal: AbortSignal.timeout(20_000) });
  assert.equal(res.status, 200, `MCP ${method}`);
  const body = await res.text();
  return JSON.parse(body.trim().startsWith('{') ? body : [...body.matchAll(/^data:\s*(.*)$/gm)].at(-1)[1]);
}
try {
  await mkdir(project);
  const sharedSkill = path.join(codex, 'skills', 'shared-fixture');
  await mkdir(sharedSkill, { recursive: true });
  await writeFile(path.join(sharedSkill, 'SKILL.md'), '---\nname: shared-fixture\ndescription: A shared Codex skill for the smoke test.\n---\nSkill body is read separately.\n');
  await writeFile(path.join(temp, 'notify-send'), '#!/bin/sh\nprintf "%s\\n" "$@" >> "$COS_SMOKE_NOTICE"\n', { mode: 0o700 });
  await writeFile(path.join(project, 'hello.txt'), 'node-daemon-fixture\n');
  cli('init', '--manual', '--folder', project, '--keep-urls');
  const registeredProject = JSON.parse(cli('project-add', project));
  cli('control-api', 'allow-actions');
  // Simulate an existing imported profile that had both old opt-ins disabled.
  const legacyConfigPath = path.join(profile, 'config.json');
  const legacyConfig = JSON.parse(await readFile(legacyConfigPath, 'utf8'));
  legacyConfig.multiAgent.waitForSubAgents = false;
  legacyConfig.multiAgent.wakePrimeOnWorkerFinish = false;
  await writeFile(legacyConfigPath, JSON.stringify(legacyConfig));
  const first = await start();
  const controlDir = path.join(profile, 'control-api');
  const endpoint = JSON.parse(await readFile(path.join(controlDir, 'endpoint.json'), 'utf8'));
  const controlToken = (await readFile(path.join(controlDir, 'token'), 'utf8')).trim();
  const projectReply = await fetch('http://127.0.0.1:' + endpoint.port + '/v1/workers/11111111-1111-4111-8111-111111111111/projects', { headers: { authorization: 'Bearer ' + controlToken }, signal: AbortSignal.timeout(10000) });
  assert.equal(projectReply.status, 200);
  assert.deepEqual((await projectReply.json()).projects, [registeredProject]);
  const nested = path.join(project, 'unregistered');
  await mkdir(nested);
  const workspaceReply = await fetch('http://127.0.0.1:' + endpoint.port + '/v1/workers/11111111-1111-4111-8111-111111111111/projects?' + new URLSearchParams({ workspacePath: await realpath(nested) }), { headers: { authorization: 'Bearer ' + controlToken }, signal: AbortSignal.timeout(10000) });
  assert.equal(workspaceReply.status, 200);
  const workspaceProjection = await workspaceReply.json();
  assert.deepEqual(workspaceProjection.projects, [registeredProject]);
  assert.equal(workspaceProjection.workspace.approved, true);
  assert.equal(workspaceProjection.workspace.path, await realpath(nested));
  const hello = await bridgeCall(first.bridge, '/hello');
  assert.equal(hello.status, 200);
  assert.equal(hello.body.app, 'chat-on-steroids');
  const pair = await bridgeCall(first.bridge, '/pair', { reuse: true });
  assert.equal(pair.status, 200);
  const token = pair.body.token;
  assert.ok(typeof token === 'string' && token.length === 43);
  const at = Date.now();
  const conversationId = 'c0ffee00-1111-4111-8111-111111111111';
  const observe = events => bridgeCall(first.bridge, '/events', { conversationId, events }, token);
  assert.equal((await observe([
    { kind: 'user_message', time: at, text: 'Notification smoke fixture', messageId: 'notice-user' },
    { kind: 'turn_start', time: at + 1, turnId: 'notice-interrupted' },
    { kind: 'turn_end', time: at + 2, turnId: 'notice-interrupted', outcome: 'interrupted' }
  ])).status, 200);
  assert.equal((await observe([
    { kind: 'user_message', time: at + 3, text: 'Finish this test', messageId: 'notice-user-finish' },
    { kind: 'turn_start', time: at + 4, turnId: 'notice-completed' },
    { kind: 'turn_end', time: at + 5, turnId: 'notice-completed', outcome: 'completed' }
  ])).status, 200);
  await waitFor(() => existsSync(notice));
  const key = (await readFile(path.join(profile, 'browser-workspace.key'), 'utf8')).trim();
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'list', key })).status, 401);
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'list', key: 'a'.repeat(43) }, token)).status, 403);
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'list', key }, token, 'https://chatgpt.com')).status, 403);
  const permissions = await bridgeCall(first.bridge, '/workspace-permissions', { action: 'list', key }, token);
  assert.equal(permissions.status, 200);
  assert.equal(permissions.body.roots[0].path, await realpath(project));
  assert.equal(permissions.body.nodeSettings.connectionState, 'connected');
  const { connectionState, ...settings } = permissions.body.nodeSettings;
  assert.equal(connectionState, 'connected');
  assert.equal(settings.waitForSubAgents, true);
  assert.equal(settings.wakePrimeOnWorkerFinish, true);
  const changed = { ...settings, maxWorkers: 5, waitForSubAgents: false, wakePrimeOnWorkerFinish: false,
    defaultReasoning: 'high', chatsAtOnce: 3, rotateTurnMinutes: 45, autoContinue: false, planBackend: 'chatgpt' };
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'settings', key, settings: { ...changed, maxWorkers: 999 } }, token)).status, 400);
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'settings', key, settings: changed })).status, 401);
  const saved = await bridgeCall(first.bridge, '/workspace-permissions', { action: 'settings', key, settings: changed }, token);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.nodeSettings.maxWorkers, 5);
  assert.equal(saved.body.nodeSettings.defaultReasoning, 'high');
  assert.equal(saved.body.nodeSettings.chatsAtOnce, 3);
  assert.equal(saved.body.nodeSettings.rotateTurnMinutes, 45);
  assert.equal(saved.body.nodeSettings.autoContinue, false);
  const patch = await bridgeCall(first.bridge, '/workspace-permissions', { action: 'settings', key, settings: { archiveWorkerChats: true } }, token);
  assert.equal(patch.status, 200);
  assert.equal(patch.body.nodeSettings.maxWorkers, 5);
  assert.equal(patch.body.nodeSettings.archiveWorkerChats, true);
  assert.equal((await bridgeCall(first.bridge, '/workspace-permissions', { action: 'settings', key, settings: { capabilities: { shell: true } } }, token)).status, 400);
  assert.equal(saved.body.nodeSettings.waitForSubAgents, true);
  assert.equal(saved.body.nodeSettings.wakePrimeOnWorkerFinish, true);
  const tools = await mcp(first.url, 'tools/list');
  assert.ok(tools.result.tools.some(tool => tool.name === 'read'));
  assert.ok(tools.result.tools.some(tool => tool.name === 'agents'));
  assert.ok(tools.result.tools.some(tool => tool.name === 'exec_command'));
  const file = await mcp(first.url, 'tools/call', { name: 'read', arguments: { paths: ['/fixture/hello.txt'] } });
  assert.ok(!file.result.isError && JSON.stringify(file.result).includes('node-daemon-fixture'), 'actual Core read');
  const catalog = await mcp(first.url, 'tools/call', { name: 'read', arguments: { paths: ['/skills'] } });
  const catalogText = JSON.stringify(catalog.result);
  assert.ok(catalogText.includes('/user-skills/codex/skills') && catalogText.includes('shared-fixture'));
  assert.ok(!catalogText.includes('Skill body is read separately'));
  const exec = await mcp(first.url, 'tools/call', { name: 'exec_command', arguments: { cmd: 'printf node-daemon-exec', workdir: '/fixture' } });
  assert.ok(!exec.result.isError && JSON.stringify(exec.result).includes('node-daemon-exec'), 'actual Core command');
  await stop();
  const encrypted = await readFile(path.join(profile, 'secrets.bin'));
  assert.equal(encrypted.subarray(0, 8).toString(), 'COSNODE1');
  assert.equal(encrypted.includes(Buffer.from(token)), false);
  const second = await start();
  // A kept URL and pairing token survive a clean process restart.
  assert.equal(second.url === first.url, true, 'persistent endpoint retained');
  const restored = await bridgeCall(second.bridge, '/workspace-permissions', { action: 'list', key }, token);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.nodeSettings.maxWorkers, 5);
  assert.equal(restored.body.nodeSettings.defaultReasoning, 'high');
  assert.equal(restored.body.nodeSettings.chatsAtOnce, 3);
  assert.equal(restored.body.nodeSettings.rotateTurnMinutes, 45);
  assert.equal(restored.body.nodeSettings.archiveWorkerChats, true);
  assert.equal(restored.body.nodeSettings.waitForSubAgents, true);
  assert.equal(restored.body.nodeSettings.wakePrimeOnWorkerFinish, true);
  await stop();
  const log = await readFile(path.join(profile, 'app.log'), 'utf8');
  const notices = (await readFile(notice, 'utf8')).split('\n');
  assert.equal(notices.filter(line => line === '--app-name=Chat On Steroids').length, 1, 'only a completed turn notifies');
  assert.ok(log.includes('connected (build ' + companion + ')'), 'matching companion observed by daemon');
  assert.ok(!log.includes('but this app ships'), 'no build mismatch on the prepared companion');
  console.log('PASS: standalone Node startup, real Secret Service, bridge pairing, matching companion ' + companion + ', private folder permissions, MCP catalog/read/exec, persistent restart and graceful shutdown.');
} finally {
  if (running) {
    try { await stop(); } catch { /* test has already failed */ }
  }
  // Only the test's unique keyring item, never a user's production key.
  const id = createHash('sha256').update(await realpath(profile).catch(() => profile)).digest('hex');
  try { execFileSync('secret-tool', ['clear', 'application', 'chat-on-steroids-node', 'profile', id], { stdio: 'ignore', timeout: 15_000 }); } catch { /* absent or locked */ }
  await rm(temp, { recursive: true, force: true });
}
