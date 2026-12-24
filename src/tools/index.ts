import type { Backend } from '../core/types.ts';
import { projectTools } from './projects.ts';
import type { View } from './shared.ts';
import { taskTools } from './tasks.ts';
import type { Tool } from './tool.ts';

export type { Tool } from './tool.ts';

export interface ToolOptions {
  backend: Backend;
  timeZone: string;
  now?: () => Date;
}

/** Everything Jarvis can do with the current configuration. */
export function createTools({ backend, timeZone, now = () => new Date() }: ToolOptions): Tool[] {
  const view: View = { timeZone, now };
  return [...projectTools(backend, view), ...taskTools(backend, view)];
}
