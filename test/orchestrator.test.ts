import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promises as fs } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { build } from 'esbuild';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, expect, it } from 'vitest';
import { CosClient } from '../src/orchestrator/client.js';
import { makeTempDir, removeTempDir } from './helpers.js';

let directory: string | undefined;
let server: ReturnType<typeof createServer> | undefined;
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
  if (directory) { await removeTempDir(directory); directory = undefined; }
});

async function fixture() {
  directory = await makeTempDir('cos-orchestrator-');
  const profile = directory;
  const control = path.join(profile, 'control-api');
  await fs.mkdir(control, { mode: 0o700 });
  const token = randomBytes(32).toString('base64url');
  const runId = randomUUID();
  let requests = 0;
  let mutations = 0;
  let failMutation = false;
  const bodies: unknown[] = [];
  const status = { runId, freeWorkerSlots: 1, retainedHistory: false, workers: [{
    id: 'worker-1', runId, allocationId: runId, label: 'Test', state: 'invited', conversationId: null,
    sessionId: null, turnId: null, pending: 0, awaitingAck: 0, revivable: false, managedWorktree: false,
    worktree: null, model: null, reasoningEffort: null, contextTokens: 0
  }] };
  server = createServer((req, res) => {
    requests++;
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401); res.end('{"error":"unauthorized"}'); return; }
    if (req.method === 'POST') {
      mutations++;
      if (failMutation) { req.destroy(); return; }
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.end(JSON.stringify({ runId, queued: [] }));
      });
      return;
    }
    if (req.url?.includes('/projects?')) {
      res.end(JSON.stringify({ projects: [], workspace: { path: profile, approved: true, virtual: '/approved' } }));
      return;
    }
    res.end(JSON.stringify(status));
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  await fs.writeFile(path.join(control, 'token'), token + '\n', { mode: 0o600 });
  await fs.writeFile(path.join(control, 'endpoint.json'), JSON.stringify({ protocol: 1, port: (server.address() as AddressInfo).port }), { mode: 0o600 });
  return { profile, runId, counts: () => ({ requests, mutations }), fail: () => { failMutation = true; }, status, bodies };
}

it('persists one owner per workspace under concurrent starts and refuses cross-workspace implicit reuse', async () => {
  directory = await makeTempDir('cos-owner-');
  const workspace = path.join(directory, 'repo');
  const other = path.join(directory, 'other');
  await Promise.all([fs.mkdir(workspace), fs.mkdir(other)]);
  const clients = await Promise.all(Array.from({ length: 8 }, () => CosClient.create({ profile: directory!, workspace })));
  expect(new Set(clients.map(client => client.ownerId)).size).toBe(1);
  expect((await CosClient.create({ profile: directory, workspace: other })).ownerId).not.toBe(clients[0]!.ownerId);
  expect((await CosClient.create({ profile: directory, workspace: other, owner: clients[0]!.ownerId })).ownerId).toBe(clients[0]!.ownerId);
});

it('does not retry an uncertain mutation or stop workers when a wait is cancelled', async () => {
  const { profile, runId, counts, fail } = await fixture();
  const client = await CosClient.create({ profile, workspace: profile });
  fail();
  await expect(client.message({ runId, workerId: 'worker-1', text: 'Follow-up' })).rejects.toThrow(/check status/);
  expect(counts().mutations).toBe(1);
  const abort = new AbortController();
  const pending = client.wait({ runId, workerIds: ['worker-1'], timeoutMs: 60000 }, abort.signal);
  abort.abort();
  await expect(pending).rejects.toThrow();
  expect(counts().mutations).toBe(1);
});

it('speaks real MCP over stdio with published schemas and calls the local API', async () => {
  const { profile, runId, bodies } = await fixture();
  const outfile = path.join(profile, 'cos.cjs');
  // Bundle dependencies for this disposable checkout (production uses external node_modules).
  await build({ entryPoints: ['src/orchestrator/cli.ts'], outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [outfile, '--profile', profile, '--workspace', profile, 'mcp'], stderr: 'pipe' });
  const client = new Client({ name: 'cos-test', version: '1' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['spawn_agents', 'list_agents', 'wait_agents', 'stop_agent', 'get_result']));
    expect(tools.find(tool => tool.name === 'spawn_agents')?.inputSchema.properties).toHaveProperty('workers');
    const result = await client.callTool({ name: 'agent_status', arguments: { runId, workerId: 'worker-1' } });
    expect(result.isError).not.toBe(true);
    const content = result.content?.[0];
    expect(content?.type).toBe('text');
    if (content?.type === 'text') expect(JSON.parse(content.text)).toMatchObject({ id: 'worker-1', state: 'invited' });
    else throw new Error('No text status');
    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    expect(projects.isError).not.toBe(true);
    const projection = projects.content?.[0];
    if (projection?.type === 'text') expect(JSON.parse(projection.text)).toMatchObject({ projects: [], workspace: { path: profile, approved: true } });
    else throw new Error('No project projection');
    const spawned = await client.callTool({ name: 'spawn_agents', arguments: { workers: [{ name: 'Audit', goal: 'Inspect fixture', scope: ['README.md'], acceptanceCriteria: ['Report findings'] }] } });
    expect(spawned.isError).not.toBe(true);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ workspacePath: await fs.realpath(profile), workers: [{ label: 'Audit', task: expect.stringContaining('Inspect fixture') }] });
    expect(bodies[0]).not.toHaveProperty('projectId');
  } finally { await client.close(); }
}, 20000);
