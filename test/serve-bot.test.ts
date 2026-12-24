import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgent } from '../src/agent/agent.ts';
import { UserError } from '../src/core/errors.ts';
import { serveBot } from '../src/interfaces/serve-bot.ts';
import { scriptedModel } from './scripted-model.ts';

describe('connecting to Slack', () => {
  /** What the stand-in for Slack says is wrong, by the last part of the address. */
  let problems: Record<string, string>;
  let slack: Server;

  beforeEach(async () => {
    problems = {};
    slack = createServer((request, response) => {
      const error = problems[request.url?.split('/').at(-1) ?? ''];
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(error ? { ok: false, error } : { ok: true }));
    });
    await once(slack.listen(0, '127.0.0.1'), 'listening');
    const { port } = slack.address() as AddressInfo;
    vi.stubEnv('SLACK_API_URL', `http://127.0.0.1:${port}/`);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    slack.closeAllConnections();
    slack.close();
  });

  const timeZone = 'Asia/Karachi';
  const connect = () =>
    serveBot({
      slack: { appToken: 'xapp', botToken: 'xoxb' },
      users: ['U1'],
      agent: createAgent({ model: scriptedModel(), tools: [], timeZone, place: 'team chat' }),
      timeZone,
    });

  it.each([
    ['auth.test', 'invalid_auth', 'SLACK_BOT_TOKEN'],
    // Slack's own client would try these two again forever.
    ['apps.connections.open', 'missing_scope', 'SLACK_APP_TOKEN'],
    ['apps.connections.open', 'not_allowed_token_type', 'SLACK_APP_TOKEN'],
  ])('says which token is wrong if %s fails with %s', async (method, reason, setting) => {
    problems[method] = reason;
    await expect(connect()).rejects.toThrow(
      new UserError(`Slack did not accept ${setting} (${reason}).`),
    );
  });
});
