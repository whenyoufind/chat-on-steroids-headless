import { z } from 'zod';

export const uuid = z.string().uuid().refine(value => value === value.toLowerCase(), 'Use a lowercase UUID');
export const workerId = z.string().regex(/^worker-[1-9][0-9]{0,5}$/);
const shortText = z.string().trim().min(1).max(4000);
const run = { runId: uuid.optional().describe('Run ID returned by spawn or status; omit to use the only family belonging to this owner.') };
export const runSchema = z.object(run).strict();
export const targetSchema = z.object({ ...run, workerId }).strict();
export const spawnSchema = z.object({
  ...run,
  projectId: uuid.optional().describe('Optional registered local COS project ID from list_projects. Omit to use the configured current workspace if approved, even without registration.'),
  context: z.string().max(4000).optional(),
  workers: z.array(z.object({
    name: z.string().trim().min(1).max(60),
    goal: shortText,
    scope: z.array(z.string().trim().min(1).max(500)).min(1).max(16).describe('Advisory path/task boundaries, not an OS sandbox.'),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).min(1).max(16)
  }).strict()).min(1).max(8)
}).strict();
export const messageSchema = z.object({ ...run, workerId, text: shortText }).strict();
export const waitSchema = z.object({
  ...run, workerIds: z.array(workerId).min(1).max(8).refine(ids => new Set(ids).size === ids.length),
  mode: z.enum(['any', 'all']).optional(), timeoutMs: z.number().int().min(1000).max(60000).optional()
}).strict();
export const ackSchema = z.object({ ...run, messageIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)).min(1).max(128) }).strict();
export const stopSchema = z.object({
  runId: uuid, workerId, allocationId: uuid,
  turnId: z.string().min(1).max(256).optional().describe('Exact recorded turn ID from status. Omit only to cancel a never-bound invitation.')
}).strict();
export const statusSchema = z.object({
  runId: uuid.nullable(), freeWorkerSlots: z.number().int().nonnegative(), retainedHistory: z.boolean(),
  workers: z.array(z.object({
    id: workerId, runId: uuid.nullable(), allocationId: uuid.nullable(),
    label: z.string(), state: z.enum(['invited', 'active', 'detached', 'waking', 'sleeping', 'finished', 'failed']),
    conversationId: z.string().nullable(), sessionId: z.string().nullable(), turnId: z.string().nullable(),
    pending: z.number(), awaitingAck: z.number(), revivable: z.boolean().optional(),
    managedWorktree: z.boolean(),
    worktree: z.object({ path: z.string(), workspace: z.string(), branch: z.string(), baseOid: z.string() }).nullable(),
    model: z.string().nullable(), reasoningEffort: z.string().nullable(), contextTokens: z.number().nullable().optional()
  }))
});
export const projectsSchema = z.object({ projects: z.array(z.object({ id: uuid, name: z.string(), path: z.string() })),
  workspace: z.object({ path: z.string(), approved: z.boolean(), virtual: z.string().nullable() }).optional() });
export const reportsSchema = z.object({ messages: z.array(z.object({
  id: z.string(), runId: uuid.nullable(), from: z.string(), time: z.number(), text: z.string()
})) });
export type Status = z.infer<typeof statusSchema>;
export type Worker = Status['workers'][number];
export type SpawnArgs = z.infer<typeof spawnSchema>;
export type WaitArgs = z.infer<typeof waitSchema>;
export type StopArgs = z.infer<typeof stopSchema>;

export function assignment(worker: SpawnArgs['workers'][number]): string {
  const task = [
    'Goal: ' + worker.goal,
    'Assigned scope (do not edit outside it):\n' + worker.scope.map(p => '- ' + p).join('\n'),
    'Acceptance criteria:\n' + worker.acceptanceCriteria.map(c => '- ' + c).join('\n'),
    'Report: summarize changes, exact relative paths, validation commands/results, blockers and any commits. Do not merge or push; leave changes for the orchestrator to review. Use the existing COS worker finish/report mechanism.'
  ].join('\n\n');
  if (task.length > 4000) throw new Error('Combined goal, scope and acceptance criteria exceed the COS 4000-character task limit.');
  return task;
}

export const settled = (worker: Worker) => ['sleeping', 'finished', 'failed'].includes(worker.state);
