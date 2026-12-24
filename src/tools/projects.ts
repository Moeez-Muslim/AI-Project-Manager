import { z } from 'zod';
import { UserError } from '../core/errors.ts';
import { find, match, type Named, nameOf } from '../core/names.ts';
import type { Backend } from '../core/types.ts';
import { openProject, optionalText, projectName, showTask, text, type View } from './shared.ts';
import { defineTool, type Tool } from './tool.ts';

/** Long lists, such as an old "Done", would crowd out everything else. */
const MAX_PER_LIST = 50;

/** Two things with the same name can only be told apart by ID, so avoid it. */
function assertNew(kind: string, existing: Named[], name: string): void {
  const [same] = match(existing, name);
  if (same) throw new UserError(`There is already a ${kind} called "${nameOf(same)}".`);
}

/**
 * Finds what to rename, archive or restore, and makes sure that its name won't
 * be ambiguous afterwards.
 */
async function findToChange<T extends Named>(
  kind: string,
  query: string,
  { name, archived }: { name?: string; archived?: boolean },
  load: (options: { archived: boolean }) => Promise<T[]>,
): Promise<T> {
  const restoring = archived === false;
  const open = await load({ archived: false });
  const item = restoring
    ? find(`archived ${kind}`, await load({ archived: true }), query)
    : find(kind, open, query);
  if (name || restoring) {
    const others = open.filter(({ id }) => id !== item.id);
    assertNew(kind, others, name ?? nameOf(item));
  }
  return item;
}

export function projectTools(backend: Backend, view: View): Tool[] {
  const listNames = async (projectId: string) =>
    (await backend.listLists(projectId)).map((list) => list.name);

  const tools = [
    defineTool({
      name: 'list_projects',
      title: 'List projects',
      description: 'Lists every project.',
      input: z.object({
        archived: z.boolean().optional().describe('True lists the archived ones instead.'),
      }),
      effect: 'read',
      async run({ archived }) {
        const projects = await backend.listProjects({ archived });
        return { projects: projects.map(({ name, url }) => ({ name, url })) };
      },
    }),

    defineTool({
      name: 'view_project',
      title: 'View project',
      description:
        'Shows the whole board: its lists in order, the tasks in each one, and the members. ' +
        'Descriptions are left out. Use find_tasks to read them.',
      input: z.object({ project: projectName }),
      effect: 'read',
      async run(input) {
        const board = await openProject(backend, input.project);
        const tasks = await backend.listTasks(board.project.id);
        return {
          project: board.project.name,
          url: board.project.url,
          lists: board.lists.map((list) => {
            const inList = tasks.filter((task) => task.listId === list.id);
            const shown = inList.slice(0, MAX_PER_LIST).map((task) => ({
              ...showTask(task, board, view),
              list: undefined,
              description: undefined,
            }));
            const hidden = inList.length - shown.length;
            return { name: list.name, tasks: shown, ...(hidden > 0 && { hidden }) };
          }),
          members: board.members.map((member) => member.name),
        };
      },
    }),

    defineTool({
      name: 'create_project',
      title: 'Create project',
      description: 'Creates a project with a board of lists.',
      input: z.object({
        name: text,
        lists: z
          .array(text)
          .min(1)
          .optional()
          .describe('List names in order. Defaults to To Do, In Progress and Done.'),
      }),
      effect: 'add',
      async run({ name, lists = ['To Do', 'In Progress', 'Done'] }) {
        assertNew('project', await backend.listProjects(), name);
        const project = await backend.createProject(name);
        for (const list of lists) await backend.createList(project.id, list);
        return { created: project.name, url: project.url, lists };
      },
    }),

    defineTool({
      name: 'update_project',
      title: 'Update project',
      description: 'Renames or archives a project. Only the fields given are changed.',
      input: z.object({
        project: projectName,
        name: optionalText.describe('The new name.'),
        archived: z
          .boolean()
          .optional()
          .describe('True puts away the project and everything in it. False brings it back.'),
      }),
      effect: 'change',
      async run({ project: query, ...changes }) {
        const { id } = await findToChange('project', query, changes, (options) =>
          backend.listProjects(options),
        );
        const { name, url } = await backend.updateProject(id, changes);
        return { [changes.archived ? 'archived' : 'updated']: name, url };
      },
    }),

    defineTool({
      name: 'create_list',
      title: 'Create list',
      description: 'Adds a list to a project.',
      input: z.object({
        project: projectName,
        name: text,
        before: optionalText.describe('The list to put it in front of. Defaults to the end.'),
      }),
      effect: 'add',
      async run({ project: query, name, before }) {
        const project = find('project', await backend.listProjects(), query);
        const lists = await backend.listLists(project.id);
        assertNew('list', lists, name);
        await backend.createList(project.id, name, before && find('list', lists, before).id);
        return { project: project.name, lists: await listNames(project.id) };
      },
    }),

    defineTool({
      name: 'update_list',
      title: 'Update list',
      description: 'Renames, moves or archives a list. Only the fields given are changed.',
      input: z.object({
        project: projectName,
        list: text.describe('The list name or ID.'),
        name: optionalText.describe('The new name.'),
        before: optionalText.describe('The list to put it in front of. "none" puts it at the end.'),
        archived: z
          .boolean()
          .optional()
          .describe('True takes the list and its tasks off the board. False puts them back.'),
      }),
      effect: 'change',
      async run({ project: query, list, before, ...changes }) {
        const project = find('project', await backend.listProjects(), query);
        const { id } = await findToChange('list', list, changes, (options) =>
          backend.listLists(project.id, options),
        );
        const atEnd = before?.toLowerCase() === 'none';
        const next =
          before && !atEnd ? find('list', await backend.listLists(project.id), before) : undefined;
        await backend.updateList(project.id, id, { ...changes, beforeId: atEnd ? null : next?.id });
        return { project: project.name, lists: await listNames(project.id) };
      },
    }),
  ];

  const { team } = backend;
  if (team) {
    tools.push(
      defineTool({
        name: 'add_member',
        title: 'Add member',
        description: 'Adds a person, so that tasks can be assigned to them in any project.',
        input: z.object({ name: text.describe('Their full name.') }),
        effect: 'add',
        async run({ name }) {
          return { member: (await team.add(name)).name };
        },
      }),

      defineTool({
        name: 'update_member',
        title: 'Update member',
        description: 'Corrects the name of a person, or removes them.',
        input: z.object({
          member: text.describe('Their name as it is now.'),
          name: optionalText.describe('Their full name as it should be.'),
          archived: z
            .literal(true)
            .optional()
            .describe('Removes them, also from their tasks. add_member brings all of it back.'),
        }),
        effect: 'change',
        async run({ member, ...changes }) {
          const { id } = find('member', await team.list(), member);
          const { name } = await team.update(id, changes);
          return { [changes.archived ? 'archived' : 'updated']: name };
        },
      }),
    );
  }

  return tools;
}
