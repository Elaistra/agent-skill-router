import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sha1 = text => createHash('sha1').update(text).digest('hex');

export function statePathFor(configPath, explicit) {
  const file = explicit || process.env.AGENT_SKILL_ROUTER_STATE;
  if (file) return path.resolve(file);
  // The host's cwd and the CLI may spell the same project differently
  // (for example, /var and /private/var on macOS, or a Windows junction).
  const absolute = resolveTarget(path.resolve(configPath));
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  return path.join(os.tmpdir(), 'agent-skill-router', sha1(key) + '.state.json');
}

const STALE_LOCK_MS = 30000;

function resolveTarget(file) {
  const dir = path.dirname(file);
  const realDir = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  return path.join(realDir, path.basename(file));
}

function checkTarget(file) {
  const target = resolveTarget(file);
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error('Refusing state symlink');
  if (stat && !stat.isFile()) throw new Error('Invalid state file');
  return { target, stat };
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const { target } = checkTarget(file);
  const temp = [target, process.pid, randomBytes(6).toString('hex'), 'tmp'].join('.');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
    } finally {
      fs.closeSync(fd);
    }
    checkTarget(target);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readSessions(file, cutoff) {
  const sessions = Object.create(null);
  const { target, stat } = checkTarget(file);
  if (!stat) return sessions;
  const raw = fs.readFileSync(target, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    // Recover a truncated state, but never repurpose an arbitrary text file.
    if (/^\s*\{\s*(?:"conversations"\s*:|$)/.test(raw)) return sessions;
    throw error;
  }
  if (!data?.conversations || typeof data.conversations !== 'object'
      || Array.isArray(data.conversations) || Object.keys(data).length !== 1) {
    throw new Error('Unrecognized state file');
  }
  for (const [id, session] of Object.entries(data.conversations)) {
    // Other applications also use "conversations" for full chat histories.
    if (session != null && (!Number.isFinite(session.updatedAt) || !Array.isArray(session.injectedIds)
        || Object.keys(session).some(key => !['updatedAt', 'injectedIds', 'lastTurnId', 'lastInputHash'].includes(key)))) {
      throw new Error('Unrecognized conversation data');
    }
    if (Number.isFinite(session?.updatedAt) && session.updatedAt >= cutoff
        && Array.isArray(session.injectedIds)) sessions[id] = session;
  }
  return sessions;
}

// Serialize the entire read/modify/write, with stale-lock recovery and bounded wait.
function acquire(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const { target } = checkTarget(file);
  const lock = target + '.lock';
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600));
      return lock;
    } catch (error) {
      if (error.code !== 'EEXIST' || attempt >= 40) throw error;
      const lockStat = fs.lstatSync(lock, { throwIfNoEntry: false });
      // Our locks are empty regular files. Leave unrelated entries untouched.
      if (lockStat && (!lockStat.isFile() || lockStat.size !== 0)) throw error;
      if (lockStat && Date.now() - lockStat.mtimeMs > STALE_LOCK_MS) {
        try { fs.unlinkSync(lock); } catch (cause) {
          if (cause.code !== 'ENOENT') throw cause;
        }
        continue;
      }
      Atomics.wait(wait, 0, 0, 10 + (attempt % 5) * 2);
    }
  }
}

export function withSession(file, input, config, select) {
  const protectedFiles = [config.configPath, ...config.routes.map(route => route.skillPath)];
  let lock, conversations;
  try {
    const now = Date.now();
    try {
      // Check possible collisions through directory aliases, without stat'ing every
      // skill for the usual generated state filename. Prefer a reminder over a write.
      const key = value => value.normalize('NFC').toLowerCase();
      const name = key(path.basename(file));
      const target = key(resolveTarget(file));
      if (protectedFiles.some(p => key(path.basename(p)) === name && key(resolveTarget(p)) === target)) {
        return select();
      }
      lock = acquire(file);
      conversations = readSessions(file, now - config.stateTtlDays * 86400000);
    } catch {
      return select();
    }
    const { sessionId, turnId, adapter, text } = input;
    const previous = conversations[sessionId];
    const hash = !turnId && adapter === 'antigravity' ? sha1(text) : '';
    if (turnId ? previous?.lastTurnId === turnId : hash && previous?.lastInputHash === hash) return [];

    const injected = new Set(previous?.injectedIds);
    const matches = select(injected);
    for (const { route } of matches) injected.add(route.id);
    conversations[sessionId] = {
      updatedAt: now, injectedIds: [...injected], lastTurnId: turnId, lastInputHash: hash,
    };
    try {
      saveState(file, { conversations });
    } catch {
      // Deliver the reminder even if persistence failed.
    }
    return matches;
  } finally {
    if (lock) {
      try { fs.unlinkSync(lock); } catch { /* Storage is unavailable. */ }
    }
  }
}
