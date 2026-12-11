/**
 * User authorization and per-allocation worker assignments are separate from Config.
 * The grant file is never written by an MCP handler or by the orchestrator CLI.
 * Only the trusted local OS user may edit it. Assignments are capped by the current
 * grant, not by whatever the grant allowed at the time of spawn.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { effectiveWorkerPermissions, withinWorkerGrant, workerPermissionsSchema, type WorkerPermission } from '../shared/orchestrator-permissions.js';
import { pinWorkerRoot, type PinnedWorkerRoot } from './orchestrator-files.js';

const uuid = z.string().uuid().refine(value => value === value.toLowerCase());
const workerId = z.string().regex(/^worker-[1-9][0-9]{0,5}$/);
const profileId = z.string().min(1).max(256);
const grantSchema = z.object({
  grantId: uuid, ownerId: uuid, setupProfileId: profileId,
  projectId: uuid.nullable(), projectPath: z.string().min(1).max(4096).nullable(),
  permissions: workerPermissionsSchema, allowWorktrees: z.boolean()
}).strict().refine(grant => grant.projectId !== null
  ? grant.projectPath !== null
  : grant.projectPath === null && grant.permissions.length === 0 && !grant.allowWorktrees);
const grantsSchema = z.object({
  version: z.literal(1),
  // The endpoint cannot distinguish an unattributed worker from an unattributed ordinary
  // chat. A person must explicitly opt into the fail-closed routing prerequisite.
  requireAttributedCalls: z.literal(true),
  grants: z.array(grantSchema).max(512)
}).strict().refine(({ grants }) =>
  new Set(grants.map(grant => grant.grantId)).size === grants.length &&
  new Set(grants.map(grant => JSON.stringify([grant.ownerId, grant.setupProfileId, grant.projectId]))).size === grants.length);

const pinSchema = z.object({ path: z.string().min(1).max(4096), device: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/) }).strict();
const assignmentSchema = z.object({
  version: z.literal(1), policyId: uuid, allocationId: uuid, workerId,
  ownerId: uuid, setupProfileId: profileId, grantId: uuid,
  projectId: uuid.nullable(), source: pinSchema.nullable(), root: pinSchema.nullable(),
  worktreeToken: z.string().min(1).max(256).nullable(), permissions: workerPermissionsSchema
}).strict().refine(assignment => assignment.projectId !== null
  ? assignment.source !== null && assignment.root !== null
  : assignment.source === null && assignment.root === null && assignment.worktreeToken === null && assignment.permissions.length === 0);

export type WorkerGrant = z.infer<typeof grantSchema>;
export type WorkerAssignment = z.infer<typeof assignmentSchema>;
export type WorkerAssignmentIdentity = Pick<WorkerAssignment, 'policyId' | 'allocationId' | 'workerId' | 'ownerId' | 'setupProfileId'>;

export class OrchestratorAccessError extends Error {
  constructor(readonly code: string) { super(code); }
}

let profile: string | null = null;
export function initOrchestratorAccess(profileDirectory: string): void {
  profile = path.resolve(profileDirectory);
}

function authorityDirectory(): string {
  if (!profile) throw new OrchestratorAccessError('worker_authority_unavailable');
  return path.join(profile, 'orchestrator-authority');
}

/** Once any local worker is admitted, removing a grant must not re-enable anonymous routing. */
export function orchestratorIdentityFenceExists(): boolean {
  if (!profile) return false;
  try { fs.lstatSync(authorityDirectory()); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

function assertPrivateDirectory(directory: string): void {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
    throw new OrchestratorAccessError('worker_authority_unavailable');
}

function readPrivateJson(file: string, limit: number): unknown {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit ||
        (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
      throw new OrchestratorAccessError('worker_authority_unavailable');
    const buffer = Buffer.alloc(limit + 1);
    let bytes = 0;
    while (bytes < buffer.length) {
      const read = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null);
      if (!read) break;
      bytes += read;
    }
    if (bytes > limit) throw new OrchestratorAccessError('worker_authority_unavailable');
    return JSON.parse(buffer.subarray(0, bytes).toString('utf8'));
  } finally { fs.closeSync(fd); }
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function safeRoot(root: string): PinnedWorkerRoot {
  if (!profile) throw new OrchestratorAccessError('worker_authority_unavailable');
  const privateRoot = fs.realpathSync(profile);
  const pin = pinWorkerRoot(root);
  // A grant must never expose the app's own authority, credentials or runtime files.
  if (inside(pin.path, privateRoot) || inside(privateRoot, pin.path)) throw new OrchestratorAccessError('worker_project_overlaps_profile');
  return pin;
}

function samePin(a: PinnedWorkerRoot, b: PinnedWorkerRoot): boolean {
  return a.path === b.path && a.device === b.device && a.inode === b.inode;
}

/** Reads the current human-authored ceiling. Missing, malformed and ambiguous means no grant. */
export function findWorkerGrant(ownerId: string, setupProfileId: string, projectId: string | null, projectPath: string | null): WorkerGrant | null {
  if (!profile) return null;
  try {
    assertPrivateDirectory(profile);
    const parsed = grantsSchema.parse(readPrivateJson(path.join(profile, 'orchestrator-grants.json'), 256 * 1024));
    const grant = parsed.grants.find(row => row.ownerId === ownerId && row.setupProfileId === setupProfileId &&
      row.projectId === projectId && row.projectPath === projectPath);
    if (!grant) return null;
    if (grant.projectPath !== null) safeRoot(grant.projectPath);
    return grant;
  } catch { return null; }
}

export function assertWorkerGrant(grant: WorkerGrant, requested: readonly WorkerPermission[], worktree = false): WorkerGrant {
  const live = findWorkerGrant(grant.ownerId, grant.setupProfileId, grant.projectId, grant.projectPath);
  if (!live || live.grantId !== grant.grantId) throw new OrchestratorAccessError('worker_grant_required');
  if (!withinWorkerGrant(requested, live.permissions) || (worktree && !live.allowWorktrees))
    throw new OrchestratorAccessError('worker_permission_exceeds_grant');
  return live;
}

function assignmentFile(policyId: string): string {
  return path.join(authorityDirectory(), uuid.parse(policyId) + '.json');
}

/** Atomic durable publication; only used after a separate human grant has been checked. */
function writeAssignment(assignment: WorkerAssignment, initial: boolean): void {
  const directory = authorityDirectory();
  assertPrivateDirectory(profile!);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  assertPrivateDirectory(directory);
  const target = assignmentFile(assignment.policyId);
  const temp = path.join(directory, '.write-' + randomUUID());
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(assignmentSchema.parse(assignment)) + '\n');
    fs.fsyncSync(fd);
    if (initial) fs.linkSync(temp, target);
    else fs.renameSync(temp, target);
    // Both the assignment and creation of its parent identity fence survive a restart.
    for (const dir of [directory, profile!]) {
      const dirFd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    }
  } finally {
    fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export function createWorkerAssignment(grant: WorkerGrant, identity: Pick<WorkerAssignmentIdentity, 'policyId' | 'allocationId' | 'workerId'>,
  permissions: WorkerPermission[], workspace: string | null, worktreeToken: string | null): WorkerAssignment {
  assertWorkerGrant(grant, permissions, worktreeToken !== null);
  if (worktreeToken === null && workspace !== grant.projectPath) throw new OrchestratorAccessError('worker_workspace_changed');
  const assignment: WorkerAssignment = {
    version: 1, ...identity, ownerId: grant.ownerId, setupProfileId: grant.setupProfileId, grantId: grant.grantId,
    projectId: grant.projectId, source: grant.projectPath === null ? null : safeRoot(grant.projectPath),
    root: workspace === null ? null : safeRoot(workspace), worktreeToken, permissions
  };
  writeAssignment(assignment, true);
  return assignment;
}

/** The immutable broker policy ID prevents a rolled-back/reused slot inheriting an orphan file. */
export function readWorkerAssignment(identity: WorkerAssignmentIdentity): WorkerAssignment | null {
  try {
    assertPrivateDirectory(profile!);
    assertPrivateDirectory(authorityDirectory());
    const record = assignmentSchema.parse(readPrivateJson(assignmentFile(identity.policyId), 32 * 1024));
    if (record.policyId !== identity.policyId || record.allocationId !== identity.allocationId ||
        record.workerId !== identity.workerId || record.ownerId !== identity.ownerId || record.setupProfileId !== identity.setupProfileId) return null;
    return record;
  } catch { return null; }
}

export function liveWorkerGrant(assignment: WorkerAssignment): WorkerGrant | null {
  const grant = findWorkerGrant(assignment.ownerId, assignment.setupProfileId, assignment.projectId, assignment.source?.path ?? null);
  if (!grant || grant.grantId !== assignment.grantId || (assignment.worktreeToken !== null && !grant.allowWorktrees)) return null;
  try {
    if (assignment.source && !samePin(assignment.source, safeRoot(assignment.source.path))) return null;
    if (assignment.root && !samePin(assignment.root, safeRoot(assignment.root.path))) return null;
    return grant;
  } catch { return null; }
}

export function workerPermissionProjection(assignment: WorkerAssignment) {
  const grant = liveWorkerGrant(assignment);
  return {
    projectId: assignment.projectId, assigned: assignment.permissions,
    effective: grant ? effectiveWorkerPermissions(assignment.permissions, grant.permissions) : [],
    grantActive: grant !== null
  };
}

export function setWorkerAssignmentPermissions(identity: WorkerAssignmentIdentity, requested: WorkerPermission[]): WorkerAssignment {
  const record = readWorkerAssignment(identity);
  if (!record) throw new OrchestratorAccessError('worker_policy_unavailable');
  const grant = liveWorkerGrant(record);
  if (requested.length && (!grant || !withinWorkerGrant(requested, grant.permissions)))
    throw new OrchestratorAccessError('worker_permission_exceeds_grant');
  const updated = { ...record, permissions: requested };
  writeAssignment(updated, false);
  return updated;
}
