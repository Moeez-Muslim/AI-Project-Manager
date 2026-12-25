import { APICallError, type ModelMessage, RetryError } from 'ai';
import { UserError } from '../core/errors.ts';
import type { JarvisAgent } from './agent.ts';
import { stampMessage } from './instructions.ts';

export type AnswerPart =
  | { type: 'text'; text: string }
  /** The agent has started to use a tool. */
  | { type: 'tool'; title: string };

export interface MessageOptions {
  from?: string;
  at?: Date;
  /** Stops the answer. A change that is being made at that moment still goes through. */
  signal?: AbortSignal;
}

/** What the model is told about an answer of its own that never got finished. */
const UNFINISHED = '(I was stopped here. Some of the changes may already have been made.)';

/** What takes the place of a message that the model declined to answer. */
const DECLINED = '(This message was declined, so it is left out.)';

/**
 * One conversation with the agent.
 *
 * Every message is kept exactly as it was sent, and new ones only go at the
 * end. Some models check this, and lose their earlier reasoning if it changed.
 * Only the last message can still be left out, when the model declined it.
 */
export class Conversation {
  readonly #agent: JarvisAgent;
  readonly #timeZone: string;
  readonly #messages: ModelMessage[];

  constructor(agent: JarvisAgent, timeZone: string, earlier: ModelMessage[] = []) {
    this.#agent = agent;
    this.#timeZone = timeZone;
    this.#messages = [...earlier];
  }

  /** Sends a message and gives back the answer while it is being written. */
  send(
    text: string,
    { from, at = new Date(), signal }: MessageOptions = {},
  ): AsyncGenerator<AnswerPart> {
    const content = stampMessage(text, { at, from, timeZone: this.#timeZone });
    this.#messages.push({ role: 'user', content });
    return this.answer(signal);
  }

  /** Answers the last message. */
  async *answer(signal?: AbortSignal): AsyncGenerator<AnswerPart> {
    try {
      yield* this.#stream(signal);
    } finally {
      // Some models only accept messages that take turns.
      if (this.#messages.at(-1)?.role !== 'assistant') {
        this.#messages.push({ role: 'assistant', content: UNFINISHED });
      }
    }
  }

  async *#stream(signal?: AbortSignal): AsyncGenerator<AnswerPart> {
    const asked = this.#messages.length - 1;
    const { fullStream } = await this.#agent.stream({
      messages: [...this.#messages],
      abortSignal: signal,
      onStepEnd: ({ finishReason, toolCalls, response }) => {
        // As long as it is there, the model also declines everything after it.
        if (finishReason === 'content-filter') {
          this.#messages.splice(asked, Infinity, { role: 'user', content: DECLINED });
          return;
        }
        // When a step breaks off, its tools don't run. A tool call without a
        // result would make every later request fail, so the step is left out.
        const answered = toolCalls.length === 0 || response.messages.at(-1)?.role === 'tool';
        if (answered && finishReason !== 'error') this.#messages.push(...response.messages);
      },
    });

    let empty = true;
    for await (const part of fullStream) {
      switch (part.type) {
        case 'text-start':
          if (!empty) yield { type: 'text', text: '\n\n' };
          break;
        case 'text-delta':
          // Some models end with a line break and nothing else.
          if (part.text.trim()) empty = false;
          yield { type: 'text', text: part.text };
          break;
        case 'tool-input-start':
          yield { type: 'tool', title: part.title ?? part.toolName };
          break;
        case 'error':
          throw new UserError(`The model could not answer. ${explainError(part.error)}`, {
            cause: part.error,
          });
        case 'finish': {
          const note = explainEnding(part.finishReason, part.stoppedBy) ?? (empty && 'No answer.');
          if (note) yield { type: 'text', text: `${empty ? '' : '\n\n'}(${note})` };
        }
      }
    }
  }
}

/** What is probably wrong when a provider answers with one of these errors. */
const TO_CHECK: Record<number, string> = { 401: 'its key', 404: 'JARVIS_MODEL' };

function explainError(error: unknown): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    const { statusCode, message, url } = cause;
    if (statusCode === undefined) return `There is no connection to ${new URL(url).origin}.`;
    const setting = TO_CHECK[statusCode];
    if (setting) return `Check ${setting} in your settings. The provider says: ${message}`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/** Why an answer is incomplete, if it is. */
function explainEnding(finishReason: string, stoppedBy?: string): string | undefined {
  if (stoppedBy === 'stop-condition') {
    return 'I stopped because this took a lot of steps. Say "continue" to go on.';
  }
  if (finishReason === 'length') return 'The answer was cut off because it got too long.';
  if (finishReason === 'content-filter') return 'The model declined to answer this.';
  return undefined;
}
