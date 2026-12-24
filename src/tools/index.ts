import type { Backend, Calendar } from '../core/types.ts';
import { calendarTools } from './calendar.ts';
import { projectTools } from './projects.ts';
import type { View } from './shared.ts';
import { taskTools } from './tasks.ts';
import type { Tool } from './tool.ts';

export type { Tool } from './tool.ts';

export interface ToolOptions {
  backend: Backend;
  calendar?: Calendar;
  timeZone: string;
  now?: () => Date;
}

/** Everything Jarvis can do with the current configuration. */
export function createTools(options: ToolOptions): Tool[] {
  const { backend, calendar, timeZone, now = () => new Date() } = options;
  const view: View = { timeZone, now };
  return [
    ...projectTools(backend, view),
    ...taskTools(backend, view),
    ...(calendar ? calendarTools(calendar, view) : []),
  ];
}
