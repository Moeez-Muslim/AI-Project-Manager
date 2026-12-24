#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Place } from './agent/instructions.ts';
import { LocalBackend } from './backends/local.ts';
import { TrelloBackend } from './backends/trello.ts';
import { GoogleCalendar } from './calendars/google.ts';
import { type Config, loadSettingsFile, readBotConfig, readConfig } from './config.ts';
import { UserError } from './core/errors.ts';
import { createTools, type Tool } from './tools/index.ts';

const HELP = `Jarvis is a project manager you can talk to.

  jarvis                   Chat in the terminal
  jarvis ask <question>    Ask one thing, and leave
  jarvis mcp               Give an AI app, such as Claude or Cursor, your projects
  jarvis bot               Answer your team in Slack and Discord

Settings come from the environment and from ~/.jarvis/.env.
More at https://github.com/Moeez-Muslim/AI-Project-Manager`;

function connectTools({ trello, databasePath, googleCalendar, timeZone }: Config): Tool[] {
  return createTools({
    backend: trello ? new TrelloBackend(trello) : new LocalBackend(databasePath),
    calendar: googleCalendar && new GoogleCalendar(googleCalendar),
    timeZone,
  });
}

/** The packages that talk to models take a while to load, so only load them when needed. */
async function loadAgent(config: Config, place: Place) {
  const { createAgent } = await import('./agent/agent.ts');
  const { loadModel } = await import('./agent/model.ts');
  const model = await loadModel(config.model);
  return createAgent({ model, tools: connectTools(config), timeZone: config.timeZone, place });
}

async function startConversation(config: Config) {
  const { Conversation } = await import('./agent/conversation.ts');
  return new Conversation(await loadAgent(config, 'terminal'), config.timeZone);
}

function readVersion(): string {
  const file = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return JSON.parse(file).version;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (values.version) {
    console.log(readVersion());
    return;
  }

  loadSettingsFile();
  const config = readConfig();
  const [command = 'chat', ...rest] = positionals;
  switch (command) {
    case 'chat': {
      const { chat } = await import('./interfaces/terminal.ts');
      await chat(await startConversation(config), config.user);
      return;
    }
    case 'ask': {
      const question = rest.join(' ');
      if (!question) throw new UserError('Add a question, such as: jarvis ask "What is overdue?"');
      const { printAnswer } = await import('./interfaces/terminal.ts');
      const conversation = await startConversation(config);
      await printAnswer(conversation.send(question, { from: config.user }));
      return;
    }
    case 'mcp': {
      const { serveMcp } = await import('./interfaces/mcp.ts');
      const { timeZone, user } = config;
      serveMcp({ tools: connectTools(config), timeZone, user, version: readVersion() });
      return;
    }
    case 'bot': {
      const botConfig = readBotConfig();
      const agent = await loadAgent(config, 'team chat');
      const { serveBot } = await import('./interfaces/serve-bot.ts');
      await serveBot({ ...botConfig, agent, timeZone: config.timeZone });
      return;
    }
    default:
      throw new UserError(`There is no "${command}" command. See jarvis --help.`);
  }
}

try {
  await main();
} catch (error) {
  const expected =
    error instanceof UserError ||
    (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS');
  console.error(expected ? (error as Error).message : error);
  process.exitCode = 1;
}
