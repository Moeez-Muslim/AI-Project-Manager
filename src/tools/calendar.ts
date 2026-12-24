import { z } from 'zod';
import { formatDate, parseDate } from '../core/dates.ts';
import { UserError } from '../core/errors.ts';
import type { Calendar, CalendarEvent } from '../core/types.ts';
import { DATE_HELP, optionalText, text, type View } from './shared.ts';
import { defineTool, type Tool } from './tool.ts';

const MAX_EVENTS = 100;

export function calendarTools(calendar: Calendar, view: View): Tool[] {
  // An event that lasts all day has a date with no time, which is the same everywhere.
  const showTime = (time: string) => (time.includes('T') ? formatDate(time, view.timeZone) : time);
  const showEvent = (event: CalendarEvent) => ({
    ...event,
    start: showTime(event.start),
    end: showTime(event.end),
  });

  return [
    defineTool({
      name: 'list_events',
      title: 'List calendar events',
      description: 'Shows what is on the calendar in a period.',
      input: z.object({
        from: text.describe(DATE_HELP),
        to: text.describe(`${DATE_HELP} A date alone includes that whole day.`),
      }),
      effect: 'read',
      async run({ from, to }) {
        const events = await calendar.listEvents(
          parseDate(from, view.timeZone, 'start'),
          parseDate(to, view.timeZone, 'end'),
        );
        const hidden = events.length - MAX_EVENTS;
        return {
          events: events.slice(0, MAX_EVENTS).map(showEvent),
          ...(hidden > 0 && {
            note: `${hidden} more events come after these. Ask for a shorter period to see them.`,
          }),
        };
      },
    }),

    defineTool({
      name: 'create_event',
      title: 'Create calendar event',
      description:
        'Puts a meeting on the calendar. Look at list_events first, and mention anything that ' +
        'it would clash with.',
      input: z.object({
        title: text,
        start: text.describe('YYYY-MM-DD HH:mm in local time.'),
        minutes: z.number().int().positive().optional().describe('How long it is. Defaults to 60.'),
        description: optionalText,
      }),
      effect: 'add',
      async run({ title, start: startText, minutes = 60, description }) {
        const start = parseDate(startText, view.timeZone, 'start');
        const now = view.now();
        // Models get the year wrong when they lose track of the date.
        if (Date.parse(start) < now.getTime()) {
          throw new UserError(
            `${startText} is in the past. It is now ${formatDate(now.toISOString(), view.timeZone)}.`,
          );
        }
        const end = new Date(Date.parse(start) + minutes * 60_000).toISOString();
        return {
          created: showEvent(await calendar.createEvent({ title, description, start, end })),
        };
      },
    }),
  ];
}
