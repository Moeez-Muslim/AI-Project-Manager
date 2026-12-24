import { UserError } from './errors.ts';

/** A date, then optionally a time, then optionally an offset. Seconds are dropped. */
const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** The wall-clock time in a time zone, as if it were UTC. */
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
}

const toMinutes = (instant: number) => new Date(instant).toISOString().slice(0, 16);

/**
 * Reads a date from the model and returns a UTC timestamp.
 *
 * A time without an offset is in the user's time zone. A date without a time
 * means the start or the end of that day: a task due on Friday is not overdue
 * until Friday is over.
 */
export function parseDate(input: string, timeZone: string, edge: 'start' | 'end'): string {
  const [, day, time = edge === 'end' ? '23:59' : '00:00', offset] = DATE.exec(input.trim()) ?? [];
  const wall = `${day}T${time}`;
  const wanted = Date.parse(`${wall}Z`);

  // Date.parse rolls 30 February over to March, so check that nothing moved.
  if (Number.isNaN(wanted) || toMinutes(wanted) !== wall) {
    throw new UserError(`"${input}" is not a valid date. Use YYYY-MM-DD or YYYY-MM-DD HH:mm.`);
  }
  if (offset) return new Date(`${wall}${offset}`).toISOString();

  // The offset depends on the instant, which depends on the offset. Two
  // passes settle it, including around daylight saving changes.
  let instant = wanted;
  for (let pass = 0; pass < 2; pass++) instant += wanted - wallClock(instant, timeZone);
  return new Date(instant).toISOString();
}

/** Shows a UTC timestamp as local time, in a form that parseDate reads back. */
export function formatDate(timestamp: string, timeZone: string): string {
  return toMinutes(wallClock(Date.parse(timestamp), timeZone)).replace('T', ' ');
}
