import { z } from 'zod';

/** Deliberately excludes shell, desktop, network and arbitrary plugin execution. */
export const workerPermissions = ['read', 'create', 'edit', 'move', 'delete'] as const;
export const workerPermissionSchema = z.enum(workerPermissions);
export const workerPermissionsSchema = z.array(workerPermissionSchema).max(workerPermissions.length)
  .refine(values => new Set(values).size === values.length, 'Duplicate permission');
export type WorkerPermission = z.infer<typeof workerPermissionSchema>;

export function withinWorkerGrant(requested: readonly WorkerPermission[], ceiling: readonly WorkerPermission[]): boolean {
  return requested.every(permission => ceiling.includes(permission));
}

export function effectiveWorkerPermissions(requested: readonly WorkerPermission[], ceiling: readonly WorkerPermission[]): WorkerPermission[] {
  return workerPermissions.filter(permission => requested.includes(permission) && ceiling.includes(permission));
}

const relativePath = z.string().min(1).max(2048);
const content = z.string().max(256 * 1024);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const workerFileActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), path: relativePath }).strict(),
  z.object({ action: z.literal('read'), path: relativePath }).strict(),
  z.object({ action: z.literal('create'), path: relativePath, content }).strict(),
  z.object({ action: z.literal('mkdir'), path: relativePath }).strict(),
  z.object({ action: z.literal('edit'), path: relativePath, content, expectedSha256: hash }).strict(),
  z.object({ action: z.literal('move'), path: relativePath, destination: relativePath }).strict(),
  z.object({ action: z.literal('delete'), path: relativePath }).strict()
]);
export type WorkerFileAction = z.infer<typeof workerFileActionSchema>;

export function permissionForWorkerAction(action: WorkerFileAction['action']): WorkerPermission {
  return action === 'list' ? 'read' : action === 'mkdir' ? 'create' : action;
}
