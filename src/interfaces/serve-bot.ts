import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDiscordAdapter, type DiscordAdapter } from '@chat-adapter/discord';
import { createSlackAdapter, type SlackAdapter } from '@chat-adapter/slack';
import { ConsoleLogger } from 'chat';
import type { BotConfig } from '../config.ts';
import { UserError } from '../core/errors.ts';
import { type BotOptions, createBot } from './bot.ts';

/** At the default level, the start of every message people send would end up in the log. */
const logger = new ConsoleLogger('warn');

const DISCORD_API = 'https://discord.com/api/v10';
const TIMEOUT_MS = 30_000;
const RECONNECT_AFTER_MS = 10_000;

/** Whether the bot may read messages: for any bot, and for one in fewer than 100 servers. */
const CAN_READ_MESSAGES = (1 << 18) | (1 << 19);

/** View channels, add reactions, send messages, read history, and start and write in threads. */
const DISCORD_PERMISSIONS = [10n, 6n, 11n, 16n, 35n, 38n].reduce(
  (all, bit) => all | (1n << bit),
  0n,
);

/** The longest that a timer can run, which is almost 25 days. */
const AS_LONG_AS_POSSIBLE = 2 ** 31 - 1;

/** Answers people in Slack and Discord until the process is told to stop. */
export async function serveBot({
  slack,
  discord,
  ...options
}: BotConfig & Omit<BotOptions, 'adapters'>): Promise<void> {
  const adapters: { slack?: SlackAdapter; discord?: DiscordAdapter } = {};
  if (slack) adapters.slack = await openSlack(slack);
  if (discord) adapters.discord = await openDiscord(discord);

  const bot = createBot({ ...options, adapters: { ...adapters } });
  await bot.initialize();
  if (options.users.length === 0) {
    console.log('JARVIS_BOT_USERS is empty, so I only tell people what their ID is.');
  }
  console.log('Press Ctrl+C to stop.');

  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort()).once('SIGTERM', () => stop.abort());
  await Promise.all([
    once(stop.signal, 'abort'),
    adapters.discord && listenToDiscord(adapters.discord, stop.signal),
  ]);
  // The process only ends when nothing is going on any more, so an answer that
  // is being written still gets posted.
  await adapters.slack?.disconnect();
}

async function openSlack(tokens: NonNullable<BotConfig['slack']>): Promise<SlackAdapter> {
  // Without the last option, each message with a link waits two seconds for a preview.
  const slack = createSlackAdapter({ mode: 'socket', logger, ...tokens, unfurlWaitMs: 0 });
  const { user, team } = await slack.webClient.auth.test().catch((error) => {
    throw explainSlackError(error, 'SLACK_BOT_TOKEN');
  });
  // The connection itself would go on trying with a token that can never work.
  await slack.webClient.apps.connections.open({ token: tokens.appToken }).catch((error) => {
    throw explainSlackError(error, 'SLACK_APP_TOKEN');
  });
  console.log(`On Slack, I am @${user} in ${team}.`);
  return slack;
}

function explainSlackError(error: unknown, setting: string): unknown {
  const reason = (error as { data?: { error?: string } }).data?.error;
  if (!reason) return error;
  return new UserError(`Slack did not accept ${setting} (${reason}).`, { cause: error });
}

/** Looks up the bot first, because the connection itself doesn't say what is wrong with it. */
async function openDiscord({ botToken }: NonNullable<BotConfig['discord']>) {
  const response = await fetch(`${DISCORD_API}/applications/@me`, {
    headers: { Authorization: `Bot ${botToken}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 401) throw new UserError('Discord did not accept DISCORD_BOT_TOKEN.');
  if (!response.ok) throw new Error(`Discord returned an error (${response.status}).`);

  const application = (await response.json()) as {
    id: string;
    name: string;
    verify_key: string;
    flags: number;
  };
  const { id, name, verify_key: publicKey, flags } = application;
  if (!(flags & CAN_READ_MESSAGES)) {
    throw new UserError(
      `${name} can't read messages on Discord yet. Turn on "Message Content Intent" at ` +
        `https://discord.com/developers/applications/${id}/bot`,
    );
  }
  const query = `client_id=${id}&scope=bot&permissions=${DISCORD_PERMISSIONS}`;
  console.log(`On Discord, I am ${name}. Add me to a server with this link:`);
  console.log(`https://discord.com/oauth2/authorize?${query}`);
  return createDiscordAdapter({ botToken, applicationId: id, publicKey, logger });
}

async function listenToDiscord(discord: DiscordAdapter, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    await new Promise((resolve) => {
      discord.startGatewayListener({ waitUntil: resolve }, AS_LONG_AS_POSSIBLE, signal);
    });
    // It also ends when it can't connect, and has logged the reason by then.
    await sleep(RECONNECT_AFTER_MS, undefined, { signal }).catch(() => {});
  }
}
