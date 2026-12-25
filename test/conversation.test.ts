import { APICallError, type ModelMessage, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '../src/agent/agent.ts';
import { type AnswerPart, Conversation } from '../src/agent/conversation.ts';
import { LocalBackend } from '../src/backends/local.ts';
import { createTools } from '../src/tools/index.ts';
import { type Step, scriptedModel } from './scripted-model.ts';

const timeZone = 'Asia/Karachi';
const at = new Date('2026-12-25T09:00:00Z');
const UNFINISHED = '(I was stopped here. Some of the changes may already have been made.)';

let backend: LocalBackend;

beforeEach(() => {
  backend = new LocalBackend(':memory:');
});

const converse = (model: MockLanguageModelV4, earlier?: ModelMessage[]) =>
  new Conversation(
    createAgent({ model, tools: createTools({ backend, timeZone }), timeZone, place: 'terminal' }),
    timeZone,
    earlier,
  );

const start = (...steps: Step[]) => {
  const model = scriptedModel(...steps);
  return { model, conversation: converse(model) };
};

/** A model that sends exactly these parts, for answers that go wrong. */
const brokenModel = (...answers: object[][]) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: answers.shift() as never[] }),
    }),
  });

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
const finish = (unified: string) => ({ type: 'finish', finishReason: { unified }, usage });
const words = (text: string) => [
  { type: 'text-start', id: 'text' },
  { type: 'text-delta', id: 'text', delta: text },
  { type: 'text-end', id: 'text' },
];
const toolCall = {
  type: 'tool-call',
  toolCallId: 'call-1',
  toolName: 'create_project',
  input: '{"name":"Website"}',
};

const read = async (answer: AsyncIterable<AnswerPart>) => {
  let shown = '';
  for await (const part of answer) shown += part.type === 'text' ? part.text : `<${part.title}>`;
  return shown;
};

/** The messages of the latest request, without the instructions. */
const sentTo = (model: MockLanguageModelV4) => model.doStreamCalls.at(-1)?.prompt.slice(1) ?? [];

describe('Conversation', () => {
  it('shows the tools it uses and the answer', async () => {
    const { conversation } = start(
      [{ tool: 'create_project', input: { name: 'Website' } }],
      'I created Website.',
    );
    expect(await read(conversation.send('Start a project'))).toBe(
      '<Create project>I created Website.',
    );
  });

  it('says when each message was sent, and by whom', async () => {
    const { model, conversation } = start('Hello');
    await read(conversation.send('Hi', { at, from: 'Aisha Khan' }));
    expect(sentTo(model)).toMatchObject([
      { role: 'user', content: [{ text: '[Friday 2026-12-25 14:00, Aisha Khan] Hi' }] },
    ]);
  });

  it('can join a conversation that is already going', async () => {
    const model = scriptedModel('Hello.');
    const conversation = converse(model, [{ role: 'user', content: 'Hi' }]);
    expect(await read(conversation.answer())).toBe('Hello.');
    expect(sentTo(model)).toMatchObject([{ role: 'user', content: [{ text: 'Hi' }] }]);
  });

  it('never changes what was sent before, even after a tool failed', async () => {
    const { model, conversation } = start(
      [{ tool: 'view_project', input: { project: 'Nope' } }],
      'There is no such project.',
      'You are welcome.',
    );
    await read(conversation.send('Show me Nope'));
    const before = sentTo(model);
    await read(conversation.send('Thanks'));
    expect(sentTo(model).slice(0, before.length)).toEqual(before);
  });

  it('carries on after the connection breaks in the middle of a tool call', async () => {
    const model = brokenModel(
      [toolCall, { type: 'error', error: new Error('Overloaded') }, finish('error')],
      [...words('Here now.'), finish('stop')],
    );
    const conversation = converse(model);
    await expect(read(conversation.send('Start a project', { at }))).rejects.toThrow(
      'The model could not answer. Overloaded',
    );
    expect(await read(conversation.send('Hello?', { at }))).toBe('Here now.');
    expect(sentTo(model)).toMatchObject([
      { role: 'user', content: [{ text: '[Friday 2026-12-25 14:00] Start a project' }] },
      { role: 'assistant', content: [{ text: UNFINISHED }] },
      { role: 'user', content: [{ text: '[Friday 2026-12-25 14:00] Hello?' }] },
    ]);
  });

  it('says what it could not reach', async () => {
    const url = 'http://localhost:11434/v1/chat/completions';
    const error = new APICallError({ message: '', url, requestBodyValues: {}, isRetryable: false });
    const conversation = converse(brokenModel([{ type: 'error', error }, finish('error')]));
    await expect(read(conversation.send('Hi'))).rejects.toThrow(
      'There is no connection to http://localhost:11434.',
    );
  });

  it.each([
    [401, 'invalid x-api-key', 'Check its key in your settings.'],
    [404, 'model: claude-opus-99', 'Check JARVIS_MODEL in your settings.'],
  ])('says which setting to check after error %i', async (statusCode, message, advice) => {
    const url = 'https://api.anthropic.com/v1/messages';
    const error = new APICallError({ message, url, statusCode, requestBodyValues: {} });
    const conversation = converse(brokenModel([{ type: 'error', error }, finish('error')]));
    await expect(read(conversation.send('Hi'))).rejects.toThrow(
      `The model could not answer. ${advice} The provider says: ${message}`,
    );
  });

  it('leaves out a message that was declined, because the next ones would be declined too', async () => {
    const model = brokenModel(
      [...words('Hello.'), finish('stop')],
      [toolCall, finish('tool-calls')],
      [...words('First'), finish('content-filter')],
      [...words('Here now.'), finish('stop')],
    );
    const conversation = converse(model);
    await read(conversation.send('Hi', { at }));
    const before = sentTo(model);
    expect(await read(conversation.send('Something odd', { at }))).toContain('declined');
    expect(await read(conversation.send('Hello?', { at }))).toBe('Here now.');
    expect(sentTo(model)).toMatchObject([
      ...before,
      { role: 'assistant', content: [{ text: 'Hello.' }] },
      { role: 'user', content: [{ text: '(This message was declined, so it is left out.)' }] },
      { role: 'assistant', content: [{ text: UNFINISHED }] },
      { role: 'user', content: [{ text: '[Friday 2026-12-25 14:00] Hello?' }] },
    ]);
  });

  it('remembers the changes that were made before it was stopped', async () => {
    const { model, conversation } = start(
      [{ tool: 'create_project', input: { name: 'Website' } }],
      'I created Website.',
      'Yes, there is one.',
    );
    const stop = new AbortController();
    const answer = conversation.send('Start a project', { signal: stop.signal });
    for await (const part of answer) if (part.type === 'text') stop.abort();

    await read(conversation.send('Did you do anything?'));
    expect(sentTo(model).map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
      'user',
    ]);
    expect(sentTo(model)[3]).toMatchObject({ content: [{ text: UNFINISHED }] });
  });

  it.each([
    ['cut off', [...words('It is'), finish('length')], 'It is\n\n(The answer was cut off'],
    ['declined', [finish('content-filter')], '(The model declined to answer this.)'],
    ['empty', [finish('stop')], '(No answer.)'],
    ['blank', [...words(' \n'), finish('stop')], '(No answer.)'],
  ])('explains an answer that is %s', async (_, answer, shown) => {
    const conversation = converse(brokenModel(answer));
    expect(await read(conversation.send('Hi'))).toContain(shown);
  });

  it('explains when it gave up after many steps', async () => {
    const steps = Array.from({ length: 20 }, () => [{ tool: 'list_projects', input: {} }]);
    const { conversation } = start(...steps);
    expect(await read(conversation.send('Hi'))).toContain('Say "continue" to go on.');
  });

  it('separates what it says before and after using a tool', async () => {
    const model = brokenModel(
      [...words('Let me look.'), { ...toolCall, toolName: 'list_projects', input: '{}' }].concat(
        finish('tool-calls') as never,
      ),
      [...words('Nothing yet.'), finish('stop')],
    );
    expect(await read(converse(model).send('Hi'))).toBe('Let me look.\n\nNothing yet.');
  });
});
