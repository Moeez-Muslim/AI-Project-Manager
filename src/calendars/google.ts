import { createSign } from 'node:crypto';
import { UserError } from '../core/errors.ts';
import type { Calendar, CalendarEvent, NewCalendarEvent } from '../core/types.ts';

const API = 'https://www.googleapis.com/calendar/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TIMEOUT_MS = 30_000;
const TOKEN_LIFETIME_S = 3600;
const DAY_MS = 86_400_000;

interface GoogleTime {
  dateTime?: string;
  date?: string;
}

interface GoogleEvent {
  summary?: string;
  start: GoogleTime;
  end: GoogleTime;
  htmlLink: string;
}

interface EventPage {
  items?: GoogleEvent[];
  nextPageToken?: string;
}

type TokenResponse =
  { access_token: string; expires_in: number } | { error: string; error_description?: string };

const readTime = ({ dateTime, date }: GoogleTime) =>
  dateTime ? new Date(dateTime).toISOString() : (date ?? '');

/** Google ends an all-day event on the day after its last one. */
const readEnd = ({ date, ...time }: GoogleTime) =>
  date ? new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10) : readTime(time);

const toEvent = (event: GoogleEvent): CalendarEvent => ({
  title: event.summary ?? '(no title)',
  start: readTime(event.start),
  end: readEnd(event.end),
  url: event.htmlLink,
});

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export interface GoogleCalendarOptions {
  calendarId: string;
  serviceAccountEmail: string;
  privateKey: string;
  fetch?: typeof fetch;
}

/** One Google calendar, reached with a service account that it has been shared with. */
export class GoogleCalendar implements Calendar {
  readonly #options: GoogleCalendarOptions;
  readonly #fetch: typeof fetch;
  #token?: { value: string; expiresAt: number };

  constructor(options: GoogleCalendarOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async listEvents(from: string, to: string): Promise<CalendarEvent[]> {
    const query = new URLSearchParams({
      timeMin: from,
      timeMax: to,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '2500',
    });
    const events: CalendarEvent[] = [];
    // Google may end a page early, so only a missing token means that this is all.
    for (;;) {
      const page = await this.#request<EventPage>(`?${query}`);
      events.push(...(page.items ?? []).map(toEvent));
      if (!page.nextPageToken) return events;
      query.set('pageToken', page.nextPageToken);
    }
  }

  async createEvent({ title, description, start, end }: NewCalendarEvent): Promise<CalendarEvent> {
    const event = await this.#request<GoogleEvent>('', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: title,
        description,
        start: { dateTime: start },
        end: { dateTime: end },
      }),
    });
    return toEvent(event);
  }

  async #request<T>(query: string, init: RequestInit = {}): Promise<T> {
    const { calendarId, serviceAccountEmail } = this.#options;
    const token = await this.#getToken();
    const response = await this.#fetch(
      `${API}/calendars/${encodeURIComponent(calendarId)}/events${query}`,
      {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (response.ok) return (await response.json()) as T;

    if (response.status === 404) {
      throw new UserError(
        `Google can't find the calendar. Check GOOGLE_CALENDAR_ID, and share the calendar with ` +
          `${serviceAccountEmail} so that it can make changes to events.`,
      );
    }
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    const reason = body.error?.message ?? response.statusText;
    throw new Error(`Google Calendar returned an error (${response.status}): ${reason}`);
  }

  async #getToken(): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now()) return this.#token.value;

    const response = await this.#fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: this.#signRequest(),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await response.json()) as TokenResponse;
    if (!('access_token' in body)) {
      throw new UserError(
        `Google did not accept the service account (${body.error_description ?? body.error}). ` +
          'Check GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY.',
      );
    }
    // Renew a minute early, so that it can't run out during a request.
    const expiresAt = Date.now() + (body.expires_in - 60) * 1000;
    this.#token = { value: body.access_token, expiresAt };
    return body.access_token;
  }

  /** https://developers.google.com/identity/protocols/oauth2/service-account#httprest */
  #signRequest(): string {
    const { serviceAccountEmail, privateKey } = this.#options;
    const issuedAt = Math.floor(Date.now() / 1000);
    const unsigned = [
      encode({ alg: 'RS256', typ: 'JWT' }),
      encode({
        iss: serviceAccountEmail,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: issuedAt,
        exp: issuedAt + TOKEN_LIFETIME_S,
      }),
    ].join('.');
    try {
      // Many places that store environment variables keep "\n" as two characters.
      const key = privateKey.replaceAll('\\n', '\n');
      return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`;
    } catch (cause) {
      throw new UserError(
        'GOOGLE_PRIVATE_KEY is not a valid key. Copy "private_key" from the JSON file that ' +
          'Google gave you, including the BEGIN and END lines.',
        { cause },
      );
    }
  }
}
