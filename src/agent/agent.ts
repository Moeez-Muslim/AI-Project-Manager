import { isStepCount, type LanguageModel, ToolLoopAgent, type ToolSet, tool } from 'ai';
import type { Tool } from '../tools/index.ts';
import { instructions } from './instructions.ts';

/** Stops a confused model from going round in circles at someone's expense. */
const MAX_STEPS = 20;

export interface AgentOptions {
  model: LanguageModel;
  tools: Tool[];
  timeZone: string;
  /** For places that show Markdown as it is, such as a terminal. */
  plainText?: boolean;
}

export type JarvisAgent = ToolLoopAgent<never, ToolSet>;

/** The model, its instructions and the tools, ready to be given messages. */
export function createAgent({ model, tools, timeZone, plainText }: AgentOptions): JarvisAgent {
  const toolSet: ToolSet = Object.fromEntries(
    tools.map(({ name, title, description, input, run }) => [
      name,
      tool({ title, description, inputSchema: input, execute: (args) => run(args) }),
    ]),
  );
  return new ToolLoopAgent({
    model,
    instructions: instructions(timeZone, { plainText }),
    tools: toolSet,
    stopWhen: isStepCount(MAX_STEPS),
    // Errors also arrive in the answer, where they are shown to the person.
    // Without this, they would be printed as well.
    onError: () => {},
    providerOptions: {
      // The instructions, tools and earlier messages are sent again at every
      // step. Claude charges much less for them when asked to cache them.
      // Other providers ignore this, and the ones that cache do so by default.
      //
      // Claude's safety checks can turn down harmless work, such as planning a
      // security test. Another Claude model then answers instead.
      anthropic: { cacheControl: { type: 'ephemeral' }, fallbacks: 'default' },
    },
  });
}
