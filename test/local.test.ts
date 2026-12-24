import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalBackend } from '../src/backends/local.ts';
import { testBackend } from './backend-contract.ts';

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

  it('can be open in several processes at once', async () => {
    const terminal = new LocalBackend(path);
    const bot = new LocalBackend(path);
    await terminal.createProject('From the terminal');
    await bot.createProject('From the bot');
    expect(await terminal.listProjects()).toHaveLength(2);
    terminal.close();
    bot.close();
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
