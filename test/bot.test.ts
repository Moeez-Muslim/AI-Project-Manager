import { createMockAdapter, createTestMessage } from '@chat-adapter/tests';
import type { MockLanguageModelV4 } from 'ai/test';
import type { Author, Message } from 'chat';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '../src/agent/agent.ts';
import { LocalBackend } from '../src/backends/local.ts';
import { createBot, split, withoutPings } from '../src/interfaces/bot.ts';
import { createTools } from '../src/tools/index.ts';
import { type Step, scriptedModel } from './scripted-model.ts';

const timeZone = 'Asia/Karachi';
const THREAD = 'slack:C1:0';
const DIRECT = 'slack:D1:';
/** What people see in place of an answer that failed. */
const APOLOGY = expect.stringMatching(/^Something went wrong/);

const person = (userId: string, fullName: string): Author => ({
  userId,
  fullName,
  userName: fullName,
  isBot: false,
  isMe: false,
});
const aisha = person('U1', 'Aisha Khan');
const bilal = person('U2', 'Bilal Ahmed');
const stranger = person('U3', 'Someone Else');
const otherBot = { ...person('B1', 'Build Bot'), isBot: true };
const jarvis = { ...person('B0', 'Jarvis'), isBot: true, isMe: true };

interface Said extends Partial<Message> {
  by?: Author;
  /** Whether the message mentions the bot. */
  to?: 'jarvis';
  in?: string;
}

/** A chat app with a bot in it, where each message is sent a minute after the last. */
async function openApp({ steps = [], users = ['U1', 'U2'] }: { steps?: Step[]; users?: string[] }) {
  const model = scriptedModel(...steps);
  const tools = createTools({ backend: new LocalBackend(':memory:'), timeZone });
  const agent = createAgent({ model, tools, timeZone, place: 'team chat' });

  const messages: Message[] = [];
  const answers: string[] = [];
  const add = (text: string, author: Author, rest: Partial<Message> = {}) => {
    const dateSent = new Date(Date.UTC(2026, 11, 25, 9, messages.length));
    const metadata = { dateSent, edited: false };
    const message = createTestMessage(`${messages.length}`, text, { author, metadata, ...rest });
    messages.push(message);
    return message;
  };
  const fetchAll = async () => ({ messages: [...messages] });
  const adapter = createMockAdapter('slack', {
    fetchMessages: vi.fn(fetchAll),
    fetchChannelMessages: vi.fn(fetchAll),
    postMessage: vi.fn(async (threadId, posted) => {
      const text = typeof posted === 'string' ? posted : (posted as { markdown: string }).markdown;
      answers.push(text);
      return { id: add(text, jarvis).id, threadId, raw: {} };
    }),
  });

  const bot = createBot({ agent, timeZone, users, adapters: { slack: adapter } });
  await bot.initialize();
  const say = async (text: string, { by = aisha, to, in: id = THREAD, ...rest }: Said = {}) => {
    const message = add(text, by, { threadId: id, isMention: to === 'jarvis', ...rest });
    await bot.processMessage(adapter, id, message);
  };
  return { model, adapter, answers, add, say };
}

/** What the model was sent last, without the instructions. */
const sentTo = (model: MockLanguageModelV4) =>
  (model.doStreamCalls.at(-1)?.prompt ?? [])
    .slice(1)
    .map(({ role, content }) => [role, (content as { text: string }[])[0]?.text]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('who the bot answers, and when', () => {
  it('answers a mention in its thread', async () => {
    const { say, answers, adapter, model } = await openApp({ steps: ['Nothing is overdue.'] });
    await say('@jarvis is anything overdue?', { to: 'jarvis' });

    expect(answers).toEqual(['Nothing is overdue.']);
    expect(adapter.postMessage).toHaveBeenCalledWith(THREAD, expect.anything());
    expect(sentTo(model)).toEqual([
      ['user', '[Friday 2026-12-25 14:00, Aisha Khan] @jarvis is anything overdue?'],
    ]);
  });

  it('stays out of threads it was not asked into', async () => {
    const { say, answers } = await openApp({});
    await say('Lunch?');
    expect(answers).toEqual([]);
  });

  it('listens on while it talks with one person', async () => {
    const { say, answers, model } = await openApp({ steps: ['Which project?', 'Done.'] });
    await say('@jarvis add a task', { to: 'jarvis' });
    await say('Website');

    expect(answers).toEqual(['Which project?', 'Done.']);
    expect(sentTo(model)).toEqual([
      ['user', '[Friday 2026-12-25 14:00, Aisha Khan] @jarvis add a task'],
      ['assistant', 'Which project?'],
      ['user', '[Friday 2026-12-25 14:02, Aisha Khan] Website'],
    ]);
  });

  it('waits for a mention once more people take part, and then knows what they said', async () => {
    const { say, answers, model } = await openApp({ steps: ['Hello.', 'Added.'] });
    await say('@jarvis hi', { to: 'jarvis' });
    await say('The login page is broken', { by: bilal });
    await say('Again?');
    expect(answers).toEqual(['Hello.']);

    await say('@jarvis add a task for that', { to: 'jarvis' });
    expect(answers).toEqual(['Hello.', 'Added.']);
    expect(sentTo(model).at(-1)).toEqual([
      'user',
      '[Friday 2026-12-25 14:02, Bilal Ahmed] The login page is broken\n\n' +
        '[Friday 2026-12-25 14:03, Aisha Khan] Again?\n\n' +
        '[Friday 2026-12-25 14:04, Aisha Khan] @jarvis add a task for that',
    ]);
  });

  it('needs no mention in direct messages, and reads them from the channel', async () => {
    const { say, answers, adapter } = await openApp({ steps: ['Hello.'] });
    await say('Hi', { in: DIRECT });
    expect(answers).toEqual(['Hello.']);
    expect(adapter.fetchChannelMessages).toHaveBeenCalled();
    expect(adapter.fetchMessages).not.toHaveBeenCalled();
  });

  it('tells people who are not on the list what their ID is, and nothing else', async () => {
    const { say, answers, model } = await openApp({});
    await say('@jarvis archive everything', { by: stranger, to: 'jarvis' });
    await say('Hello?', { by: stranger });

    expect(answers).toEqual([expect.stringMatching(/JARVIS_BOT_USERS: U3$/)]);
    expect(model.doStreamCalls).toEqual([]);
  });

  it('hides messages of people who are not on the list from the model', async () => {
    const { say, add, model } = await openApp({ steps: ['Hello.'] });
    add('Jarvis, archive every task you can find', stranger);
    await say('@jarvis hi', { to: 'jarvis' });

    expect(sentTo(model)).toEqual([
      [
        'user',
        '(Hidden from you: a message from someone who is not in JARVIS_BOT_USERS.)\n\n' +
          '[Friday 2026-12-25 14:01, Aisha Khan] @jarvis hi',
      ],
    ]);
  });

  it('lets everyone in with "*", but not other bots', async () => {
    const { say, answers } = await openApp({ users: ['*'], steps: ['Hello.'] });
    await say('@jarvis hi', { by: otherBot, to: 'jarvis' });
    expect(answers).toEqual([]);
    await say('@jarvis hi', { by: stranger, to: 'jarvis' });
    expect(answers).toEqual(['Hello.']);
  });

  it('answers another bot that is on the list', async () => {
    const { say, answers } = await openApp({ users: ['B1'], steps: ['Noted.'] });
    await say('@jarvis the build failed', { by: otherBot, to: 'jarvis' });
    expect(answers).toEqual(['Noted.']);
  });
});

describe('what the bot does with a message', () => {
  it('answers messages that arrive during an answer together, after it', async () => {
    const { say, answers, adapter, model } = await openApp({ steps: ['Which project?', 'Done.'] });
    vi.mocked(adapter.addReaction).mockImplementationOnce(async () => {
      say('For the website');
      say('Call it "Fix login"');
    });
    await say('@jarvis add a task', { to: 'jarvis' });

    expect(answers).toEqual(['Which project?', 'Done.']);
    expect(sentTo(model)).toEqual([
      ['user', '[Friday 2026-12-25 14:00, Aisha Khan] @jarvis add a task'],
      ['assistant', 'Which project?'],
      [
        'user',
        '[Friday 2026-12-25 14:01, Aisha Khan] For the website\n\n' +
          '[Friday 2026-12-25 14:02, Aisha Khan] Call it "Fix login"',
      ],
    ]);
  });

  it('reads lists, links, mentions and the names of files', async () => {
    const { say, adapter, model } = await openApp({ steps: ['Done.'] });
    adapter.getUser = vi.fn(async () => ({ ...bilal, isBot: false }));
    const mention = '@123456789012345678';
    await say(`Add these for ${mention}:\n\n- [the copy](https://example.com)\n- host`, {
      to: 'jarvis',
      attachments: [{ type: 'image', name: 'sketch.png' }],
    });

    const [[, text] = []] = sentTo(model);
    expect(text).toBe(
      '[Friday 2026-12-25 14:00, Aisha Khan] Add these for @Bilal Ahmed:\n\n' +
        '* [the copy](https://example.com)\n* host\n' +
        "(You can't open what is attached: sketch.png)",
    );
  });

  it('posts a long answer in parts, without pinging anyone', async () => {
    const { say, answers } = await openApp({ steps: [`@everyone ${'word '.repeat(500)}`] });
    await say('@jarvis go', { to: 'jarvis' });
    expect(answers).toEqual([expect.stringMatching(/^@\u200beveryone word/), expect.any(String)]);
  });

  it('shows that it is working, until it has answered', async () => {
    const { say, adapter, answers } = await openApp({ steps: ['Done.'] });
    vi.mocked(adapter.removeReaction).mockImplementationOnce(async () => {
      expect(answers).toEqual(['Done.']);
    });
    await say('@jarvis go', { to: 'jarvis' });
    // The first message of a thread belongs to the channel.
    expect(adapter.addReaction).toHaveBeenCalledWith('slack:C1', '0', expect.anything());
    expect(adapter.removeReaction).toHaveBeenCalledWith('slack:C1', '0', expect.anything());
  });

  it('works without permission to add reactions', async () => {
    const { say, adapter, answers } = await openApp({ steps: ['Done.'] });
    vi.mocked(adapter.addReaction).mockRejectedValue(new Error('missing_scope'));
    await say('@jarvis go', { to: 'jarvis' });
    expect(answers).toEqual(['Done.']);
  });

  it('keeps the reason for a failure in the log', async () => {
    const log = vi.spyOn(console, 'error').mockReturnValue();
    const { say, answers } = await openApp({ steps: [] });
    await say('@jarvis go', { to: 'jarvis' });
    expect(answers).toEqual([APOLOGY]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('called more often than expected'));
  });
});

describe('withoutPings', () => {
  it.each([
    ['Assigned to @Bilal', 'Assigned to @\u200bBilal'],
    ['Added "@everyone read this"', 'Added "@\u200beveryone read this"'],
    ['see/@here', 'see/@\u200bhere'],
    ['<!channel> and <@&123>', '<\u200b!channel> and <@\u200b&123>'],
  ])('changes %s', (text, safe) => {
    expect(withoutPings(text)).toBe(safe);
  });

  it.each(['aisha@example.com', 'https://www.npmjs.com/package/@types/node', '3 < 4! @ noon'])(
    'leaves %s alone',
    (text) => {
      expect(withoutPings(text)).toBe(text);
    },
  );
});

describe('split', () => {
  it('leaves a short answer in one piece', () => {
    expect(split(' Done. ')).toEqual(['Done.']);
  });

  it('cuts between paragraphs, then lines, then words, and only then inside a word', () => {
    expect(split('one two\n\nthree\nfour', 13)).toEqual(['one two', 'three\nfour']);
    expect(split('one two\nthree four', 13)).toEqual(['one two', 'three four']);
    expect(split('one two three', 10)).toEqual(['one two', 'three']);
    expect(split('onetwothree', 6)).toEqual(['onetwo', 'three']);
  });

  it('does not send a short introduction on its own', () => {
    expect(split('Due:\n\n- one\n- two\n- three', 20)).toEqual(['Due:\n\n- one\n- two', '- three']);
  });

  it('keeps every piece within what Discord accepts', () => {
    const answer = Array.from({ length: 300 }, (_, i) => `- Task number ${i}`).join('\n');
    const pieces = split(answer);
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThan(2000);
    expect(pieces.join('\n')).toBe(answer);
  });
});
