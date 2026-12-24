import { createMemoryState } from '@chat-adapter/state-memory';
import {
  type Adapter,
  type Author,
  Chat,
  emoji,
  type Message,
  type MessageContext,
  stringifyMarkdown,
  type Thread,
} from 'chat';
import type { JarvisAgent } from '../agent/agent.ts';
import { Conversation } from '../agent/conversation.ts';
import { stampMessage } from '../agent/instructions.ts';
import { UserError } from '../core/errors.ts';

export interface BotOptions {
  agent: JarvisAgent;
  timeZone: string;
  /** The IDs of the people the bot works for. "*" stands for everyone. */
  users: string[];
  adapters: Record<string, Adapter>;
}

interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

/** How many of the latest messages in a thread the model gets to see. */
const HISTORY_LENGTH = 50;

/** Discord cuts off messages after 2,000 characters. This leaves room for its formatting. */
const MAX_LENGTH = 1800;

/** What the bot does in any chat app: who it answers, when, and what the model gets to see. */
export function createBot({ agent, timeZone, users, adapters }: BotOptions): Chat {
  const isListed = ({ userId }: Author) => users.includes('*') || users.includes(userId);

  /** Two bots could keep each other talking forever, so "*" does not include other bots. */
  const mayAsk = (author: Author) =>
    users.includes(author.userId) || (isListed(author) && author.isBot !== true);

  const respond = async (thread: Thread, message: Message, context?: MessageContext) => {
    const isForJarvis = ({ isMention }: Message) => thread.isDM || isMention === true;
    const received = [...(context?.skipped ?? []), message];
    const requests = received.filter(({ author }) => mayAsk(author));
    if (requests.length === 0) {
      if (isForJarvis(message) && message.author.isBot !== true) {
        await thread.post(
          "I don't work for you yet. Ask the person who runs me to add your ID to " +
            `JARVIS_BOT_USERS: ${message.author.userId}`,
        );
      }
      return;
    }

    // One person can just talk. When there are more, they also talk to each other.
    const history = await readHistory(thread);
    const people = [...history, ...received].filter(
      ({ author }) => !author.isMe && author.isBot !== true,
    );
    const isShared = new Set(people.map(({ author }) => author.userId)).size > 1;
    if (isShared && !requests.some(isForJarvis)) return;
    if (!thread.isDM) await thread.subscribe();

    // Shows that an answer is on its way. The message that a thread is about
    // is not in the thread itself.
    const place = thread.id.endsWith(message.id) ? thread.channelId : thread.id;
    const { adapter } = thread;
    await adapter.addReaction(place, message.id, emoji.eyes).catch(ignore);
    try {
      const turns = await toTurns(adapter, history, received);
      let answer = '';
      for await (const part of new Conversation(agent, timeZone, turns).answer()) {
        if (part.type === 'text') answer += part.text;
      }
      for (const piece of split(withoutPings(answer))) await thread.post({ markdown: piece });
    } catch (error) {
      // The reason can hold details that are not for everyone here.
      console.error(error instanceof UserError ? error.message : error);
      await thread.post(
        'Something went wrong, so I could not finish. Some of the changes may already have been ' +
          'made. The person who runs me can find out more in my log.',
      );
    } finally {
      await adapter.removeReaction(place, message.id, emoji.eyes).catch(ignore);
    }
  };

  /** The conversation for the model, ending with the messages that need an answer. */
  const toTurns = async (adapter: Adapter, history: Message[], received: Message[]) => {
    const ids = new Set(received.map(({ id }) => id));
    const latest = Math.max(...received.map(({ metadata }) => metadata.dateSent.getTime()));
    // Newer messages from people get their own answer next. Newer ones from
    // Jarvis answer what came before, and were only posted later.
    const earlier = history.filter(
      ({ id, author, metadata }) =>
        !ids.has(id) && (author.isMe || metadata.dateSent.getTime() <= latest),
    );

    const turns: Turn[] = [];
    for (const message of [...earlier, ...received]) {
      const role = message.author.isMe ? 'assistant' : 'user';
      const content = await describe(adapter, message);
      const last = turns.at(-1);
      // Some models only accept messages that take turns, and start with a person.
      if (last?.role === role) last.content += `\n\n${content}`;
      else if (last || role === 'user') turns.push({ role, content });
    }
    return turns;
  };

  const describe = async (adapter: Adapter, message: Message) => {
    const { author, metadata, attachments } = message;
    if (!author.isMe && !isListed(author)) {
      return '(Hidden from you: a message from someone who is not in JARVIS_BOT_USERS.)';
    }
    // The plain text of a message has no list markers or links in it.
    let text = await nameMentions(adapter, stringifyMarkdown(message.formatted).trim());
    if (attachments.length > 0) {
      const files = attachments.map(({ name, type }) => name ?? type).join(', ');
      text += `\n(You can't open what is attached: ${files})`;
    }
    if (author.isMe) return text;
    return stampMessage(text, { at: metadata.dateSent, from: author.fullName, timeZone });
  };

  const names = new Map<string, string>();

  /** Discord mentions people by ID. The model needs names, to know who to assign a task to. */
  const nameMentions = async (adapter: Adapter, text: string) => {
    let named = text;
    for (const [mention, id = ''] of text.matchAll(/@(\d{17,20})\b/g)) {
      const name = names.get(id) ?? (await adapter.getUser?.(id))?.fullName;
      if (!name) continue;
      names.set(id, name);
      named = named.replaceAll(mention, () => `@${name}`);
    }
    return named;
  };

  const bot = new Chat({
    userName: 'jarvis',
    adapters,
    state: createMemoryState(),
    logger: 'warn',
    // Messages that arrive during an answer are answered together after it.
    concurrency: { strategy: 'queue', queueEntryTtlMs: 10 * 60 * 1000 },
  });
  bot.onDirectMessage((thread, message, _channel, context) => respond(thread, message, context));
  bot.onNewMention(respond);
  bot.onSubscribedMessage(respond);
  return bot;
}

const ignore = () => {};

/** The latest messages, oldest first. */
async function readHistory(thread: Thread): Promise<Message[]> {
  // Direct messages in Slack are in the channel itself, unless someone starts a thread.
  const isChannel = thread.id.replace(/:$/, '') === thread.channelId;
  const messages: Message[] = [];
  for await (const message of isChannel ? thread.channel.messages : thread.messages) {
    messages.push(message);
    if (messages.length === HISTORY_LENGTH) break;
  }
  return messages.reverse();
}

/**
 * Being named in a list of tasks is no reason to get a notification, and a task
 * called "@everyone" must not send one to the whole team. An invisible space
 * after the @ prevents it.
 */
export const withoutPings = (text: string): string =>
  text.replace(/(?<![\w/])@(?=[\w&])|@(?=everyone|here|channel)|<(?=!)/gi, '$&\u200b');

/** Cuts a long answer into messages, between paragraphs or lines if possible. */
export function split(text: string, limit = MAX_LENGTH): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const gaps = ['\n\n', '\n', ' '].map((gap) => rest.lastIndexOf(gap, limit));
    // A gap near the start would leave a message with next to nothing in it.
    const end = gaps.find((position) => position > limit / 2) ?? limit;
    pieces.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return [...pieces, rest];
}
