# Contributing

Bug reports and ideas are welcome as [issues](https://github.com/Moeez-Muslim/AI-Project-Manager/issues). For anything larger than a small fix, please open one before you start, so that nobody works on something that won't fit.

## Set up

```sh
git clone https://github.com/Moeez-Muslim/AI-Project-Manager.git
cd AI-Project-Manager
npm install
cp .env.example .env
```

In `.env`, choose a model and set `JARVIS_HOME=.` to keep test projects in this folder, away from your own. Then:

- `npm start` runs Jarvis from the source. There is nothing to build. Add a command after `--`, such as `npm start -- mcp`.
- `npm run check` checks the style and the types, and runs the tests. It needs no keys or accounts.
- `npm run format` corrects the style where it can.

## How the code is laid out

| Folder in `src/` | What is in it |
| --- | --- |
| `core/` | What projects, lists and tasks are, and how names and dates are read |
| `backends/` | Where projects are kept: the local database, or Trello |
| `calendars/` | Google Calendar |
| `tools/` | What a model can do, such as `create_tasks` |
| `agent/` | The model, its instructions, and a conversation with it |
| `interfaces/` | The terminal chat, the MCP server, and the Slack and Discord bot |

A few rules hold it together:

- **Models make mistakes, so the tools check.** A tool never guesses which project or person is meant. If a name doesn't match, or a date can't be read, it says what would work, and the model corrects itself.
- **Nothing can be deleted.** Archiving is the most that a tool can do, and it can be undone.
- **Backends only know IDs.** Finding things by name, reading dates and explaining mistakes happens in the tools, so that every backend behaves the same.
- **Throw a `UserError` for what someone can fix,** such as a wrong name or a missing setting. People and models see its message as it is, so let it say what to do.

## Connect another tool

To keep projects in Linear, GitHub Issues or something else:

1. Implement `Backend` from [`src/core/types.ts`](src/core/types.ts) in a new file in `src/backends/`.
2. Run it through `testBackend` from [`test/backend-contract.ts`](test/backend-contract.ts), which checks everything a backend has to do. [`test/trello.test.ts`](test/trello.test.ts) shows how, with a small stand-in for the service.
3. Read its settings in `src/config.ts`, explain them in `.env.example`, and choose it in `connectTools` in `src/cli.ts`.

## Add something Jarvis can do

Add a tool to `src/tools/` with `defineTool`. The terminal, the AI apps and the bot all get it from there. Its `effect` tells AI apps whether to ask for permission first.

## Pull requests

Keep each one to a single change, with a test that fails without it. The tests use stand-ins for Slack, Discord, Trello and Google. If you change how Jarvis works with one of those, please say whether you tried it with the real one.
