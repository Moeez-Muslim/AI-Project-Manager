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

export interface ListChanges {
  name?: string;
  archived?: boolean;
  /** The list it should come before, or null to put it last. */
  beforeId?: string | null;
}

export interface MemberChanges {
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

/** The people in a backend that keeps its own list of them, for all projects at once. */
export interface Team {
  list(): Promise<Member[]>;
  /** Adds a person, or returns the one who already has that name. */
  add(name: string): Promise<Member>;
  /**
   * Someone who is archived is no longer listed, or assigned to anything. Adding
   * the same name again undoes that.
   */
  update(memberId: string, changes: MemberChanges): Promise<Member>;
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

  /** Open lists in the order they appear on the board, or archived ones if asked. */
  listLists(projectId: string, options?: { archived?: boolean }): Promise<List[]>;
  /** Adds a list before another one, or after all of them. */
  createList(projectId: string, name: string, beforeId?: string): Promise<List>;
  updateList(projectId: string, listId: string, changes: ListChanges): Promise<List>;

  /** The people who can be assigned tasks in a project. */
  listMembers(projectId: string): Promise<Member[]>;
  /** Left out by backends where people are invited some other way. */
  team?: Team;

  /**
   * Open tasks, or archived ones if asked. Those in the same list are in the
   * order they have there. An archived list takes its open tasks with it.
   */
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
