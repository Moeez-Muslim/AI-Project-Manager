import { createVerify, generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleCalendar } from '../src/calendars/google.ts';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const EVENT = {
  summary: 'Kickoff',
  start: { dateTime: '2026-12-30T10:00:00+05:00' },
  end: { dateTime: '2026-12-30T11:00:00+05:00' },
  htmlLink: 'https://calendar.google.com/event?eid=1',
};

const fetch = vi.fn<typeof globalThis.fetch>();
const connect = (options = {}) =>
  new GoogleCalendar({
    calendarId: 'team#1@group.calendar.google.com',
    serviceAccountEmail: 'jarvis@example.iam.gserviceaccount.com',
    privateKey: pem,
    fetch,
    ...options,
  });

const withToken = (...responses: Response[]) => {
  fetch.mockResolvedValueOnce(Response.json({ access_token: 'token-1', expires_in: 3599 }));
  for (const response of responses) fetch.mockResolvedValueOnce(response);
};

beforeEach(() => {
  fetch.mockReset();
});

describe('GoogleCalendar', () => {
  it('signs in with a valid signature', async () => {
    withToken(Response.json({ items: [] }));
    await connect().listEvents('2026-12-30T00:00:00.000Z', '2026-12-31T00:00:00.000Z');

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    const [header, claims, signature] = String(
      new URLSearchParams(String(init?.body)).get('assertion'),
    ).split('.') as [string, string, string];

    const verify = createVerify('RSA-SHA256').update(`${header}.${claims}`);
    expect(verify.verify(publicKey, signature, 'base64url')).toBe(true);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      iss: 'jarvis@example.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/calendar.events',
      aud: 'https://oauth2.googleapis.com/token',
    });
  });

  it('signs in once and reuses the token', async () => {
    withToken(Response.json({ items: [] }), Response.json({ items: [] }));
    const calendar = connect();
    await calendar.listEvents('2026-12-30T00:00:00.000Z', '2026-12-31T00:00:00.000Z');
    await calendar.listEvents('2026-12-30T00:00:00.000Z', '2026-12-31T00:00:00.000Z');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]?.[1]?.headers).toEqual({ Authorization: 'Bearer token-1' });
  });

  it('accepts a private key with its line breaks escaped', async () => {
    withToken(Response.json({ items: [] }));
    const calendar = connect({ privateKey: pem.replaceAll('\n', '\\n') });
    await expect(calendar.listEvents('a', 'b')).resolves.toEqual([]);
  });

  it('reads timed and all-day events', async () => {
    const holiday = { start: { date: '2026-12-31' }, end: { date: '2027-01-02' }, htmlLink: 'x' };
    withToken(Response.json({ items: [EVENT, holiday] }));
    expect(await connect().listEvents('a', 'b')).toEqual([
      {
        title: 'Kickoff',
        start: '2026-12-30T05:00:00.000Z',
        end: '2026-12-30T06:00:00.000Z',
        url: EVENT.htmlLink,
      },
      { title: '(no title)', start: '2026-12-31', end: '2027-01-01', url: 'x' },
    ]);
  });

  it('reads on until Google has nothing more', async () => {
    withToken(
      Response.json({ items: [EVENT], nextPageToken: 'page 2' }),
      // A page can be empty while there are still more to come.
      Response.json({ nextPageToken: 'page 3' }),
      Response.json({ items: [{ ...EVENT, summary: 'Review' }] }),
    );
    const events = await connect().listEvents('a', 'b');
    expect(events.map(({ title }) => title)).toEqual(['Kickoff', 'Review']);
    const pages = fetch.mock.calls
      .slice(1)
      .map(([url]) => new URL(String(url)).searchParams.get('pageToken'));
    expect(pages).toEqual([null, 'page 2', 'page 3']);
  });

  it('creates an event', async () => {
    withToken(Response.json(EVENT));
    const times = { start: '2026-12-30T05:00:00.000Z', end: '2026-12-30T06:00:00.000Z' };
    const created = await connect().createEvent({ title: 'Kickoff', ...times });
    expect(created).toMatchObject({ title: 'Kickoff', ...times });

    const [url, init] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(
      'https://www.googleapis.com/calendar/v3/calendars/team%231%40group.calendar.google.com/events',
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      summary: 'Kickoff',
      start: { dateTime: times.start },
      end: { dateTime: times.end },
    });
  });

  it('says how to fix the usual setup mistakes', async () => {
    withToken(new Response('{}', { status: 404 }));
    await expect(connect().listEvents('a', 'b')).rejects.toThrow(
      'share the calendar with jarvis@example.iam.gserviceaccount.com',
    );

    fetch.mockResolvedValueOnce(
      Response.json(
        { error: 'invalid_grant', error_description: 'account not found' },
        { status: 400 },
      ),
    );
    await expect(connect().listEvents('a', 'b')).rejects.toThrow('account not found');

    await expect(connect({ privateKey: 'nonsense' }).listEvents('a', 'b')).rejects.toThrow(
      'GOOGLE_PRIVATE_KEY is not a valid key',
    );
  });
});
