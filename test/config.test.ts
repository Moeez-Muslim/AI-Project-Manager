import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { readBotConfig, readConfig } from '../src/config.ts';

describe('readConfig', () => {
  it('needs no settings at all', () => {
    expect(readConfig({})).toEqual({
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      databasePath: join(homedir(), '.jarvis', 'jarvis.db'),
    });
  });

  it('reads the settings', () => {
    const config = readConfig({
      JARVIS_MODEL: 'openai/some-model',
      JARVIS_USER: ' Aisha Khan ',
      JARVIS_TIME_ZONE: 'Asia/Karachi',
      JARVIS_HOME: '/data',
      JARVIS_BACKEND: 'trello',
      TRELLO_API_KEY: 'key',
      TRELLO_API_TOKEN: 'token',
      GOOGLE_CALENDAR_ID: 'calendar',
      GOOGLE_SERVICE_ACCOUNT_EMAIL: 'email',
      GOOGLE_PRIVATE_KEY: 'pem',
    });
    expect(config).toEqual({
      model: 'openai/some-model',
      user: 'Aisha Khan',
      timeZone: 'Asia/Karachi',
      databasePath: join('/data', 'jarvis.db'),
      trello: { apiKey: 'key', apiToken: 'token' },
      googleCalendar: { calendarId: 'calendar', serviceAccountEmail: 'email', privateKey: 'pem' },
    });
  });

  it('ignores Trello keys until Trello is chosen', () => {
    expect(readConfig({ TRELLO_API_KEY: 'key' }).trello).toBeUndefined();
  });

  it.each([
    [{ JARVIS_BACKEND: 'trello', TRELLO_API_KEY: 'key' }, 'missing: TRELLO_API_TOKEN.'],
    [{ GOOGLE_CALENDAR_ID: 'x' }, 'GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY.'],
    [{ JARVIS_BACKEND: 'jira' }, 'Use "local" or "trello"'],
    [{ JARVIS_TIME_ZONE: 'Karachi' }, 'Use a name such as "Europe/London"'],
  ])('explains what is wrong with %j', (env, message) => {
    expect(() => readConfig(env)).toThrow(message);
  });

  it('works with the example file as it is', () => {
    const example = parseEnv(readFileSync(join(import.meta.dirname, '../.env.example'), 'utf8'));
    expect(readConfig(example).model).toMatch(/^\w+\/.+/);
  });
});

describe('readBotConfig', () => {
  const slack = { SLACK_APP_TOKEN: 'xapp', SLACK_BOT_TOKEN: 'xoxb' };

  it('reads who may use the bot, and where it runs', () => {
    const env = {
      ...slack,
      DISCORD_BOT_TOKEN: 'token',
      JARVIS_BOT_USERS: 'U1, 100000000000000001,',
    };
    expect(readBotConfig(env)).toEqual({
      users: ['U1', '100000000000000001'],
      slack: { appToken: 'xapp', botToken: 'xoxb' },
      discord: { botToken: 'token' },
    });
  });

  it('lets nobody in unless told to', () => {
    expect(readBotConfig(slack).users).toEqual([]);
  });

  it.each([
    [{}, 'Connect the bot to Slack or Discord first'],
    [{ SLACK_BOT_TOKEN: 'xoxb' }, 'missing: SLACK_APP_TOKEN.'],
  ])('explains what is wrong with %j', (env, message) => {
    expect(() => readBotConfig(env)).toThrow(message);
  });

  it('does not get in the way of the other commands', () => {
    expect(() => readConfig({ SLACK_BOT_TOKEN: 'for some other app' })).not.toThrow();
  });
});
