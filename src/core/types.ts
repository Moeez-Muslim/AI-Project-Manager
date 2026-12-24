/** A board of lists and tasks. Trello calls this a board. */
export interface Project {
  id: string;
  name: string;
  url?: string;
}

/** A column in a project, such as "To Do". */
export interface List {
  id: string;
  name: string;
}

export interface Member {
  id: string;
  name: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  listId: string;
  assigneeIds: string[];
  /** A UTC timestamp, or null when there is no due date. */
  due: string | null;
  completed: boolean;
  url?: string;
}

export interface NewTask {
  listId: string;
  title: string;
  description?: string;
  assigneeIds?: string[];
  due?: string;
}

/** In all of these, fields that are left out or undefined are not changed. */
export interface ProjectChanges {
  name?: string;
  archived?: boolean;
}

export interface TaskChanges {
  title?: string;
  description?: string;
  listId?: string;
  assigneeIds?: string[];
  due?: string | null;
  completed?: boolean;
  archived?: boolean;
}

/**
 * Where projects and tasks are stored. Implement this to connect another tool.
 *
 * Backends work with IDs only. Matching names, parsing dates and explaining
 * mistakes to the model happen above this layer, so every backend behaves the
 * same way.
 *
 * There is no way to delete anything. Archiving is the most a model can do,
 * and it can be undone.
 */
export interface Backend {
  /** Open projects, or archived ones if asked. */
  listProjects(options?: { archived?: boolean }): Promise<Project[]>;
  createProject(name: string): Promise<Project>;
  updateProject(projectId: string, changes: ProjectChanges): Promise<Project>;

  /** Lists in the order they appear on the board. */
  listLists(projectId: string): Promise<List[]>;
  /** Adds a list after the existing ones. */
  createList(projectId: string, name: string): Promise<List>;

  listMembers(projectId: string): Promise<Member[]>;
  /**
   * Adds a person, or returns the one who already has that name. Left out by
   * backends where people are invited some other way.
   */
  addMember?(name: string): Promise<Member>;

  /** Open tasks in board order, or archived ones if asked. */
  listTasks(projectId: string, options?: { archived?: boolean }): Promise<Task[]>;
  createTask(task: NewTask): Promise<Task>;
  /** A task moved to another list goes to the bottom of it. */
  updateTask(taskId: string, changes: TaskChanges): Promise<Task>;
}

export interface CalendarEvent {
  title: string;
  /** A UTC timestamp, or YYYY-MM-DD for an event that lasts all day. */
  start: string;
  /** Like start. For an event that lasts all day, this is its last day. */
  end: string;
  url?: string;
}

export interface NewCalendarEvent {
  title: string;
  description?: string;
  start: string;
  end: string;
}

export interface Calendar {
  /** Events that overlap the period, in order of when they start. */
  listEvents(from: string, to: string): Promise<CalendarEvent[]>;
  createEvent(event: NewCalendarEvent): Promise<CalendarEvent>;
}
