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
  await backend.team.add('John Doe');
  await backend.team.add('Aisha Khan');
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
    const first = await backend.team.add('Aisha Khan');
    expect(await backend.team.add('aisha khan')).toEqual(first);
    expect(await backend.listMembers()).toEqual([first]);
  });

  it('renames a person, but not to a name that is taken', async () => {
    const backend = new LocalBackend(':memory:');
    const { id } = await backend.team.add('Aisha Kahn');
    expect(await backend.team.update(id, { name: 'aisha khan' })).toEqual({
      id,
      name: 'aisha khan',
    });
    expect((await backend.team.update(id, { name: 'Aisha Khan' })).name).toBe('Aisha Khan');

    const john = await backend.team.add('John Doe');
    await backend.team.update(john.id, { archived: true });
    await expect(backend.team.update(id, { name: 'john doe' })).rejects.toThrow(
      '"John Doe" was removed earlier. Adding them again brings them back.',
    );
  });

  it('takes a person off their tasks when they leave, and puts them back if they return', async () => {
    const backend = new LocalBackend(':memory:');
    const { id: projectId } = await backend.createProject('Website');
    const { id: listId } = await backend.createList(projectId, 'To Do');
    const aisha = await backend.team.add('Aisha Khan');
    const john = await backend.team.add('John Doe');
    const assigneeIds = [aisha.id, john.id];
    await backend.createTask({ listId, title: 'Homepage', assigneeIds });
    const assignees = async () => (await backend.listTasks(projectId))[0]?.assigneeIds;

    await backend.team.update(john.id, { archived: true });
    expect(await backend.listMembers()).toEqual([aisha]);
    expect(await assignees()).toEqual([aisha.id]);

    expect(await backend.team.add('john doe')).toEqual(john);
    expect(await backend.listMembers()).toEqual([aisha, john]);
    expect(await assignees()).toEqual(assigneeIds);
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
