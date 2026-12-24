import { setTimeout as sleep } from 'node:timers/promises';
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
} from '../core/types.ts';

const API = 'https://api.trello.com/1';
const TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;

const BOARD_FIELDS = 'name,shortUrl';
const CARD_FIELDS = 'name,desc,idList,idMembers,due,dueComplete,shortUrl,pos';

interface TrelloBoard {
  id: string;
  name: string;
  shortUrl: string;
}

interface TrelloList {
  id: string;
  name: string;
  pos: number;
}

interface TrelloCard {
  id: string;
  name: string;
  desc: string;
  idList: string;
  idMembers: string[];
  due: string | null;
  dueComplete: boolean;
  shortUrl: string;
  pos: number;
}

const toProject = (board: TrelloBoard): Project => ({
  id: board.id,
  name: board.name,
  url: board.shortUrl,
});

const toList = ({ id, name }: TrelloList): List => ({ id, name });

const toTask = (card: TrelloCard): Task => ({
  id: card.id,
  title: card.name,
  description: card.desc,
  listId: card.idList,
  assigneeIds: card.idMembers,
  due: card.due,
  completed: card.dueComplete,
  url: card.shortUrl,
});

export interface TrelloOptions {
  apiKey: string;
  apiToken: string;
  fetch?: typeof fetch;
}

/** Projects are Trello boards and tasks are cards. People join boards in Trello itself. */
export class TrelloBackend implements Backend {
  readonly #authorization: string;
  readonly #fetch: typeof fetch;

  constructor({ apiKey, apiToken, fetch = globalThis.fetch }: TrelloOptions) {
    // A header, unlike query parameters, stays out of URLs and so out of logs.
    this.#authorization = `OAuth oauth_consumer_key="${apiKey}", oauth_token="${apiToken}"`;
    this.#fetch = fetch;
  }

  async listProjects({ archived = false } = {}): Promise<Project[]> {
    const boards = await this.#get<TrelloBoard[]>('/members/me/boards', {
      filter: archived ? 'closed' : 'open',
      fields: BOARD_FIELDS,
    });
    return boards.map(toProject);
  }

  async createProject(name: string): Promise<Project> {
    return toProject(
      await this.#send<TrelloBoard>('POST', '/boards/', { name, defaultLists: false }),
    );
  }

  async updateProject(projectId: string, { name, archived }: ProjectChanges): Promise<Project> {
    return toProject(
      await this.#send<TrelloBoard>('PUT', `/boards/${projectId}`, { name, closed: archived }),
    );
  }

  async listLists(projectId: string, options?: { archived?: boolean }): Promise<List[]> {
    return (await this.#getLists(projectId, options)).map(toList);
  }

  async createList(projectId: string, name: string, beforeId?: string): Promise<List> {
    const pos = await this.#placeBefore(projectId, beforeId);
    return toList(
      await this.#send<TrelloList>('POST', '/lists', { idBoard: projectId, name, pos }),
    );
  }

  async updateList(projectId: string, listId: string, changes: ListChanges): Promise<List> {
    const { name, archived, beforeId } = changes;
    const pos = beforeId === undefined ? undefined : await this.#placeBefore(projectId, beforeId);
    return toList(
      await this.#send<TrelloList>('PUT', `/lists/${listId}`, { name, closed: archived, pos }),
    );
  }

  async listMembers(projectId: string): Promise<Member[]> {
    const members = await this.#get<{ id: string; fullName: string }[]>(
      `/boards/${projectId}/members`,
    );
    return members.map(({ id, fullName }) => ({ id, name: fullName }));
  }

  async listTasks(projectId: string, { archived = false } = {}): Promise<Task[]> {
    // "visible" also leaves out open cards whose whole list was archived.
    const cards = await this.#get<TrelloCard[]>(
      `/boards/${projectId}/cards/${archived ? 'closed' : 'visible'}`,
      { fields: CARD_FIELDS },
    );
    return cards.toSorted((a, b) => a.pos - b.pos).map(toTask);
  }

  async createTask(task: NewTask): Promise<Task> {
    return toTask(
      await this.#send<TrelloCard>('POST', '/cards', {
        idList: task.listId,
        name: task.title,
        desc: task.description,
        idMembers: task.assigneeIds?.join(','),
        due: task.due,
        pos: 'bottom',
      }),
    );
  }

  async updateTask(taskId: string, changes: TaskChanges): Promise<Task> {
    return toTask(
      await this.#send<TrelloCard>('PUT', `/cards/${taskId}`, {
        name: changes.title,
        desc: changes.description,
        idMembers: changes.assigneeIds?.join(','),
        due: changes.due,
        dueComplete: changes.completed,
        closed: changes.archived,
        ...(changes.listId && { idList: changes.listId, pos: 'bottom' }),
      }),
    );
  }

  async #getLists(projectId: string, { archived = false } = {}): Promise<TrelloList[]> {
    const lists = await this.#get<TrelloList[]>(`/boards/${projectId}/lists`, {
      filter: archived ? 'closed' : 'open',
      fields: 'name,pos',
    });
    return lists.toSorted((a, b) => a.pos - b.pos);
  }

  /** Trello keeps lists in order by number, so one in between gets a number in between. */
  async #placeBefore(projectId: string, beforeId?: string | null): Promise<number | 'bottom'> {
    if (!beforeId) return 'bottom';
    const lists = await this.#getLists(projectId);
    const index = lists.findIndex((list) => list.id === beforeId);
    const next = lists[index];
    if (!next) throw new UserError(`There is no list with the ID ${beforeId}.`);
    return ((lists[index - 1]?.pos ?? 0) + next.pos) / 2;
  }

  #get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    return this.#request(`${path}?${new URLSearchParams(query)}`, { method: 'GET' });
  }

  #send<T>(method: 'POST' | 'PUT', path: string, body: object): Promise<T> {
    return this.#request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async #request<T>(path: string, init: RequestInit, attempt = 1): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetch(`${API}${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: this.#authorization },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (cause) {
      throw new Error("Trello didn't respond. The change may or may not have been made.", {
        cause,
      });
    }

    if (response.ok) return (await response.json()) as T;

    if (response.status === 429 && attempt < MAX_ATTEMPTS) {
      // Trello allows 100 requests per token in each 10 second window.
      await sleep(Number(response.headers.get('x-rate-limit-api-token-interval-ms')) || 10_000);
      return this.#request(path, init, attempt + 1);
    }
    if (response.status === 401) {
      throw new UserError(
        'Trello did not accept the request. Check TRELLO_API_KEY and TRELLO_API_TOKEN, and that ' +
          'the token has write access.',
      );
    }
    const reason = (await response.text()).slice(0, 200);
    throw new Error(`Trello returned an error (${response.status}): ${reason}`);
  }
}
