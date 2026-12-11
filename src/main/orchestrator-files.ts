/**
 * Restricted Linux file executor. No shell, patch interpreter, glob expansion, remote
 * filesystem, symlink following or arbitrary callback is available to the model.
 * The server must supply a pinned, user-authorized directory and a live permission decision.
 * These operations are synchronous and bounded, so another request in this daemon cannot
 * interleave a revoke or a path mutation with a single operation. Processes outside this
 * daemon running as the same OS user are trusted; this is not an OS sandbox for those processes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { permissionForWorkerAction, workerFileActionSchema, type WorkerPermission } from '../shared/orchestrator-permissions.js';

const LIMIT = 256 * 1024;
const MAX_ENTRIES = 2000;
const DIRECTORY_FLAGS = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const FILE_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

export interface PinnedWorkerRoot {
  path: string;
  device: string;
  inode: string;
}

export class WorkerFileError extends Error {
  constructor(readonly code: string) { super(code); }
}

function refuse(code: string): never { throw new WorkerFileError(code); }
const fdPath = (fd: number) => '/proc/self/fd/' + fd;

function linuxOnly(): void {
  if (process.platform !== 'linux' || !fs.existsSync('/proc/self/fdinfo')) refuse('WORKER_FILES_UNSUPPORTED_PLATFORM');
}

function mountId(fd: number): string {
  const found = /^mnt_id:\s*(\d+)$/m.exec(fs.readFileSync('/proc/self/fdinfo/' + fd, 'utf8'));
  if (!found) refuse('WORKER_FILES_MOUNT_UNAVAILABLE');
  return found[1]!;
}

export function pinWorkerRoot(root: string): PinnedWorkerRoot {
  linuxOnly();
  if (!path.isAbsolute(root) || fs.realpathSync(root) !== root || root === '/') refuse('WORKER_ROOT_INVALID');
  const fd = fs.openSync(root, DIRECTORY_FLAGS);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isDirectory() || fs.realpathSync(fdPath(fd)) !== root) refuse('WORKER_ROOT_INVALID');
    return { path: root, device: stat.dev.toString(), inode: stat.ino.toString() };
  } finally { fs.closeSync(fd); }
}

function segments(input: string, rootAllowed = false): string[] {
  if (rootAllowed && input === '.') return [];
  const parts = input.split('/');
  if (parts.length > 64 || parts.some(part => !part || part === '.' || part === '..' || part === '.git' ||
      part === '.chat-on-steroids-worktrees' || /[\\\x00-\x1f\x7f]/.test(part) || Buffer.byteLength(part) > 255)) {
    refuse('WORKER_PATH_INVALID');
  }
  return parts;
}

function boundedBytes(text: string): Buffer {
  const data = Buffer.from(text, 'utf8');
  if (data.length > LIMIT || data.includes(0)) refuse('WORKER_FILE_TOO_LARGE_OR_BINARY');
  return data;
}

function sha(data: Buffer): string { return createHash('sha256').update(data).digest('hex'); }

/** File authority is supplied by the caller, never read from model arguments. */
export function executeWorkerFileAction(root: PinnedWorkerRoot, permissions: readonly WorkerPermission[], input: unknown): unknown {
  const parsed = workerFileActionSchema.safeParse(input);
  if (!parsed.success) refuse('WORKER_FILE_INVALID_ARGUMENTS');
  const action = parsed.data;
  if (!permissions.includes(permissionForWorkerAction(action.action))) refuse('WORKER_PERMISSION_DENIED');
  linuxOnly();
  const opened: number[] = [];
  const open = (file: string, flags: number) => {
    const fd = fs.openSync(file, flags);
    opened.push(fd);
    return fd;
  };
  try {
    const rootFd = open(root.path, DIRECTORY_FLAGS);
    const current = fs.fstatSync(rootFd, { bigint: true });
    if (current.dev.toString() !== root.device || current.ino.toString() !== root.inode ||
        fs.realpathSync(fdPath(rootFd)) !== root.path) refuse('WORKER_ROOT_CHANGED');
    const mount = mountId(rootFd);
    const sameMount = (fd: number) => {
      if (mountId(fd) !== mount) refuse('WORKER_PATH_MOUNT_BOUNDARY');
    };
    const directory = (parts: string[]) => {
      let fd = rootFd;
      for (const part of parts) {
        fd = open(fdPath(fd) + '/' + part, DIRECTORY_FLAGS);
        sameMount(fd);
      }
      return fd;
    };
    const target = (relative: string) => {
      const parts = segments(relative);
      const name = parts.pop()!;
      return fdPath(directory(parts)) + '/' + name;
    };
    const regular = (file: string) => {
      // lstat avoids opening named pipes, devices and other special files in the normal
      // case; O_NOFOLLOW/O_NONBLOCK and fstat repeat the check on the opened object.
      const before = fs.lstatSync(file);
      if (!before.isFile() || before.nlink !== 1) refuse('WORKER_FILE_NOT_REGULAR');
      const fd = open(file, FILE_FLAGS);
      sameMount(fd);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== before.ino || stat.dev !== before.dev)
        refuse('WORKER_FILE_CHANGED');
      return { fd, stat };
    };
    const read = (file: string) => {
      const { fd, stat } = regular(file);
      if (stat.size > LIMIT) refuse('WORKER_FILE_TOO_LARGE_OR_BINARY');
      // Never use readFile on a file whose size may change concurrently.
      const buffer = Buffer.alloc(LIMIT + 1);
      let count = 0;
      while (count < buffer.length) {
        const n = fs.readSync(fd, buffer, count, buffer.length - count, null);
        if (!n) break;
        count += n;
      }
      if (count > LIMIT) refuse('WORKER_FILE_TOO_LARGE_OR_BINARY');
      const data = buffer.subarray(0, count);
      if (data.includes(0)) refuse('WORKER_FILE_TOO_LARGE_OR_BINARY');
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
      catch { return refuse('WORKER_FILE_TOO_LARGE_OR_BINARY'); }
      return { data, text, stat };
    };
    if (action.action === 'list') {
      const dir = directory(segments(action.path, true));
      const handle = fs.opendirSync(fdPath(dir));
      try {
        const entries: Array<{ name: string; kind: 'file' | 'directory' }> = [];
        let scanned = 0;
        for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
          if (++scanned > MAX_ENTRIES) refuse('WORKER_DIRECTORY_TOO_LARGE');
          if (entry.name === '.git' || entry.name === '.chat-on-steroids-worktrees') continue;
          if (entry.isFile() || entry.isDirectory()) entries.push({ name: entry.name, kind: entry.isFile() ? 'file' : 'directory' });
        }
        return { entries: entries.sort((a, b) => a.name.localeCompare(b.name)) };
      } finally { handle.closeSync(); }
    }
    const file = target(action.path);
    if (action.action === 'read') {
      const { data, text } = read(file);
      return { content: text, sha256: sha(data) };
    }
    if (action.action === 'mkdir') {
      fs.mkdirSync(file, { mode: 0o700 });
    } else if (action.action === 'create') {
      const data = boundedBytes(action.content);
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, data); }
      finally { fs.closeSync(fd); }
    } else if (action.action === 'edit') {
      const data = boundedBytes(action.content);
      const old = read(file);
      if (sha(old.data) !== action.expectedSha256) refuse('WORKER_FILE_CHANGED');
      // Atomic replacement, not truncation of an inode that might be linked elsewhere.
      const temp = path.dirname(file) + '/.cos-worker-' + randomUUID();
      const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try {
        fs.writeFileSync(fd, data);
        fs.fchmodSync(fd, old.stat.mode & 0o777);
        fs.renameSync(temp, file);
      } finally {
        fs.closeSync(fd);
        try { fs.unlinkSync(temp); } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    } else if (action.action === 'delete') {
      regular(file);
      fs.unlinkSync(file);
    } else {
      regular(file);
      const destination = target(action.destination);
      // link is no-clobber, even if a destination appeared between validation and execution.
      // Only regular single-link files are movable, not directories or Git metadata.
      fs.linkSync(file, destination);
      try { fs.unlinkSync(file); }
      catch (error) {
        fs.unlinkSync(destination);
        throw error;
      }
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof WorkerFileError) throw error;
    // Native filesystem errors can include the real host path. Do not send it to the model.
    refuse('WORKER_FILE_OPERATION_FAILED');
  } finally {
    for (const fd of opened.reverse()) fs.closeSync(fd);
  }
}
