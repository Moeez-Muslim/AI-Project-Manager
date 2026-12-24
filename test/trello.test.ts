import { describe, expect, it, vi } from 'vitest';
import { TrelloBackend } from '../src/backends/trello.ts';
import { testBackend } from './backend-contract.ts';

const MEMBERS = [
  { id: 'aaaaaaaaaaaaaaaaaaaaaaa1', fullName: 'John Doe', username: 'johndoe' },
  { id: 'aaaaaaaaaaaaaaaaaaaaaaa2', fullName: 'Aisha Khan', username: 'aisha' },
];

type Row = Record<string, unknown> & { id: string; pos: number };

/** The few parts of Trello that Jarvis uses, behaving as its documentation says. */
function fakeTrello() {
  const boards: Row[] = [];
  const lists: Row[] = [];
  const cards: Row[] = [];
  let nextId = 0;

  /** New items go to the top unless told otherwise, as lists do in Trello. */
  const place = (siblings: Row[], pos: unknown) => {
    if (typeof pos === 'number') return pos;
    const all = siblings.map((row) => row.pos);
    return pos === 'bottom' ? Math.max(0, ...all) + 1024 : Math.min(2048, ...all) / 2;
  };
  const add = (rows: Row[], row: object, pos = 0) => {
    const id = (++nextId).toString(16).padStart(24, '0');
    const created = { id, pos, shortUrl: `https://trello.com/x/${id}`, closed: false, ...row };
    rows.push(created);
    return created;
  };
  const change = (rows: Row[], id: string | undefined, changes: object) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return new Response('The requested resource was not found.', { status: 404 });
    return Response.json(Object.assign(row, changes));
  };
  const members = (value: unknown) =>
    String(value ?? '')
      .split(',')
      .filter(Boolean);

  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace('/1/', '').replace(/\/$/, '').split('/');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const route = `${init?.method} ${path.map((part, i) => (i % 2 ? '*' : part)).join('/')}`;
    const id = path[1];

    switch (route) {
      case 'GET members/*/boards': {
        const closed = url.searchParams.get('filter') === 'closed';
        return Response.json(boards.filter((board) => board.closed === closed));
      }
      case 'POST boards':
        if (body.defaultLists !== false) throw new Error('Would add default lists');
        return Response.json(add(boards, { name: body.name }));
      case 'PUT boards/*':
        return change(boards, id, body);
      case 'GET boards/*/lists': {
        const closed = url.searchParams.get('filter') === 'closed';
        return Response.json(lists.filter((list) => list.idBoard === id && list.closed === closed));
      }
      case 'POST lists': {
        const siblings = lists.filter((list) => list.idBoard === body.idBoard);
        const { pos, ...fields } = body;
        return Response.json(add(lists, fields, place(siblings, pos)));
      }
      case 'PUT lists/*': {
        const { pos, ...fields } = body;
        const idBoard = lists.find((list) => list.id === id)?.idBoard;
        const siblings = lists.filter((list) => list.idBoard === idBoard);
        return change(lists, id, { ...fields, ...(pos && { pos: place(siblings, pos) }) });
      }
      case 'GET boards/*/members':
        return Response.json(MEMBERS);
      case 'GET boards/*/cards/*': {
        const closed = path[3] === 'closed';
        const onBoard = lists
          .filter((list) => list.idBoard === id && (closed || !list.closed))
          .map((list) => list.id);
        return Response.json(
          cards.filter((card) => onBoard.includes(String(card.idList)) && card.closed === closed),
        );
      }
      case 'POST cards': {
        const siblings = cards.filter((card) => card.idList === body.idList);
        const { idMembers, pos, ...fields } = body;
        return Response.json(
          add(
            cards,
            { desc: '', due: null, dueComplete: false, idMembers: members(idMembers), ...fields },
            place(siblings, pos),
          ),
        );
      }
      case 'PUT cards/*': {
        const card = cards.find((candidate) => candidate.id === id);
        if (!card) return new Response('The requested resource was not found.', { status: 404 });
        const { idMembers, pos, ...fields } = body;
        Object.assign(card, fields);
        if (idMembers !== undefined) card.idMembers = members(idMembers);
        if (pos)
          card.pos = place(
            cards.filter((other) => other.idList === card.idList),
            pos,
          );
        return Response.json(card);
      }
    }
    throw new Error(`Not a Trello route: ${route}`);
  });
}

const connect = (fetch: typeof globalThis.fetch) =>
  new TrelloBackend({ apiKey: 'my-key', apiToken: 'my-token', fetch });

testBackend('Trello', () => connect(fakeTrello()));

describe('TrelloBackend', () => {
  it('sends the credentials in a header and never in the URL', async () => {
    const fetch = fakeTrello();
    await connect(fetch).listProjects();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://api.trello.com/1/members/me/boards?filter=open&fields=name%2CshortUrl',
    );
    expect(init?.headers).toMatchObject({
      Authorization: 'OAuth oauth_consumer_key="my-key", oauth_token="my-token"',
    });
  });

  it('waits and tries again when it is rate limited', async () => {
    const headers = { 'x-rate-limit-api-token-interval-ms': '5' };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers }))
      .mockResolvedValueOnce(Response.json([]));
    expect(await connect(fetch).listProjects()).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives up if it stays rate limited', async () => {
    const headers = { 'x-rate-limit-api-token-interval-ms': '5' };
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response('Rate limit exceeded', { status: 429, headers }),
    );
    await expect(connect(fetch).listProjects()).rejects.toThrow('(429): Rate limit exceeded');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('says what to check when the credentials are wrong', async () => {
    const fetch = async () => new Response('invalid key', { status: 401 });
    await expect(connect(fetch).listProjects()).rejects.toThrow('Check TRELLO_API_KEY');
  });

  it('does not reveal credentials when the network fails', async () => {
    const fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const error = await connect(fetch)
      .listProjects()
      .catch((caught) => caught);
    expect(error.message).toContain("Trello didn't respond");
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toMatch(/my-(key|token)/);
  });
});
