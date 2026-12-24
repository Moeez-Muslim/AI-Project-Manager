import { z } from 'zod';
import { UserError } from '../core/errors.ts';
import { match, type Named, nameOf } from '../core/names.ts';
import type { Backend } from '../core/types.ts';
import { openProject, projectName, showTask, text, type View } from './shared.ts';
import { defineTool, type Tool } from './tool.ts';

/** Long lists, such as an old "Done", would crowd out everything else. */
const MAX_PER_LIST = 50;

/** Two things with the same name can only be told apart by ID, so avoid it. */
function assertNew(kind: string, existing: Named[], name: string): void {
  const [same] = match(existing, name);
  if (same) throw new UserError(`There is already a ${kind} called "${nameOf(same)}".`);
}

export function projectTools(backend: Backend, view: View): Tool[] {
  const tools = [
    defineTool({
      name: 'list_projects',
      title: 'List projects',
      description: 'Lists every project.',
      input: z.object({}),
      effect: 'read',
      async run() {
        const projects = await backend.listProjects();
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
      name: 'create_list',
      title: 'Create list',
      description: 'Adds a list to a project, after the existing ones.',
      input: z.object({ project: projectName, name: text }),
      effect: 'add',
      async run(input) {
        const { project, lists } = await openProject(backend, input.project);
        assertNew('list', lists, input.name);
        const list = await backend.createList(project.id, input.name);
        return { created: list.name, project: project.name };
      },
    }),
  ];

  const addMember = backend.addMember?.bind(backend);
  if (addMember) {
    tools.push(
      defineTool({
        name: 'add_member',
        title: 'Add member',
        description: 'Adds a person, so that tasks can be assigned to them in any project.',
        input: z.object({ name: text.describe('Their full name.') }),
        effect: 'add',
        async run({ name }) {
          return { member: (await addMember(name)).name };
        },
      }),
    );
  }

  return tools;
}
