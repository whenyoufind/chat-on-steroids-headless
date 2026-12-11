import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeWorkerFileAction, pinWorkerRoot } from '../src/main/orchestrator-files.js';
import {
  createWorkerAssignment, findWorkerGrant, initOrchestratorAccess,
  orchestratorIdentityFenceExists, readWorkerAssignment,
  setWorkerAssignmentPermissions, workerPermissionProjection,
  type WorkerGrant
} from '../src/main/orchestrator-access.js';
import { workerPermissionsSchema } from '../src/shared/orchestrator-permissions.js';

describe.skipIf(process.platform !== 'linux')('independent worker permission primitives (not connected to MCP)', () => {
  let base: string;
  let profile: string;
  let project: string;
  let grant: WorkerGrant;
  const identity = () => ({ policyId: randomUUID(), allocationId: randomUUID(), workerId: 'worker-1',
    ownerId: grant.ownerId, setupProfileId: grant.setupProfileId });
  const writeGrant = (grants: WorkerGrant[] = [grant]) =>
    fs.writeFileSync(path.join(profile, 'orchestrator-grants.json'),
      JSON.stringify({ version: 1, requireAttributedCalls: true, grants }), { mode: 0o600 });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'cos-worker-policy-'));
    profile = path.join(base, 'profile');
    project = path.join(base, 'project');
    fs.mkdirSync(profile, { mode: 0o700 });
    fs.mkdirSync(project, { mode: 0o700 });
    initOrchestratorAccess(profile);
    grant = { grantId: randomUUID(), ownerId: randomUUID(), setupProfileId: 'default',
      projectId: randomUUID(), projectPath: project, permissions: ['read', 'create', 'edit', 'move', 'delete'],
      allowWorktrees: false };
    fs.writeFileSync(path.join(project, 'source.txt'), 'original');
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it('requires an explicit private user grant and rejects duplicate permissions', () => {
    expect(findWorkerGrant(grant.ownerId, grant.setupProfileId, grant.projectId, project)).toBeNull();
    expect(() => createWorkerAssignment(grant, identity(), ['read'], project, null)).toThrow('worker_grant_required');
    expect(orchestratorIdentityFenceExists()).toBe(false);
    writeGrant();
    fs.chmodSync(path.join(profile, 'orchestrator-grants.json'), 0o644);
    expect(findWorkerGrant(grant.ownerId, grant.setupProfileId, grant.projectId, project)).toBeNull();
    expect(workerPermissionsSchema.safeParse(['read', 'read']).success).toBe(false);
    expect(workerPermissionsSchema.safeParse(['shell']).success).toBe(false);
  });

  it('defaults to no file authority when assigned no permissions and restores exact records', () => {
    writeGrant();
    const id = identity();
    const record = createWorkerAssignment(grant, id, [], project, null);
    expect(workerPermissionProjection(record)).toMatchObject({ assigned: [], effective: [], grantActive: true });
    initOrchestratorAccess(profile);
    expect(readWorkerAssignment(id)).toEqual(record);
    expect(orchestratorIdentityFenceExists()).toBe(true);
    expect(readWorkerAssignment({ ...id, ownerId: randomUUID() })).toBeNull();
    expect(readWorkerAssignment({ ...id, setupProfileId: 'other' })).toBeNull();
    expect(readWorkerAssignment({ ...id, allocationId: randomUUID() })).toBeNull();
    expect(readWorkerAssignment({ ...id, policyId: randomUUID() })).toBeNull();
  });

  it('limits each assignment to the live grant and revokes one assignment without changing another', () => {
    grant.permissions = ['read', 'edit'];
    writeGrant();
    const first = identity(), second = identity();
    createWorkerAssignment(grant, first, ['read', 'edit'], project, null);
    createWorkerAssignment(grant, second, ['read'], project, null);
    expect(() => setWorkerAssignmentPermissions(first, ['delete'])).toThrow('worker_permission_exceeds_grant');
    setWorkerAssignmentPermissions(first, []);
    expect(workerPermissionProjection(readWorkerAssignment(first)!)).toMatchObject({ effective: [] });
    expect(workerPermissionProjection(readWorkerAssignment(second)!)).toMatchObject({ effective: ['read'] });
    initOrchestratorAccess(profile);
    expect(readWorkerAssignment(first)?.permissions).toEqual([]);
    fs.unlinkSync(path.join(profile, 'orchestrator-grants.json'));
    expect(workerPermissionProjection(readWorkerAssignment(second)!)).toMatchObject({ effective: [], grantActive: false });
    expect(() => setWorkerAssignmentPermissions(second, ['read'])).toThrow();
    expect(orchestratorIdentityFenceExists()).toBe(true);
  });

  it('recomputes the ceiling and rejects a replaced grant or replaced directory', () => {
    writeGrant();
    const record = createWorkerAssignment(grant, identity(), ['read', 'edit'], project, null);
    writeGrant([{ ...grant, permissions: ['read'] }]);
    expect(workerPermissionProjection(record).effective).toEqual(['read']);
    writeGrant([{ ...grant, grantId: randomUUID() }]);
    expect(workerPermissionProjection(record).effective).toEqual([]);
    writeGrant();
    fs.renameSync(project, project + '-old');
    fs.mkdirSync(project);
    expect(workerPermissionProjection(record)).toMatchObject({ effective: [], grantActive: false });
  });

  it('rejects grants overlapping the authority profile and refuses unapproved worktrees', () => {
    writeGrant([{ ...grant, projectPath: base }]);
    expect(findWorkerGrant(grant.ownerId, grant.setupProfileId, grant.projectId, base)).toBeNull();
    writeGrant();
    expect(() => createWorkerAssignment(grant, identity(), ['read'], project, 'not-authorized')).toThrow('worker_permission_exceeds_grant');
  });

  it('enforces read, create, edit, move and delete separately on real files', () => {
    const root = pinWorkerRoot(project);
    const invoke = (permissions: WorkerGrant['permissions'], args: unknown) =>
      executeWorkerFileAction(root, permissions, args);
    expect(() => invoke([], { action: 'read', path: 'source.txt' })).toThrow('WORKER_PERMISSION_DENIED');
    const read = invoke(['read'], { action: 'read', path: 'source.txt' }) as { content: string; sha256: string };
    expect(read.content).toBe('original');
    const edit = { action: 'edit', path: 'source.txt', content: 'changed', expectedSha256: read.sha256 };
    expect(() => invoke(['read'], edit)).toThrow('WORKER_PERMISSION_DENIED');
    invoke(['edit'], edit);
    expect(fs.readFileSync(path.join(project, 'source.txt'), 'utf8')).toBe('changed');
    expect(() => invoke(['edit'], edit)).toThrow('WORKER_FILE_CHANGED');
    expect(() => invoke(['edit'], { action: 'create', path: 'new.txt', content: 'new' })).toThrow('WORKER_PERMISSION_DENIED');
    invoke(['create'], { action: 'create', path: 'new.txt', content: 'new' });
    expect(() => invoke(['create'], { action: 'create', path: 'source.txt', content: 'overwrite' })).toThrow();
    expect(() => invoke(['create'], { action: 'move', path: 'new.txt', destination: 'moved.txt' })).toThrow('WORKER_PERMISSION_DENIED');
    invoke(['move'], { action: 'move', path: 'new.txt', destination: 'moved.txt' });
    expect(fs.existsSync(path.join(project, 'new.txt'))).toBe(false);
    expect(() => invoke(['move'], { action: 'delete', path: 'moved.txt' })).toThrow('WORKER_PERMISSION_DENIED');
    invoke(['delete'], { action: 'delete', path: 'moved.txt' });
    expect(fs.existsSync(path.join(project, 'moved.txt'))).toBe(false);
  });

  it('refuses paths outside the pinned directory, symlinks, hardlinks and Git metadata', () => {
    const root = pinWorkerRoot(project);
    const outside = path.join(base, 'outside.txt');
    fs.writeFileSync(outside, 'private');
    fs.symlinkSync(outside, path.join(project, 'link'));
    fs.symlinkSync(base, path.join(project, 'directory-link'));
    fs.linkSync(outside, path.join(project, 'hardlink'));
    fs.mkdirSync(path.join(project, '.git'));
    fs.writeFileSync(path.join(project, '.git', 'config'), 'private config');
    for (const relative of ['../outside.txt', outside, 'link', 'hardlink', 'directory-link/outside.txt', '.git/config']) {
      expect(() => executeWorkerFileAction(root, ['read'], { action: 'read', path: relative })).toThrow();
    }
    expect(() => executeWorkerFileAction(root, ['delete'], { action: 'delete', path: 'hardlink' })).toThrow();
    expect(() => executeWorkerFileAction(root, ['move'], { action: 'move', path: 'source.txt', destination: '../outside.txt' })).toThrow();
    expect(fs.readFileSync(outside, 'utf8')).toBe('private');
    expect(fs.readFileSync(path.join(project, 'source.txt'), 'utf8')).toBe('original');
  });

  it('refuses a stale pinned root and does not expose unrestricted execution', () => {
    const root = pinWorkerRoot(project);
    expect(() => executeWorkerFileAction(root, grant.permissions, { action: 'exec', command: 'true' })).toThrow('WORKER_FILE_INVALID_ARGUMENTS');
    fs.renameSync(project, project + '-old');
    fs.mkdirSync(project);
    expect(() => executeWorkerFileAction(root, grant.permissions, { action: 'list', path: '.' })).toThrow('WORKER_ROOT_CHANGED');
  });
});
