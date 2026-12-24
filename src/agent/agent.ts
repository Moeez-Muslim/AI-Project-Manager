import { type LanguageModel, ToolLoopAgent, type ToolSet, tool } from 'ai';
import type { Tool } from '../tools/index.ts';
import { instructions } from './instructions.ts';

export interface AgentOptions {
  model: LanguageModel;
  tools: Tool[];
  timeZone: string;
}

export type JarvisAgent = ToolLoopAgent<never, ToolSet>;

/** The model, its instructions and the tools, ready to be given messages. */
export function createAgent({ model, tools, timeZone }: AgentOptions): JarvisAgent {
  const toolSet: ToolSet = Object.fromEntries(
    tools.map(({ name, description, input, run }) => [
      name,
      tool({ description, inputSchema: input, execute: (args) => run(args) }),
    ]),
  );
  return new ToolLoopAgent({
    model,
    instructions: instructions(timeZone),
    tools: toolSet,
    providerOptions: {
      // The instructions, tools and earlier messages are sent again at every
      // step. Claude charges much less for them when asked to cache them.
      // Other providers ignore this, and the ones that cache do so by default.
      anthropic: { cacheControl: { type: 'ephemeral' } },
    },
  });
}
