import { describe, expect, it } from 'vitest';
import { formatDate, parseDate } from '../src/core/dates.ts';

const KARACHI = 'Asia/Karachi'; // UTC+5, no daylight saving
const NEW_YORK = 'America/New_York';

describe('parseDate', () => {
  it('reads a time without an offset in the given time zone', () => {
    expect(parseDate('2026-12-30 10:00', KARACHI, 'end')).toBe('2026-12-30T05:00:00.000Z');
    expect(parseDate('2026-12-30T10:00:00', NEW_YORK, 'end')).toBe('2026-12-30T15:00:00.000Z');
  });

  it('keeps a time that already has an offset', () => {
    expect(parseDate('2026-12-30T10:00:00Z', KARACHI, 'end')).toBe('2026-12-30T10:00:00.000Z');
    expect(parseDate('2026-12-30T10:00+02:00', KARACHI, 'end')).toBe('2026-12-30T08:00:00.000Z');
  });

  it('reads a bare date as the start or end of that day', () => {
    expect(parseDate('2026-12-30', KARACHI, 'start')).toBe('2026-12-29T19:00:00.000Z');
    expect(parseDate('2026-12-30', KARACHI, 'end')).toBe('2026-12-30T18:59:00.000Z');
  });

  it('follows daylight saving', () => {
    expect(parseDate('2026-07-01 12:00', NEW_YORK, 'end')).toBe('2026-07-01T16:00:00.000Z');
    // Clocks go forward at 02:00 on 8 March and back at 02:00 on 1 November.
    expect(parseDate('2026-03-08 01:30', NEW_YORK, 'end')).toBe('2026-03-08T06:30:00.000Z');
    expect(parseDate('2026-03-08 03:30', NEW_YORK, 'end')).toBe('2026-03-08T07:30:00.000Z');
    expect(parseDate('2026-11-01 03:30', NEW_YORK, 'end')).toBe('2026-11-01T08:30:00.000Z');
  });

  it.each([
    'next friday',
    '2026-02-30',
    '2026-02-30T10:00:00Z',
    '2026-13-01',
    '2026-12-30 25:00',
    '30/12/2026',
    '',
  ])('rejects %j', (input) => {
    expect(() => parseDate(input, KARACHI, 'end')).toThrow('is not a valid date');
  });
});

describe('formatDate', () => {
  it('shows local time that parseDate reads back unchanged', () => {
    for (const timeZone of [KARACHI, NEW_YORK, 'UTC', 'Asia/Kolkata']) {
      for (const timestamp of ['2026-12-30T18:59:00.000Z', '2026-07-01T00:00:00.000Z']) {
        const shown = formatDate(timestamp, timeZone);
        expect(parseDate(shown, timeZone, 'end')).toBe(timestamp);
      }
    }
    expect(formatDate('2026-12-30T18:59:00.000Z', KARACHI)).toBe('2026-12-30 23:59');
  });
});
