import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UserError } from '../core/errors.ts';
import type {
  Backend,
  List,
  ListChanges,
  Member,
  NewTask,
  Project,
  ProjectChanges,
  Task,
  TaskChanges,
  Team,
} from '../core/types.ts';

/**
 * Each entry moves the database up one version. Never edit one that has been
 * released: add another to the end.
 */
const MIGRATIONS = [
  `
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE lists (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects (id),
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX lists_by_project ON lists (project_id, position);

  CREATE TABLE members (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    archived INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES lists (id),
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    due TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX tasks_by_list ON tasks (list_id, position);

  CREATE TABLE assignees (
    task_id INTEGER NOT NULL REFERENCES tasks (id),
    member_id INTEGER NOT NULL REFERENCES members (id),
    PRIMARY KEY (task_id, member_id)
  ) STRICT, WITHOUT ROWID;
  `,
];

const SELECT_TASK = `
  SELECT
    CAST(id AS TEXT) AS id,
    CAST(list_id AS TEXT) AS listId,
    title, description, due, completed,
    (SELECT json_group_array(CAST(members.id AS TEXT))
     FROM assignees JOIN members ON members.id = member_id
     WHERE task_id = tasks.id AND members.archived = 0) AS assigneeIds
  FROM tasks`;

const NEXT_POSITION = `(SELECT COALESCE(MAX(position), 0) + 1 FROM tasks WHERE list_id = :listId)`;

/** SQLite has no true and false. Null means that nothing changes. */
const toFlag = (value?: boolean) => (value === undefined ? null : Number(value));

const toTask = (row: Record<string, unknown>) =>
  ({
    ...row,
    completed: row.completed === 1,
    assigneeIds: JSON.parse(row.assigneeIds as string),
  }) as Task;

/** Stores everything in one SQLite file, so Jarvis works without any account. */
export class LocalBackend implements Backend {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // The terminal, the MCP server and the bot may all have this file open. The
    // timeout makes them wait for each other.
    this.#db = new DatabaseSync(path, { timeout: 5000 });
    this.#migrate();
  }

  close(): void {
    this.#db.close();
  }

  async listProjects({ archived = false } = {}): Promise<Project[]> {
    return this.#all<Project>(
      `SELECT CAST(id AS TEXT) AS id, name FROM projects WHERE archived = :archived ORDER BY id`,
      { archived: Number(archived) },
    );
  }

  async createProject(name: string): Promise<Project> {
    return { id: this.#insert('INSERT INTO projects (name) VALUES (:name)', { name }), name };
  }

  async updateProject(id: string, { name, archived }: ProjectChanges): Promise<Project> {
    const [project] = this.#all<Project>(
      `UPDATE projects
       SET name = COALESCE(:name, name), archived = COALESCE(:archived, archived)
       WHERE id = :id
       RETURNING CAST(id AS TEXT) AS id, name`,
      { id, name: name ?? null, archived: toFlag(archived) },
    );
    if (!project) throw new UserError(`There is no project with the ID ${id}.`);
    return project;
  }

  async listLists(projectId: string, { archived = false } = {}): Promise<List[]> {
    return this.#all<List>(
      `SELECT CAST(id AS TEXT) AS id, name FROM lists
       WHERE project_id = :projectId AND archived = :archived
       ORDER BY position`,
      { projectId, archived: Number(archived) },
    );
  }

  async createList(projectId: string, name: string, beforeId?: string): Promise<List> {
    return this.#transaction(() => {
      const position = this.#makeRoom(projectId, beforeId);
      const id = this.#insert(
        'INSERT INTO lists (project_id, position, name) VALUES (:projectId, :position, :name)',
        { projectId, position, name },
      );
      return { id, name };
    });
  }

  async updateList(projectId: string, id: string, changes: ListChanges): Promise<List> {
    return this.#transaction(() => {
      const { name, archived, beforeId } = changes;
      const position = beforeId === undefined ? null : this.#makeRoom(projectId, beforeId);
      const [list] = this.#all<List>(
        `UPDATE lists
         SET name = COALESCE(:name, name), archived = COALESCE(:archived, archived),
           position = COALESCE(:position, position)
         WHERE id = :id AND project_id = :projectId
         RETURNING CAST(id AS TEXT) AS id, name`,
        { id, projectId, name: name ?? null, archived: toFlag(archived), position },
      );
      if (!list) throw new UserError(`There is no list with the ID ${id}.`);
      return list;
    });
  }

  /** Everyone is in every project. */
  listMembers(): Promise<Member[]> {
    return this.team.list();
  }

  readonly team: Team = {
    list: async () =>
      this.#all<Member>(
        'SELECT CAST(id AS TEXT) AS id, name FROM members WHERE archived = 0 ORDER BY id',
      ),

    add: async (name) => {
      const [member] = this.#all<Member>(
        `INSERT INTO members (name) VALUES (:name)
         ON CONFLICT DO UPDATE SET archived = 0
         RETURNING CAST(id AS TEXT) AS id, name`,
        { name },
      );
      return member as Member;
    },

    update: async (id, { name, archived }) =>
      this.#transaction(() => {
        const [taken] = this.#all<{ name: string; archived: number }>(
          'SELECT name, archived FROM members WHERE name = :name AND id <> :id',
          { id, name: name ?? null },
        );
        if (taken) {
          throw new UserError(
            taken.archived
              ? `"${taken.name}" was removed earlier. Adding them again brings them back.`
              : `There is already a member called "${taken.name}".`,
          );
        }

        const [member] = this.#all<Member>(
          `UPDATE members
           SET name = COALESCE(:name, name), archived = COALESCE(:archived, archived)
           WHERE id = :id
           RETURNING CAST(id AS TEXT) AS id, name`,
          { id, name: name ?? null, archived: toFlag(archived) },
        );
        if (!member) throw new UserError(`There is no member with the ID ${id}.`);
        return member;
      }),
  };

  async listTasks(projectId: string, { archived = false } = {}): Promise<Task[]> {
    const inOpenList = archived ? '' : 'AND archived = 0';
    return this.#all(
      `${SELECT_TASK}
       WHERE list_id IN (SELECT id FROM lists WHERE project_id = :projectId ${inOpenList})
         AND archived = :archived
       ORDER BY list_id, position`,
      { projectId, archived: Number(archived) },
    ).map(toTask);
  }

  async createTask(task: NewTask): Promise<Task> {
    return this.#transaction(() => {
      const id = this.#insert(
        `INSERT INTO tasks (list_id, position, title, description, due)
         VALUES (:listId, ${NEXT_POSITION}, :title, :description, :due)`,
        {
          listId: task.listId,
          title: task.title,
          description: task.description ?? '',
          due: task.due ?? null,
        },
      );
      this.#setAssignees(id, task.assigneeIds ?? []);
      return this.#getTask(id);
    });
  }

  async updateTask(id: string, changes: TaskChanges): Promise<Task> {
    return this.#transaction(() => {
      const task = this.#getTask(id);
      this.#run(
        `UPDATE tasks
         SET title = :title, description = :description, due = :due, completed = :completed
         WHERE id = :id`,
        {
          id,
          title: changes.title ?? task.title,
          description: changes.description ?? task.description,
          due: changes.due === undefined ? task.due : changes.due,
          completed: Number(changes.completed ?? task.completed),
        },
      );
      if (changes.archived !== undefined) {
        this.#run('UPDATE tasks SET archived = :archived WHERE id = :id', {
          id,
          archived: Number(changes.archived),
        });
      }
      if (changes.listId !== undefined && changes.listId !== task.listId) {
        this.#run(
          `UPDATE tasks SET list_id = :listId, position = ${NEXT_POSITION} WHERE id = :id`,
          { id, listId: changes.listId },
        );
      }
      if (changes.assigneeIds) this.#setAssignees(id, changes.assigneeIds);
      return this.#getTask(id);
    });
  }

  /** The position in front of a list, which is made free first, or the one after all lists. */
  #makeRoom(projectId: string, beforeId?: string | null): number {
    const [row] = this.#all<{ position: number }>(
      beforeId
        ? 'SELECT position FROM lists WHERE id = :beforeId AND project_id = :projectId'
        : `SELECT COALESCE(MAX(position), 0) + 1 AS position FROM lists
           WHERE project_id = :projectId`,
      beforeId ? { projectId, beforeId } : { projectId },
    );
    if (!row) throw new UserError(`There is no list with the ID ${beforeId}.`);
    this.#run(
      `UPDATE lists SET position = position + 1
       WHERE project_id = :projectId AND position >= :position`,
      { projectId, position: row.position },
    );
    return row.position;
  }

  #getTask(id: string): Task {
    const [row] = this.#all(`${SELECT_TASK} WHERE id = :id`, { id });
    if (!row) throw new UserError(`There is no task with the ID ${id}.`);
    return toTask(row);
  }

  #setAssignees(taskId: string, memberIds: string[]): void {
    this.#run('DELETE FROM assignees WHERE task_id = :taskId', { taskId });
    for (const memberId of new Set(memberIds)) {
      this.#run('INSERT INTO assignees (task_id, member_id) VALUES (:taskId, :memberId)', {
        taskId,
        memberId,
      });
    }
  }

  #migrate(): void {
    // Take the write lock first, so that two processes starting at once don't
    // both try to create the tables.
    this.#transaction(() => {
      const [row] = this.#all<{ user_version: number }>('PRAGMA user_version');
      const version = row?.user_version ?? 0;
      if (version > MIGRATIONS.length) {
        throw new UserError('This database was made by a newer version of Jarvis. Please update.');
      }
      for (const migration of MIGRATIONS.slice(version)) this.#db.exec(migration);
      this.#db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #all<T = Record<string, unknown>>(sql: string, params: Params = {}): T[] {
    return this.#db.prepare(sql).all(params) as T[];
  }

  #run(sql: string, params: Params): void {
    this.#db.prepare(sql).run(params);
  }

  #insert(sql: string, params: Params): string {
    return String(this.#db.prepare(sql).run(params).lastInsertRowid);
  }
}

type Params = Record<string, string | number | null>;
