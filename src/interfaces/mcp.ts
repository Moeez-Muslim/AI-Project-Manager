import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { workingRules } from '../agent/instructions.ts';
import { formatDate } from '../core/dates.ts';
import type { Tool } from '../tools/index.ts';

export interface McpOptions {
  tools: Tool[];
  timeZone: string;
  user?: string;
  version: string;
}

/** Lets the app decide what to ask permission for. */
const ANNOTATIONS = {
  read: { readOnlyHint: true },
  add: { readOnlyHint: false, destructiveHint: false },
  change: { readOnlyHint: false, destructiveHint: true },
};

export function createMcpServer({ tools, timeZone, user, version }: McpOptions): McpServer {
  const rules = workingRules(timeZone);
  const server = new McpServer(
    { name: 'jarvis', title: 'Jarvis', version },
    { instructions: user ? `${rules}\n- "Me" and "my" mean ${user}.` : rules },
  );
  for (const { name, title, description, input, effect, run } of tools) {
    server.registerTool(
      name,
      { title, description, inputSchema: input, annotations: ANNOTATIONS[effect] },
      async (args) => {
        const result = await run(args);
        // Not every app tells its model what day it is.
        const now = formatDate(new Date().toISOString(), timeZone);
        return { content: [{ type: 'text', text: JSON.stringify({ now, ...result }) }] };
      },
    );
  }
  return server;
}

/** Talks to the app that started this process, until that app closes the connection. */
export function serveMcp(options: McpOptions): void {
  if (process.stdin.isTTY) {
    console.error('This is for an AI app to start, not a person. The README says how to add it.');
  }
  serveStdio(() => createMcpServer(options));
}
