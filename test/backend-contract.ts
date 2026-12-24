import { beforeEach, describe, expect, it } from 'vitest';
import type { Backend } from '../src/core/types.ts';

/**
 * What every backend must do. If you add one, run it through this.
 *
 * `create` returns an empty backend that knows two people: John Doe and
 * Aisha Khan.
 */
export function testBackend(name: string, create: () => Backend | Promise<Backend>) {
  describe(`${name} backend`, () => {
    let backend: Backend;
    let projectId: string;
    let todo: string;
    let done: string;

    beforeEach(async () => {
      backend = await create();
      projectId = (await backend.createProject('Website')).id;
      todo = (await backend.createList(projectId, 'To Do')).id;
      done = (await backend.createList(projectId, 'Done')).id;
    });

    const titles = async (options?: { archived: boolean }) =>
      (await backend.listTasks(projectId, options)).map((task) => task.title);

    it('lists projects', async () => {
      await backend.createProject('App');
      const projects = await backend.listProjects();
      expect(projects.map((project) => project.name).sort()).toEqual(['App', 'Website']);
      expect(projects.map((project) => project.id)).toContain(projectId);
    });

    it('changes only what it is told about a project', async () => {
      const [before] = await backend.listProjects();
      const renamed = await backend.updateProject(projectId, { name: 'Shop', archived: undefined });
      expect(renamed).toEqual({ ...before, name: 'Shop' });
      expect(await backend.listProjects()).toEqual([renamed]);
    });

    it('archives and restores a project with everything in it', async () => {
      await backend.createTask({ listId: todo, title: 'Buy domain' });
      const [project] = await backend.listProjects();
      await backend.updateProject(projectId, { archived: true });
      expect(await backend.listProjects()).toEqual([]);
      expect(await backend.listProjects({ archived: true })).toEqual([project]);

      expect(await backend.updateProject(projectId, { archived: false })).toEqual(project);
      expect(await backend.listProjects()).toEqual([project]);
      expect(await backend.listProjects({ archived: true })).toEqual([]);
      expect(await titles()).toEqual(['Buy domain']);
    });

    it('keeps lists in order and inside their project', async () => {
      const other = await backend.createProject('App');
      await backend.createList(other.id, 'Ideas');
      const lists = await backend.listLists(projectId);
      expect(lists).toEqual([
        { id: todo, name: 'To Do' },
        { id: done, name: 'Done' },
      ]);
    });

    it('puts a list where it is told to', async () => {
      const names = async () => (await backend.listLists(projectId)).map((list) => list.name);
      await backend.createList(projectId, 'Review', done);
      expect(await names()).toEqual(['To Do', 'Review', 'Done']);
      await backend.createList(projectId, 'Ideas', todo);
      expect(await names()).toEqual(['Ideas', 'To Do', 'Review', 'Done']);

      await backend.updateList(projectId, done, { beforeId: todo });
      expect(await names()).toEqual(['Ideas', 'Done', 'To Do', 'Review']);
      await backend.updateList(projectId, done, { beforeId: null });
      expect(await names()).toEqual(['Ideas', 'To Do', 'Review', 'Done']);
    });

    it('changes only what it is told about a list', async () => {
      const changes = { name: 'Next', archived: undefined, beforeId: undefined };
      expect(await backend.updateList(projectId, todo, changes)).toEqual({
        id: todo,
        name: 'Next',
      });
      expect(await backend.listLists(projectId)).toEqual([
        { id: todo, name: 'Next' },
        { id: done, name: 'Done' },
      ]);
    });

    it('archives a list with its tasks, and puts them back in the same place', async () => {
      await backend.createTask({ listId: todo, title: 'Buy domain' });
      await backend.createTask({ listId: done, title: 'Choose a name' });
      const before = await backend.listLists(projectId);

      await backend.updateList(projectId, todo, { archived: true });
      expect(await backend.listLists(projectId)).toEqual([{ id: done, name: 'Done' }]);
      expect(await backend.listLists(projectId, { archived: true })).toEqual([
        { id: todo, name: 'To Do' },
      ]);
      expect(await titles()).toEqual(['Choose a name']);
      // The task itself was not archived.
      expect(await titles({ archived: true })).toEqual([]);

      await backend.updateList(projectId, todo, { archived: false });
      expect(await backend.listLists(projectId)).toEqual(before);
      expect((await titles()).toSorted()).toEqual(['Buy domain', 'Choose a name']);
    });

    it('still knows about an archived task when its list is archived too', async () => {
      const task = await backend.createTask({ listId: todo, title: 'Old' });
      await backend.updateTask(task.id, { archived: true });
      await backend.updateList(projectId, todo, { archived: true });
      expect(await titles({ archived: true })).toEqual(['Old']);
    });

    it('lists members', async () => {
      const members = await backend.listMembers(projectId);
      expect(members.map((member) => member.name).sort()).toEqual(['Aisha Khan', 'John Doe']);
    });

    it('creates a task with only a title', async () => {
      const task = await backend.createTask({ listId: todo, title: 'Buy domain' });
      expect(task).toMatchObject({
        title: 'Buy domain',
        description: '',
        listId: todo,
        assigneeIds: [],
        due: null,
        completed: false,
      });
      expect(await backend.listTasks(projectId)).toEqual([task]);
    });

    it('creates a task with every field', async () => {
      const members = await backend.listMembers(projectId);
      const task = await backend.createTask({
        listId: todo,
        title: `Quotes " ' and emoji 🚀`,
        description: 'Line one\nLine two & more = 100%',
        assigneeIds: members.map((member) => member.id),
        due: '2026-12-30T18:59:00.000Z',
      });
      expect(task).toMatchObject({
        title: `Quotes " ' and emoji 🚀`,
        description: 'Line one\nLine two & more = 100%',
        due: '2026-12-30T18:59:00.000Z',
      });
      expect(task.assigneeIds.toSorted()).toEqual(members.map((member) => member.id).toSorted());
      expect(await backend.listTasks(projectId)).toEqual([task]);
    });

    it('changes only the fields it is given', async () => {
      const [member] = await backend.listMembers(projectId);
      const before = await backend.createTask({
        listId: todo,
        title: 'Draft',
        description: 'Notes',
        assigneeIds: [member?.id as string],
        due: '2026-12-30T18:59:00.000Z',
      });
      expect(await backend.updateTask(before.id, { title: 'Final' })).toEqual({
        ...before,
        title: 'Final',
      });
      const changes = { completed: true, title: undefined, due: undefined, assigneeIds: undefined };
      expect(await backend.updateTask(before.id, changes)).toEqual({
        ...before,
        title: 'Final',
        completed: true,
      });
    });

    it('clears the due date, description and assignees', async () => {
      const [member] = await backend.listMembers(projectId);
      const { id } = await backend.createTask({
        listId: todo,
        title: 'Draft',
        description: 'Notes',
        assigneeIds: [member?.id as string],
        due: '2026-12-30T18:59:00.000Z',
      });
      const cleared = await backend.updateTask(id, { due: null, description: '', assigneeIds: [] });
      expect(cleared).toMatchObject({ due: null, description: '', assigneeIds: [] });
    });

    it('moves a task to the bottom of another list', async () => {
      const first = await backend.createTask({ listId: todo, title: 'First' });
      await backend.createTask({ listId: done, title: 'Second' });
      const moved = await backend.updateTask(first.id, { listId: done });
      expect(moved.listId).toBe(done);
      expect(await titles()).toEqual(['Second', 'First']);
    });

    it('archives and restores a task', async () => {
      const task = await backend.createTask({ listId: todo, title: 'Old' });
      await backend.updateTask(task.id, { archived: true });
      expect(await titles()).toEqual([]);
      expect(await titles({ archived: true })).toEqual(['Old']);

      await backend.updateTask(task.id, { archived: false });
      expect(await titles()).toEqual(['Old']);
      expect(await titles({ archived: true })).toEqual([]);
    });
  });
}
