import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

/** What the model does in one step: say something, or call tools. */
export type Step = string | { tool: string; input: object }[];

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/**
 * A stand-in for a real model that plays back the given steps. What it was
 * sent can be read from `doGenerateCalls` and `doStreamCalls`.
 */
export function scriptedModel(...steps: Step[]): MockLanguageModelV4 {
  let calls = 0;
  const next = () => {
    const step = steps.shift();
    if (step === undefined) throw new Error('The model was called more often than expected');
    if (typeof step === 'string') return { text: step, toolCalls: [], reason: 'stop' as const };
    const toolCalls = step.map(({ tool, input }) => ({
      type: 'tool-call' as const,
      toolCallId: `call-${++calls}`,
      toolName: tool,
      input: JSON.stringify(input),
    }));
    return { text: '', toolCalls, reason: 'tool-calls' as const };
  };

  return new MockLanguageModelV4({
    doGenerate: async () => {
      const { text, toolCalls, reason } = next();
      return {
        content: text ? [{ type: 'text', text }] : toolCalls,
        finishReason: { unified: reason, raw: undefined },
        usage,
        warnings: [],
      };
    },
    doStream: async () => {
      const { text, toolCalls, reason } = next();
      const words = text.split(/(?<= )/).map((delta) => ({
        type: 'text-delta' as const,
        id: 'text',
        delta,
      }));
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            ...(text
              ? [
                  { type: 'text-start' as const, id: 'text' },
                  ...words,
                  { type: 'text-end' as const, id: 'text' },
                ]
              : toolCalls.flatMap((call) => [
                  {
                    type: 'tool-input-start' as const,
                    id: call.toolCallId,
                    toolName: call.toolName,
                  },
                  { type: 'tool-input-end' as const, id: call.toolCallId },
                  call,
                ])),
            { type: 'finish' as const, finishReason: { unified: reason, raw: undefined }, usage },
          ],
        }),
      };
    },
  });
}
