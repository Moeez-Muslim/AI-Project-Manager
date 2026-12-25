import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LocalBackend } from '../src/backends/local.ts';
import type { Backend, Calendar, CalendarEvent, NewCalendarEvent } from '../src/core/types.ts';
import { createTools } from '../src/tools/index.ts';

// Friday 25 December 2026, 14:00 in Karachi.
const options = { timeZone: 'Asia/Karachi', now: () => new Date('2026-12-25T09:00:00Z') };

let backend: Backend;
let calendar: Calendar | undefined;

/** Calls a tool the way an interface does: check the input, then run it. */
async function call(name: string, input: object = {}) {
  const tools = createTools({ backend, calendar, ...options });
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No such tool: ${name}`);
  // biome-ignore lint/suspicious/noExplicitAny: each tool returns its own shape.
  return (await tool.run(tool.input.parse(input))) as any;
}

const findTitles = async (input: object) =>
  (await call('find_tasks', input)).tasks.map((task: { title: string }) => task.title);

beforeEach(async () => {
  const local = new LocalBackend(':memory:');
  await local.team.add('John Doe');
  await local.team.add('Aisha Khan');
  backend = local;
  await call('create_project', { name: 'Website' });
});

describe('projects', () => {
  it('starts with sensible lists', async () => {
    expect(await call('view_project', { project: 'website' })).toEqual({
      project: 'Website',
      lists: [
        { name: 'To Do', tasks: [] },
        { name: 'In Progress', tasks: [] },
        { name: 'Done', tasks: [] },
      ],
      members: ['John Doe', 'Aisha Khan'],
    });
  });

  it('uses the lists it is given', async () => {
    await call('create_project', { name: 'App', lists: ['Ideas', 'Shipped'] });
    const { lists } = await call('view_project', { project: 'App' });
    expect(lists.map((list: { name: string }) => list.name)).toEqual(['Ideas', 'Shipped']);
  });

  it('refuses names that would be ambiguous', async () => {
    await expect(call('create_project', { name: 'WEBSITE' })).rejects.toThrow(
      'There is already a project called "Website".',
    );
    await expect(call('create_list', { project: 'Website', name: 'todo' })).rejects.toThrow(
      'There is already a list called "To Do".',
    );
  });

  it('renames a project, but not to a name that is taken', async () => {
    await call('create_project', { name: 'App' });
    const rename = (name: string) => call('update_project', { project: 'app', name });
    await expect(rename('website')).rejects.toThrow('There is already a project called "Website".');
    expect(await rename('APP')).toEqual({ updated: 'APP' });
    expect((await call('list_projects')).projects).toEqual([{ name: 'Website' }, { name: 'APP' }]);
  });

  it('archives a project and brings it back', async () => {
    const website = { project: 'Website' };
    await call('create_tasks', { ...website, tasks: [{ title: 'Homepage' }] });
    expect(await call('update_project', { ...website, archived: true })).toEqual({
      archived: 'Website',
    });
    expect((await call('list_projects')).projects).toEqual([]);
    expect((await call('list_projects', { archived: true })).projects).toEqual([
      { name: 'Website' },
    ]);
    expect(await findTitles({})).toEqual([]);

    // Its name may have been used again in the meantime.
    await call('create_project', { name: 'Website' });
    const restore = (changes = {}) =>
      call('update_project', { ...website, archived: false, ...changes });
    await expect(restore()).rejects.toThrow('There is already a project called "Website".');
    expect(await restore({ name: 'Old website' })).toEqual({ updated: 'Old website' });
    expect(await findTitles({})).toEqual(['Homepage']);
  });

  it('is fine with hearing that something is not archived', async () => {
    // Some models fill in every field, even to say that nothing changes.
    const project = 'Website';
    const change = { name: 'New', archived: false };
    await call('create_tasks', { project, tasks: [{ title: 'Homepage' }] });
    const task = { project, task: 'Homepage', title: 'New', archived: false };
    expect((await call('update_task', task)).updated.title).toBe('New');
    const list = { project, list: 'To Do', ...change };
    expect((await call('update_list', list)).lists[0]).toBe('New');
    const member = { member: 'John Doe', ...change };
    expect(await call('update_member', member)).toEqual({ updated: 'New' });
    expect(await call('update_project', { project, ...change })).toEqual({ updated: 'New' });
  });

  it('lists what is open and archived when it can not find what to restore', async () => {
    const project = 'Website';
    await call('create_tasks', { project, tasks: [{ title: 'Old logo' }, { title: 'New logo' }] });
    await call('update_task', { project, task: 'Old logo', archived: true });
    await expect(call('update_task', { project, task: 'Logo', archived: false })).rejects.toThrow(
      'No task called "Logo". Available: "New logo", "Old logo".',
    );
  });

  it('adds a list at the end, or in front of another one', async () => {
    const add = async (input: object) =>
      (await call('create_list', { project: 'Website', ...input })).lists;
    expect(await add({ name: 'Live' })).toEqual(['To Do', 'In Progress', 'Done', 'Live']);
    expect(await add({ name: 'Review', before: 'done' })).toEqual([
      'To Do',
      'In Progress',
      'Review',
      'Done',
      'Live',
    ]);
  });

  it('renames, moves and archives a list', async () => {
    const update = async (list: string, changes: object) =>
      (await call('update_list', { project: 'Website', list, ...changes })).lists;
    await expect(update('to do', { name: 'DONE' })).rejects.toThrow(
      'There is already a list called "Done".',
    );
    expect(await update('to do', { name: 'Next' })).toEqual(['Next', 'In Progress', 'Done']);
    expect(await update('Done', { before: 'next' })).toEqual(['Done', 'Next', 'In Progress']);
    expect(await update('Done', { before: 'none' })).toEqual(['Next', 'In Progress', 'Done']);
    expect(await update('Next', { archived: true })).toEqual(['In Progress', 'Done']);
    await expect(update('Next', { name: 'Later' })).rejects.toThrow('No list called "Next".');
    expect(await update('Next', { archived: false })).toEqual(['Next', 'In Progress', 'Done']);
  });

  it('shortens very long lists', async () => {
    const tasks = Array.from({ length: 53 }, (_, i) => ({ title: `Task ${i}` }));
    await call('create_tasks', { project: 'Website', tasks });
    const { lists } = await call('view_project', { project: 'Website' });
    expect(lists[0].tasks).toHaveLength(50);
    expect(lists[0].hidden).toBe(3);
  });

  it('renames and removes people', async () => {
    const update = (changes: object) => call('update_member', { member: 'john doe', ...changes });
    const tasks = [{ title: 'Homepage', assignees: ['John Doe'] }];
    await call('create_tasks', { project: 'Website', tasks });
    await expect(update({ name: 'aisha khan' })).rejects.toThrow('There is already a member');
    expect(await update({ name: 'John Dow' })).toEqual({ updated: 'John Dow' });
    expect(await findTitles({ assignee: 'John Dow' })).toEqual(['Homepage']);

    const remove = { member: 'John Dow', archived: true };
    expect(await call('update_member', remove)).toEqual({ archived: 'John Dow' });
    expect((await call('view_project', { project: 'Website' })).members).toEqual(['Aisha Khan']);
    expect(await findTitles({ assignee: 'nobody' })).toEqual(['Homepage']);
  });

  it('only offers to change who is on the team when the backend can', () => {
    const names = () => createTools({ backend, ...options }).map((tool) => tool.name);
    expect(names()).toEqual(expect.arrayContaining(['add_member', 'update_member']));
    backend.team = undefined;
    expect(names().filter((name) => name.includes('member'))).toEqual([]);
  });
});

describe('create_tasks', () => {
  it('fills a backlog in order, in the first list', async () => {
    const { created } = await call('create_tasks', {
      project: 'Website',
      tasks: [
        { title: 'Upgrade to Node 22.5', description: 'Including e.g. the CI images.' },
        { title: 'Add SSO', assignees: ['aisha khan'], due: '2026-12-30' },
      ],
    });
    expect(created).toEqual([
      {
        id: '1',
        title: 'Upgrade to Node 22.5',
        description: 'Including e.g. the CI images.',
        list: 'To Do',
      },
      {
        id: '2',
        title: 'Add SSO',
        list: 'To Do',
        assignees: ['Aisha Khan'],
        due: '2026-12-30 23:59',
      },
    ]);
  });

  it('creates nothing when any task is wrong', async () => {
    const good = { title: 'Good' };
    for (const bad of [
      { title: 'Bad', assignees: ['Bob'] },
      { title: 'Bad', due: 'someday' },
    ]) {
      await expect(
        call('create_tasks', { project: 'Website', tasks: [good, bad] }),
      ).rejects.toThrow();
    }
    expect(await findTitles({})).toEqual([]);
  });

  it('says what was created when the backend fails half way', async () => {
    const createTask = backend.createTask.bind(backend);
    backend.createTask = async (task) => {
      if (task.title === 'Second') throw new Error('Connection lost');
      return createTask(task);
    };
    const tasks = [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }];
    await expect(call('create_tasks', { project: 'Website', tasks })).rejects.toThrow(
      "Only the first 1 of 3 tasks were created, so don't create those again. " +
        'Then this went wrong: Connection lost',
    );
  });
});

describe('update_task', () => {
  const update = (changes: object, task = 'Homepage') =>
    call('update_task', { project: 'Website', task, ...changes });

  beforeEach(async () => {
    const task = { title: 'Homepage', assignees: ['John Doe'], due: '2026-12-30' };
    await call('create_tasks', { project: 'Website', tasks: [task] });
  });

  it('moves a task', async () => {
    expect((await update({ list: 'in progress' })).updated.list).toBe('In Progress');
  });

  it('assigns someone without removing anyone else', async () => {
    const { updated } = await update({ assign: ['Aisha Khan'] });
    expect(updated.assignees).toEqual(['John Doe', 'Aisha Khan']);
  });

  it('reassigns a task', async () => {
    const { updated } = await update({ assign: ['Aisha Khan'], unassign: ['John Doe'] });
    expect(updated.assignees).toEqual(['Aisha Khan']);
  });

  it('sets and removes the due date', async () => {
    expect((await update({ due: '2027-01-05 09:30' })).updated.due).toBe('2027-01-05 09:30');
    expect((await update({ due: 'none' })).updated.due).toBeUndefined();
  });

  it('ignores the empty fields that some models send', async () => {
    const empty = { title: '', description: '', list: '', due: '', assign: [], unassign: [] };
    expect((await update({ ...empty, completed: true })).updated).toEqual({
      id: '1',
      title: 'Homepage',
      list: 'To Do',
      assignees: ['John Doe'],
      due: '2026-12-30 23:59',
      completed: true,
    });
  });

  it('archives a task and brings it back', async () => {
    expect((await update({ archived: true })).archived.title).toBe('Homepage');
    await expect(update({ title: 'Landing page' })).rejects.toThrow('No task called "Homepage".');
    expect((await update({ archived: false })).updated.title).toBe('Homepage');
    expect(await findTitles({})).toEqual(['Homepage']);
  });

  it('asks where to put a task back if its list is gone', async () => {
    await update({ archived: true });
    await call('update_list', { project: 'Website', list: 'To Do', archived: true });
    await expect(update({ archived: false })).rejects.toThrow('Choose another list');
    const { updated } = await update({ archived: false, list: 'Done' });
    expect(updated.list).toBe('Done');
  });

  it('needs an ID when two tasks have the same title', async () => {
    await call('create_tasks', { project: 'Website', tasks: [{ title: 'Homepage' }] });
    await expect(update({ completed: true })).rejects.toThrow('Use an ID instead: 1, 2.');
    expect((await update({ completed: true }, '2')).updated.id).toBe('2');
  });
});

describe('find_tasks', () => {
  beforeEach(async () => {
    await call('create_project', { name: 'App' });
    await call('create_tasks', {
      project: 'Website',
      tasks: [
        { title: 'Late', due: '2026-12-24', assignees: ['Aisha Khan'] },
        { title: 'Today', due: '2026-12-25' },
        { title: 'Late but finished', due: '2026-12-20' },
      ],
    });
    await call('create_tasks', {
      project: 'App',
      tasks: [
        { title: 'Next week', due: '2026-12-31 10:00', assignees: ['Aisha Khan', 'John Doe'] },
        { title: 'Someday', description: 'Ask about the homepage' },
      ],
    });
    await call('update_task', { project: 'Website', task: 'Late but finished', completed: true });
  });

  it('searches every project by default', async () => {
    const { tasks } = await call('find_tasks');
    expect(tasks).toHaveLength(5);
    expect(tasks[0]).toMatchObject({ project: 'Website', title: 'Late', overdue: true });
    expect(tasks[4]).toMatchObject({ project: 'App', title: 'Someday' });
  });

  it('filters by status', async () => {
    expect(await findTitles({ status: 'overdue' })).toEqual(['Late']);
    expect(await findTitles({ status: 'completed' })).toEqual(['Late but finished']);
    expect(await findTitles({ status: 'open', project: 'Website' })).toEqual(['Late', 'Today']);
    expect(await findTitles({ status: 'archived' })).toEqual([]);
  });

  it('includes both ends of a date range', async () => {
    const range = { due_from: '2026-12-25', due_to: '2026-12-31' };
    expect(await findTitles(range)).toEqual(['Today', 'Next week']);
  });

  it('filters by assignee', async () => {
    expect(await findTitles({ assignee: 'Aisha Khan' })).toEqual(['Late', 'Next week']);
    expect(await findTitles({ assignee: 'nobody', status: 'open' })).toEqual(['Today', 'Someday']);
    await expect(findTitles({ assignee: 'Aisha' })).rejects.toThrow('Available: "John Doe"');
  });

  it('looks for each word in titles and descriptions', async () => {
    expect(await findTitles({ text: 'HOMEPAGE' })).toEqual(['Someday']);
    expect(await findTitles({ text: 'finished late' })).toEqual(['Late but finished']);
  });

  it('suggests what to do when no task has these words', async () => {
    const { tasks, note } = await call('find_tasks', { text: 'finishing late' });
    expect(tasks).toEqual([]);
    expect(note).toContain('without "text"');
    expect(await call('find_tasks', { status: 'archived' })).toEqual({ tasks: [] });
  });

  it('says when there are too many to show', async () => {
    const tasks = Array.from({ length: 101 }, (_, i) => ({ title: `Bulk ${i}` }));
    await call('create_tasks', { project: 'App', tasks });
    const result = await call('find_tasks', { text: 'bulk' });
    expect(result.tasks).toHaveLength(100);
    expect(result.note).toContain('1 more tasks match');
  });
});

describe('calendar', () => {
  let events: CalendarEvent[];

  beforeEach(() => {
    events = [];
    calendar = {
      listEvents: async () => events,
      async createEvent({ title, start, end }: NewCalendarEvent) {
        const event = { title, start, end, url: 'https://calendar.test/1' };
        events.push(event);
        return event;
      },
    };
    return () => {
      calendar = undefined;
    };
  });

  it('is only offered when there is one', () => {
    const names = (tools: { name: string }[]) => tools.map((tool) => tool.name);
    expect(names(createTools({ backend, calendar, ...options }))).toContain('create_event');
    expect(names(createTools({ backend, ...options }))).not.toContain('create_event');
  });

  it('books a meeting in local time', async () => {
    const { created } = await call('create_event', { title: 'Kickoff', start: '2026-12-26 10:00' });
    expect(created).toEqual({
      title: 'Kickoff',
      start: '2026-12-26 10:00',
      end: '2026-12-26 11:00',
      url: 'https://calendar.test/1',
    });
    expect(events[0]?.start).toBe('2026-12-26T05:00:00.000Z');
  });

  it('refuses to book a meeting in the past', async () => {
    const meeting = { title: 'Team sync', start: '2023-11-20 10:00' };
    await expect(call('create_event', meeting)).rejects.toThrow(
      '2023-11-20 10:00 is in the past. It is now 2026-12-25 14:00.',
    );
    expect(events).toEqual([]);
  });

  it('says so when there are more events than it shows', async () => {
    const event = { start: '2026-12-26T05:00:00.000Z', end: '2026-12-26T06:00:00.000Z' };
    events = Array.from({ length: 103 }, (_, index) => ({ title: `Event ${index + 1}`, ...event }));
    const period = { from: '2026-12-26', to: '2026-12-26' };
    const result = await call('list_events', period);
    expect(result.events).toHaveLength(100);
    expect(result.note).toBe(
      '3 more events come after these. Ask for a shorter period to see them.',
    );

    events = events.slice(0, 100);
    expect(await call('list_events', period)).not.toHaveProperty('note');
  });

  it('leaves the dates of all-day events alone', async () => {
    events = [{ title: 'Holiday', start: '2026-12-31', end: '2027-01-01' }];
    const result = await call('list_events', { from: '2026-12-31', to: '2026-12-31' });
    expect(result.events).toEqual(events);
  });
});

it('tells the model which fields it has to fill in', () => {
  const tools = createTools({ backend, calendar: {} as Calendar, ...options });
  const required = tools.map(({ name, input }) => [
    name,
    z.toJSONSchema(input, { io: 'input' }).required ?? [],
  ]);
  expect(Object.fromEntries(required)).toEqual({
    list_projects: [],
    view_project: ['project'],
    create_project: ['name'],
    update_project: ['project'],
    create_list: ['project', 'name'],
    update_list: ['project', 'list'],
    add_member: ['name'],
    update_member: ['member'],
    find_tasks: [],
    create_tasks: ['project', 'tasks'],
    update_task: ['project', 'task'],
    list_events: ['from', 'to'],
    create_event: ['title', 'start'],
  });
});
