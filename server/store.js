import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const FILE_ID = /^[0-9a-f-]{36}$/;

export class ConflictError extends Error {}

export async function openStore(dir) {
  const filesDir = path.join(dir, 'files');
  await fs.mkdir(filesDir, { recursive: true, mode: 0o700 });
  const statePath = path.join(dir, 'state.json');
  const tokenPath = path.join(dir, 'token');

  // The token survives restarts, so an open browser tab keeps working.
  let token;
  try { token = (await fs.readFile(tokenPath, 'utf8')).trim(); } catch {}
  if (!token) {
    token = randomBytes(24).toString('hex');
    await fs.writeFile(tokenPath, token, { mode: 0o600 });
  }

  let current = { rev: 0, data: null };
  try {
    current = JSON.parse(await fs.readFile(statePath, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // Never overwrite a file we could not read: keep it aside.
      const backup = `${statePath}.corrupt-${Date.now()}`;
      await fs.rename(statePath, backup);
      console.error(`Could not read saved data (${e.message}). It was moved to ${backup}`);
    }
  }

  let queue = Promise.resolve();
  function save(rev, data) {
    const job = queue.then(async () => {
      if (rev !== current.rev) throw new ConflictError('Data was changed in another window');
      const next = { rev: rev + 1, data };
      const tmp = `${statePath}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
      await fs.rename(tmp, statePath);
      current = next;
      return next.rev;
    });
    queue = job.catch(() => {});
    return job;
  }

  function filePath(id) {
    if (!FILE_ID.test(id)) throw new Error('Invalid file id');
    return path.join(filesDir, id);
  }

  async function addFile(buffer) {
    const id = randomUUID();
    await fs.writeFile(filePath(id), buffer, { mode: 0o600 });
    return id;
  }

  // Remove uploads that nothing refers to any more.
  const referenced = JSON.stringify(current.data);
  for (const name of await fs.readdir(filesDir)) {
    if (!referenced.includes(name)) await fs.rm(path.join(filesDir, name), { force: true });
  }

  return {
    token,
    instanceId: createHash('sha256').update(`${path.resolve(dir)}:${token}`).digest('hex').slice(0, 16),
    load: () => current,
    save,
    addFile,
    readFile: (id) => fs.readFile(filePath(id)),
  };
}
