import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { CosClient } from './client.js';
import { serveMcp } from './mcp.js';
import { ackSchema, messageSchema, runSchema, spawnSchema, stopSchema, targetSchema, waitSchema } from './types.js';

const help = `COS Orchestrator (local, Node 22+)
Usage: cos [--profile DIR] [--workspace DIR] [--owner UUID] COMMAND
  mcp                                  Serve MCP on stdin/stdout
  health                               Check the local Control API
  owner                                Show the stable workspace owner UUID
  projects                             Check current workspace and list optional registered projects
  agents spawn [--input FILE]          Read a structured assignment from FILE or stdin
  agents list [--run UUID]              List workers
  agents status WORKER [--run UUID]     Inspect a worker
  agents message WORKER TEXT [--run UUID]
  agents wait WORKER... [--run UUID] [--mode any|all] [--timeout-ms N]
  agents result WORKER [--run UUID]
  agents reports [--run UUID]
  agents ack RECEIPT... [--run UUID]
  agents stop WORKER [--run UUID]      Stop observed turn or cancel never-bound invitation
All non-MCP results are JSON. No mutations are automatically retried.
Default profile: XDG_CONFIG_HOME/chat-on-steroids-node (or ~/.config/...)
Default workspace: current directory. Same profile + workspace shares an owner.
`;

async function inputJson(file?: string): Promise<unknown> {
  if (file) return JSON.parse(await readFile(file, 'utf8'));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 512 * 1024) throw new Error('Assignment input too large.');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    profile: { type: 'string' }, workspace: { type: 'string' }, owner: { type: 'string' },
    run: { type: 'string' }, input: { type: 'string' }, mode: { type: 'string' },
    'timeout-ms': { type: 'string' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help || !positionals.length || positionals[0] === 'help') { process.stdout.write(help); return; }
  const client = await CosClient.create({ profile: values.profile, workspace: values.workspace, owner: values.owner });
  const [command, sub, ...rest] = positionals;
  const run = runSchema.parse({ runId: values.run });
  const out = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
  if (command === 'mcp' && !sub) { await serveMcp(client); return; }
  if (command === 'owner' && !sub) { out({ ownerId: client.ownerId, workspace: client.workspace }); return; }
  if (command === 'health' && !sub) { out(await client.health()); return; }
  if (command === 'projects' && !sub) { out(await client.projects()); return; }
  if (command !== 'agents') throw new Error('Unknown command. See cos --help.');
  switch (sub) {
    case 'spawn': {
      if (rest.length) throw new Error('Supply the assignment via --input FILE or stdin.');
      const raw = await inputJson(values.input);
      const args = spawnSchema.parse(raw);
      if (run.runId && args.runId && run.runId !== args.runId) throw new Error('Conflicting run IDs.');
      out(await client.spawn({ ...args, runId: run.runId ?? args.runId })); break;
    }
    case 'list':
      if (rest.length) throw new Error('Unexpected argument.');
      out(await client.status(run.runId)); break;
    case 'status': {
      if (rest.length !== 1) throw new Error('Supply one worker ID.');
      const target = targetSchema.parse({ ...run, workerId: rest[0] });
      const worker = (await client.status(target.runId)).workers.find(row => row.id === target.workerId);
      if (!worker) throw new Error('Worker not found.');
      out(worker); break;
    }
    case 'message':
      if (rest.length !== 2) throw new Error('Supply one worker ID and quoted message text.');
      out(await client.message(messageSchema.parse({ ...run, workerId: rest[0], text: rest[1] }))); break;
    case 'wait':
      out(await client.wait(waitSchema.parse({ ...run, workerIds: rest, mode: values.mode, timeoutMs: values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms']) }))); break;
    case 'result':
      if (rest.length !== 1) throw new Error('Supply one worker ID.');
      out(await client.result(targetSchema.parse({ ...run, workerId: rest[0] }))); break;
    case 'reports':
      if (rest.length) throw new Error('Unexpected argument.');
      out(await client.reports(run.runId)); break;
    case 'ack':
      out(await client.ack(ackSchema.parse({ ...run, messageIds: rest }))); break;
    case 'stop': {
      if (rest.length !== 1) throw new Error('Supply one worker ID.');
      const target = targetSchema.parse({ ...run, workerId: rest[0] });
      const worker = (await client.status(target.runId)).workers.find(row => row.id === target.workerId);
      if (!worker || !worker.runId || !worker.allocationId) throw new Error('No exact worker identity found.');
      out(await client.stop(stopSchema.parse({ runId: worker.runId, workerId: worker.id,
        allocationId: worker.allocationId, turnId: worker.turnId ?? undefined }))); break;
    }
    default: throw new Error('Unknown agents command. See cos --help.');
  }
}

if (require.main === module) {
  void main().catch(error => {
    process.stderr.write((error instanceof Error ? error.message : 'COS operation failed') + '\n');
    process.exitCode = 1;
  });
}
