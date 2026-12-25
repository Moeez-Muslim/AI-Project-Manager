import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createAgent } from '../src/agent/agent.ts';
import { type AnswerPart, Conversation } from '../src/agent/conversation.ts';
import { LocalBackend } from '../src/backends/local.ts';
import { chat, printAnswer, type Terminal } from '../src/interfaces/terminal.ts';
import { createTools } from '../src/tools/index.ts';
import { type Step, scriptedModel } from './scripted-model.ts';

const fakeTerminal = () => {
  const [input, output, notes] = [new PassThrough(), new PassThrough(), new PassThrough()];
  output.setEncoding('utf8');
  notes.setEncoding('utf8');
  return { input, output, notes };
};

const start = (...steps: Step[]) => {
  const terminal = fakeTerminal();
  const model = scriptedModel(...steps);
  const tools = createTools({ backend: new LocalBackend(':memory:'), timeZone: 'UTC' });
  const agent = createAgent({ model, tools, timeZone: 'UTC', place: 'terminal' });
  const done = chat(new Conversation(agent, 'UTC'), 'Aisha Khan', terminal);
  const messages = () =>
    model.doStreamCalls
      .at(-1)
      ?.prompt.filter((message) => message.role === 'user')
      .map((message) => message.content.map((part) => 'text' in part && part.text).join(''));
  return { ...terminal, model, done, messages };
};

describe('chat', () => {
  it('answers each message until the input ends', async () => {
    const { input, output, model, done, messages } = start('Hello Aisha.', 'Goodbye.');
    input.write('Hi\n');
    await sleep(100);
    input.end('Bye\n');
    await done;
    expect(model.doStreamCalls).toHaveLength(2);
    expect(messages()).toEqual([
      expect.stringMatching(/^\[.+, Aisha Khan\] Hi$/),
      expect.stringMatching(/^\[.+, Aisha Khan\] Bye$/),
    ]);
    expect(output.read()).toMatch(/Hello Aisha\.\n.*Goodbye\.\n/s);
  });

  it('finishes an answer when the input ends in the middle of it', async () => {
    const { input, output, model, done } = start('Hello Aisha.');
    const { doStream } = model;
    model.doStream = async (options) => {
      input.end();
      await once(input, 'close');
      return doStream.call(model, options);
    };
    input.write('Hi\n');
    await done;
    expect(output.read()).toMatch(/> \nHello Aisha\.\n\n$/);
  });

  it('sends pasted lines as one message', async () => {
    const { input, model, done, messages } = start('Got it.');
    input.end('Notes:\n- buy flour\n- call Sam\n');
    await done;
    expect(model.doStreamCalls).toHaveLength(1);
    expect(messages()?.[0]).toMatch(/\] Notes:\n- buy flour\n- call Sam$/);
  });

  it('does not bother the model with empty lines', async () => {
    const { input, model, done } = start();
    input.end('\n  \n');
    await done;
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('shows what went wrong and carries on', async () => {
    const { input, notes, output, done } = start();
    input.end('Hi\n');
    await done;
    expect(notes.read()).toContain('The model could not answer.');
    expect(output.read()).toContain('What are you working on?');
  });
});

describe('printAnswer', () => {
  async function* parts(...answer: AnswerPart[]) {
    yield* answer;
  }

  it('keeps the answer apart from the notes', async () => {
    const terminal = fakeTerminal();
    await printAnswer(
      parts(
        { type: 'text', text: 'Let me look.' },
        { type: 'tool', title: 'List projects' },
        { type: 'text', text: '\n\n' },
        { type: 'text', text: 'You have ' },
        { type: 'text', text: 'none.' },
      ),
      terminal,
    );
    expect(terminal.output.read()).toBe('Let me look.\nYou have none.\n');
    expect(terminal.notes.read()).toBe('· List projects\n');
  });

  it('counts a tool that is used again and again', async () => {
    const tools = ['Find tasks', 'Update task', 'Update task', 'Update task'];
    const answer = () => parts(...tools.map((title): AnswerPart => ({ type: 'tool', title })));
    const file = fakeTerminal();
    await printAnswer(answer(), file);
    expect(file.notes.read()).toBe('· Find tasks\n· Update task\n· Update task\n· Update task\n');

    const terminal = fakeTerminal();
    const notes: Terminal['notes'] = Object.assign(terminal.notes, { isTTY: true });
    await printAnswer(answer(), { ...terminal, notes });
    const lines = [''];
    for (const code of terminal.notes.read().match(/\p{Cc}\[\w+|./gsu)) {
      if (code === '\n') lines.push('');
      else if (code === '\x1b[A') lines.pop();
      else if (code === '\x1b[K') lines[lines.length - 1] = '';
      else if (code.length === 1 && code !== '\r') lines[lines.length - 1] += code;
    }
    expect(lines).toEqual(['· Find tasks', '· Update task × 3', '']);
  });

  describe('in a terminal of 20 columns', () => {
    const print = async (...texts: string[]) => {
      const terminal = fakeTerminal();
      const output: Terminal['output'] = Object.assign(terminal.output, { columns: 20 });
      const answer = parts(...texts.map((text): AnswerPart => ({ type: 'text', text })));
      await printAnswer(answer, { ...terminal, output });
      return terminal.output.read();
    };

    it('breaks lines between words', async () => {
      expect(await print('Aisha writes the texts by Friday.')).toBe(
        'Aisha writes the\ntexts by Friday.\n',
      );
      expect(await print('Exactly twenty wide.', ' And more.')).toBe(
        'Exactly twenty wide.\nAnd more.\n',
      );
    });

    it('waits for the rest of a word', async () => {
      expect(await print('Aisha writes the te', 'xts by Fri', 'day.')).toBe(
        'Aisha writes the\ntexts by Friday.\n',
      );
    });

    it('keeps lines and indents as they are', async () => {
      expect(await print('To do:\n\n- Texts\n  - Home', ' page\n')).toBe(
        'To do:\n\n- Texts\n  - Home page\n\n',
      );
    });

    it('knows that some characters are wider, and need no spaces between them', async () => {
      expect(await print('水曜日の正午までに文章を書いてください。')).toBe(
        '水曜日の正午までに文\n章を書いてください。\n',
      );
      expect(await print('Everything is done ✅')).toBe('Everything is done\n✅\n');
    });

    it('leaves it to the terminal to break a long link', async () => {
      const link = 'https://trello.com/b/123456789';
      expect(await print(`See ${link} for more of it`)).toBe(`See\n${link} for more\nof it\n`);
    });
  });

  it('removes codes that would control the terminal', async () => {
    const terminal = fakeTerminal();
    await printAnswer(parts({ type: 'text', text: '\x1b]0;hacked\x07A\tB\r\nC' }), terminal);
    expect(terminal.output.read()).toBe(']0;hackedA\tB\nC\n');
  });
});
