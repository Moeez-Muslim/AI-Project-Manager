import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TrelloOptions } from './backends/trello.ts';
import type { GoogleCalendarOptions } from './calendars/google.ts';
import { UserError } from './core/errors.ts';

export interface Config {
  /** The provider and model to use, such as "anthropic/claude-opus-5-6". */
  model?: string;
  /** The name of the person using the terminal, so that "me" means something. */
  user?: string;
  timeZone: string;
  databasePath: string;
  /** When this is missing, projects are kept in the local database. */
  trello?: TrelloOptions;
  googleCalendar?: GoogleCalendarOptions;
}

/** Settings for the chat bot. The other commands work without them. */
export interface BotConfig {
  /** The IDs of the people the bot works for. "*" stands for everyone. */
  users: string[];
  slack?: { appToken: string; botToken: string };
  discord?: { botToken: string };
}

type Env = Record<string, string | undefined>;

const homeFolder = (env: Env) => env.JARVIS_HOME?.trim() || join(homedir(), '.jarvis');

export const settingsFile = (env: Env = process.env) => join(homeFolder(env), '.env');

/**
 * Adds the settings in ~/.jarvis/.env to the environment. Variables that are
 * already set win.
 *
 * A .env file in the current folder is ignored on purpose. It usually belongs
 * to some other project, and its API keys should not be used here.
 */
export function loadSettingsFile(): void {
  try {
    process.loadEnvFile(settingsFile());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function reader(env: Env) {
  const read = (name: string) => env[name]?.trim() || undefined;

  /** Settings that only make sense together. */
  const readAll = <Name extends string>(...names: Name[]) => {
    const values = names.map((name) => [name, read(name)] as const);
    const missing = values.filter(([, value]) => !value).map(([name]) => name);
    if (missing.length > 0)
      throw new UserError(`These settings are missing: ${missing.join(', ')}.`);
    return Object.fromEntries(values) as Record<Name, string>;
  };

  return { read, readAll };
}

export function readConfig(env: Env = process.env): Config {
  const { read, readAll } = reader(env);
  const config: Config = {
    model: read('JARVIS_MODEL'),
    user: read('JARVIS_USER'),
    timeZone: read('JARVIS_TIME_ZONE') ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    databasePath: join(homeFolder(env), 'jarvis.db'),
  };

  try {
    new Intl.DateTimeFormat('en', { timeZone: config.timeZone });
  } catch {
    throw new UserError(
      `JARVIS_TIME_ZONE is "${config.timeZone}". Use a name such as "Europe/London".`,
    );
  }

  const backend = read('JARVIS_BACKEND') ?? 'local';
  if (backend === 'trello') {
    const trello = readAll('TRELLO_API_KEY', 'TRELLO_API_TOKEN');
    config.trello = { apiKey: trello.TRELLO_API_KEY, apiToken: trello.TRELLO_API_TOKEN };
  } else if (backend !== 'local') {
    throw new UserError(`JARVIS_BACKEND is "${backend}". Use "local" or "trello".`);
  }

  if (read('GOOGLE_CALENDAR_ID')) {
    const google = readAll(
      'GOOGLE_CALENDAR_ID',
      'GOOGLE_SERVICE_ACCOUNT_EMAIL',
      'GOOGLE_PRIVATE_KEY',
    );
    config.googleCalendar = {
      calendarId: google.GOOGLE_CALENDAR_ID,
      serviceAccountEmail: google.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      privateKey: google.GOOGLE_PRIVATE_KEY,
    };
  }

  return config;
}

export function readBotConfig(env: Env = process.env): BotConfig {
  const { read, readAll } = reader(env);
  const users = (read('JARVIS_BOT_USERS') ?? '').split(',').map((user) => user.trim());
  const config: BotConfig = { users: users.filter(Boolean) };

  if (read('SLACK_APP_TOKEN') || read('SLACK_BOT_TOKEN')) {
    const slack = readAll('SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN');
    config.slack = { appToken: slack.SLACK_APP_TOKEN, botToken: slack.SLACK_BOT_TOKEN };
  }
  const discordToken = read('DISCORD_BOT_TOKEN');
  if (discordToken) config.discord = { botToken: discordToken };

  if (!config.slack && !config.discord) {
    throw new UserError(
      'Connect the bot to Slack or Discord first, as the README explains. It needs ' +
        `SLACK_APP_TOKEN and SLACK_BOT_TOKEN, or DISCORD_BOT_TOKEN, in ${settingsFile(env)}`,
    );
  }
  return config;
}
