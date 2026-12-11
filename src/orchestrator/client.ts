import { constants } from 'node:fs';
import { lstat, open, mkdir, link, unlink, writeFile, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { CONTROL_API_PROTOCOL } from '../shared/control-api.js';
import { defaultProfile } from '../headless/profile.js';
import { assignment, projectsSchema, reportsSchema, statusSchema, settled, uuid } from './types.js';
import type { SpawnArgs, Status, StopArgs, WaitArgs, Worker } from './types.js';

const endpointSchema = z.object({ protocol: z.literal(CONTROL_API_PROTOCOL), port: z.number().int().min(1).max(65535) });
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const responseLimit = 4 * 1024 * 1024;

async function privateDir(dir: string): Promise<void> {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
    throw new Error('Expected an owned private COS directory: ' + dir);
}

async function privateFile(file: string): Promise<string> {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > 16384 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
      throw new Error('Invalid private COS file: ' + path.basename(file));
    return await fd.readFile('utf8');
  } finally { await fd.close(); }
}

export async function resolveOwner(profile: string, workspace: string, explicit?: string): Promise<string> {
  if (explicit) return uuid.parse(explicit);
  await privateDir(profile);
  const dir = path.join(profile, 'orchestrator-owners');
  await mkdir(dir, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error;
  });
  await privateDir(dir);
  const file = path.join(dir, createHash('sha256').update(workspace).digest('hex') + '.uuid');
  try { return uuid.parse((await privateFile(file)).trim()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  // Atomic publish: two CLI/MCP processes racing for the same workspace use the same winner.
  const temp = path.join(dir, '.owner-' + randomUUID());
  try {
    await writeFile(temp, randomUUID() + '\n', { mode: 0o600, flag: 'wx' });
    await link(temp, file).catch(error => { if (error.code !== 'EEXIST') throw error; });
  } finally { await unlink(temp).catch(() => undefined); }
  return uuid.parse((await privateFile(file)).trim());
}

export interface ClientOptions { profile?: string; workspace?: string; owner?: string }
export class CosClient {
  private constructor(readonly profile: string, readonly workspace: string, readonly ownerId: string) {}
  static async create(options: ClientOptions = {}): Promise<CosClient> {
    const profile = path.resolve(options.profile ?? defaultProfile());
    await privateDir(profile);
    const workspace = await realpath(options.workspace ?? process.cwd());
    if (!(await lstat(workspace)).isDirectory()) throw new Error('Workspace must be a directory.');
    return new CosClient(profile, workspace, await resolveOwner(profile, workspace, options.owner));
  }

  private route(suffix = '', runId?: string): string {
    return '/v1/workers/' + this.ownerId + suffix + (runId ? '?runId=' + uuid.parse(runId) : '');
  }

  private async call(route: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    let endpoint: z.infer<typeof endpointSchema>, token: string;
    try {
      await privateDir(this.profile);
      const dir = path.join(this.profile, 'control-api');
      // Endpoint/token are rotated by the daemon. Re-read per request; never retry a mutation.
      endpoint = endpointSchema.parse(JSON.parse(await privateFile(path.join(dir, 'endpoint.json'))));
      token = tokenSchema.parse((await privateFile(path.join(dir, 'token'))).trim());
    } catch {
      throw new Error('COS Control API unavailable or incompatible. Enable Local control API and Allow actions on the selected running profile.');
    }
    const data = body === undefined ? undefined : JSON.stringify(body);
    const deadline = AbortSignal.timeout(25000);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    return new Promise((resolve, reject) => {
      // Direct loopback, no proxy/redirects and no token in arguments, URL or output.
      const req = request({ hostname: '127.0.0.1', port: endpoint.port, path: route,
        method: data === undefined ? 'GET' : 'POST', signal: abort, agent: false,
        headers: { authorization: 'Bearer ' + token, ...(data === undefined ? {} : {
          'content-type': 'application/json', 'content-length': Buffer.byteLength(data)
        }) }
      }, res => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > responseLimit) { req.destroy(new Error('COS response too large')); return; }
          chunks.push(chunk);
        });
        res.on('error', () => reject(new Error('COS response interrupted; check status before retrying any mutation.')));
        res.on('end', () => {
          try {
            const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const status = res.statusCode ?? 500;
            if (status < 200 || status >= 300) {
              const error = z.object({ error: z.string().regex(/^[a-z0-9_]{1,80}$/) }).safeParse(result);
              reject(new Error('COS HTTP ' + status + (error.success ? ': ' + error.data.error : '') +
                (data !== undefined ? '. Inspect status before retrying; no mutation was automatically retried.' : '')));
            } else resolve(result);
          } catch { reject(new Error('Invalid COS response; check status before retrying any mutation.')); }
        });
      });
      req.on('error', () => reject(new Error('COS connection failed or timed out; check status before retrying any mutation.')));
      req.end(data);
    });
  }

  async health(signal?: AbortSignal) { return this.call('/v1/health', undefined, signal); }
  async projects(signal?: AbortSignal) { return projectsSchema.parse(await this.call(this.route('/projects'), undefined, signal)); }
  async status(runId?: string, signal?: AbortSignal): Promise<Status> {
    return statusSchema.parse(await this.call(this.route('', runId), undefined, signal));
  }
  async reports(runId?: string, signal?: AbortSignal) {
    return reportsSchema.parse(await this.call(this.route('/reports', runId), undefined, signal));
  }
  async spawn(args: SpawnArgs, signal?: AbortSignal) {
    const tasks = args.workers.map(worker => ({ label: worker.name, task: assignment(worker) }));
    const { projects } = await this.projects(signal);
    const within = (folder: string) => {
      const rel = path.relative(folder, this.workspace);
      return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
    };
    const project = args.projectId ? projects.find(p => p.id === args.projectId) :
      projects.filter(p => within(p.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (!project) throw new Error('No approved local COS project selected. Register the project in COS or choose an ID from list_projects.');
    // Always use the app's approved project binding, never accept arbitrary filesystem grants.
    return this.call(this.route('/spawn'), { runId: args.runId, projectId: project.id, context: args.context, workers: tasks }, signal);
  }
  async message(args: { runId?: string; workerId: string; text: string }, signal?: AbortSignal) {
    return this.call(this.route('/message'), { runId: args.runId, messages: [{ to: args.workerId, text: args.text }] }, signal);
  }
  async ack(args: { runId?: string; messageIds: string[] }, signal?: AbortSignal) {
    return this.call(this.route('/ack'), args, signal);
  }
  async stop(args: StopArgs, signal?: AbortSignal) { return this.call(this.route('/stop'), args, signal); }

  async result(args: { runId?: string; workerId: string }, signal?: AbortSignal) {
    const status = await this.status(args.runId, signal);
    const worker = status.workers.find(row => row.id === args.workerId);
    if (!worker) throw new Error('Worker not found in the selected family.');
    const { messages } = await this.reports(worker.runId ?? args.runId, signal);
    return { worker, reports: messages.filter(row => row.from === worker.id), acknowledged: false };
  }

  async wait(args: WaitArgs, signal?: AbortSignal) {
    const duration = args.timeoutMs ?? 30000;
    const deadline = Date.now() + duration;
    const waitSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(duration)]) : AbortSignal.timeout(duration);
    let status: Status | undefined;
    let selected: Worker[] = [];
    let identity: Map<string, string | null> | undefined;
    let runId = args.runId;
    try {
      do {
        status = await this.status(runId, waitSignal);
        selected = args.workerIds.map(id => {
          const worker = status!.workers.find(row => row.id === id);
          if (!worker || (identity && identity.get(id) !== worker.allocationId)) throw new Error('Worker disappeared or changed identity; refresh status.');
          return worker;
        });
        if (!identity) {
          identity = new Map(selected.map(row => [row.id, row.allocationId]));
          runId = selected[0]?.runId ?? runId;
        }
        const ready = args.mode === 'any' ? selected.some(settled) : selected.every(settled);
        if (ready) return { timedOut: false, workers: selected, runId: status.runId ?? runId ?? null };
        await delay(Math.min(1000, Math.max(0, deadline - Date.now())), undefined, { signal: waitSignal });
      } while (Date.now() < deadline);
    } catch (error) {
      if (signal?.aborted || !waitSignal.aborted) throw error;
    }
    return { timedOut: true, workers: selected, runId: status?.runId ?? runId ?? null };
  }
}
