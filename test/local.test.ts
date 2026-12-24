import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalBackend } from '../src/backends/local.ts';
import { testBackend } from './backend-contract.ts';

const run = promisify(execFile);

testBackend('Local', async () => {
  const backend = new LocalBackend(':memory:');
  await backend.addMember('John Doe');
  await backend.addMember('Aisha Khan');
  return backend;
});

describe('LocalBackend', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-'));
  const path = join(dir, 'nested', 'jarvis.db');
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps data between runs', async () => {
    const first = new LocalBackend(path);
    await first.createProject('Website');
    first.close();

    const second = new LocalBackend(path);
    expect(await second.listProjects()).toEqual([{ id: '1', name: 'Website' }]);
    second.close();
  });

  it('can be opened by several processes at once', async () => {
    const module = new URL('../src/backends/local.ts', import.meta.url);
    const code = `
      const { LocalBackend } = await import('${module}');
      await new LocalBackend(process.argv[1]).createProject('Website');
    `;
    const start = () => run(process.execPath, ['--input-type=module', '-e', code, path]);

    // Hold them up, so that they all go on at the same moment.
    mkdirSync(dirname(path), { recursive: true });
    const other = new DatabaseSync(path);
    other.exec('BEGIN IMMEDIATE');
    const done = Promise.all(Array.from({ length: 4 }, start));
    await sleep(300);
    other.exec('COMMIT');
    other.close();
    await done;

    const backend = new LocalBackend(path);
    expect(await backend.listProjects()).toHaveLength(4);
    backend.close();
  });

  it('refuses a database from a newer version', () => {
    new LocalBackend(path).close();
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 999');
    db.close();
    expect(() => new LocalBackend(path)).toThrow('newer version of Jarvis');
  });

  it('does not add the same person twice', async () => {
    const backend = new LocalBackend(':memory:');
    const first = await backend.addMember('Aisha Khan');
    expect(await backend.addMember('aisha khan')).toEqual(first);
    expect(await backend.listMembers()).toEqual([first]);
  });

  it('leaves nothing behind when a write fails', async () => {
    const backend = new LocalBackend(':memory:');
    const project = await backend.createProject('Website');
    const list = await backend.createList(project.id, 'To Do');
    const task = { listId: list.id, title: 'Task', assigneeIds: ['no-such-member'] };
    await expect(backend.createTask(task)).rejects.toThrow();
    expect(await backend.listTasks(project.id)).toEqual([]);
  });
});
