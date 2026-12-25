<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/header-dark.svg">
  <img src="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/header-light.svg" alt="Jarvis, the project manager you talk to. “Aisha writes the launch texts by Friday” becomes a task. Who: Aisha Khan. What: Write the launch texts. When: Friday, January 8.">
</picture>
</p>

Jarvis is an open source project manager that you talk to. Tell it what has to happen, and it keeps your projects, tasks and due dates in order.

<p>
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/terminal.svg#still">
  <img src="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/terminal.svg" alt="A chat in the terminal. Asked to plan the launch of a website, Jarvis creates a project with five tasks, and gives the first one to Aisha Khan, due Friday, January 8. Told that the texts are done, it moves that task to Done, and says that nobody has the next one yet.">
</picture>
</p>

- **Use it where you already are:** in your terminal, in Slack and Discord, or in an AI app such as Claude.
- **No account needed.** Projects are kept in a file on your computer. If you prefer Trello, Jarvis can work with your boards there instead.
- **Choose your model:** Claude, GPT, Gemini, or one that runs on your own computer.
- **It knows your calendar,** if you connect Google Calendar.
- **It can't delete anything.** What you no longer need is archived, and can be brought back.

## Get started

You need [Node.js](https://nodejs.org) 22.18 or later, and a key from a model provider or [Ollama](https://ollama.com). Node.js 22 shows a warning about SQLite each time, which you can ignore. Later versions don't.

```sh
git clone https://github.com/Moeez-Muslim/AI-Project-Manager.git
cd AI-Project-Manager
npm ci
npm link
```

The last command makes `jarvis` available everywhere on your computer. Without it, `npm start` in this folder does the same. To update later, run `git pull` and `npm ci`.

Next, make a file for your settings:

```sh
mkdir -p -m 700 ~/.jarvis
cp .env.example ~/.jarvis/.env
```

Open `~/.jarvis/.env`, choose a model and fill in its key:

```sh
JARVIS_MODEL=anthropic/claude-opus-5-6
ANTHROPIC_API_KEY=your-key
```

Now run `jarvis` and tell it what you are working on.

### Models

| Provider | `JARVIS_MODEL`, for example | Also needs |
| --- | --- | --- |
| [Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview) | `anthropic/claude-opus-5-6` | `ANTHROPIC_API_KEY` |
| [OpenAI](https://developers.openai.com/api/docs/models) | `openai/gpt-6.2-sol` | `OPENAI_API_KEY` |
| [Google](https://ai.google.dev/gemini-api/docs/models) | `google/gemini-4-neon` | `GOOGLE_GENERATIVE_AI_API_KEY` |
| [Ollama](https://ollama.com/search?c=tools), on your computer | `ollama/qwen4` | Nothing |
| Others with an API like OpenAI's, such as OpenRouter, LM Studio and vLLM | `openai-compatible/name-of-the-model` | `OPENAI_COMPATIBLE_BASE_URL`, and `OPENAI_COMPATIBLE_API_KEY` if it needs a key |

The model has to support tools, which Jarvis needs to see and change your projects.

## How it fits together

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/overview-dark.svg">
  <img src="https://raw.githubusercontent.com/Moeez-Muslim/AI-Project-Manager/main/docs/images/overview-light.svg" alt="You talk to Jarvis in your terminal, in Slack and Discord, or in Claude and other AI apps. Your work lives in a file on your computer or in Trello, and in Google Calendar if you like. You choose the model: Claude, GPT, Gemini, or one on your computer.">
</picture>
</p>

Talk to it in one of these places, or in all of them. The next sections explain how.

## In the terminal

`jarvis` starts a chat. To ask one thing and leave, add a question:

```sh
jarvis ask "What is overdue, and whose is it?"
```

Some things to try:

- "Break the new sign-up page into tasks, and put them in the App project."
- "Move the login bug to Done."
- "Give the pricing page to Bilal, due Friday at noon."
- "Which tasks does nobody have yet?"
- "Add a Review list before Done."

Set `JARVIS_USER` to your full name if you want to say "assign it to me".

## In Claude and other AI apps

Jarvis is also an [MCP](https://modelcontextprotocol.io) server, which gives your projects to an AI app. The app brings its own model, so you don't need `JARVIS_MODEL` or a key for this.

In Claude Code:

```sh
claude mcp add --scope user jarvis -- jarvis mcp
```

Most other apps have a settings file for MCP servers. In Claude Desktop, you find it under Settings > Developer > Edit Config. Add this:

```json
{
  "mcpServers": {
    "jarvis": {
      "command": "jarvis",
      "args": ["mcp"]
    }
  }
}
```

If the app can't find `jarvis`, use full paths. Run `which node` for the `command`, and make the `args` `["/path/to/AI-Project-Manager/dist/cli.js", "mcp"]`.

## In Slack and Discord

`jarvis bot` answers your team for as long as it runs. It works from any computer or server, and doesn't need a public address.

Mention Jarvis in a channel, or send it a direct message. It answers in a thread, and as long as you are the only one there with it, you don't have to mention it again.

### Slack

1. [Create an app](https://api.slack.com/apps?new_app=1) from a manifest, and paste in what is in [`slack-app.json`](slack-app.json).
2. Install the app in your workspace. Copy its bot token, which starts with `xoxb-`, to `SLACK_BOT_TOKEN`.
3. Under Basic Information > App-Level Tokens, generate a token with the `connections:write` scope. Copy it to `SLACK_APP_TOKEN`. It starts with `xapp-`.
4. Run `jarvis bot`, and invite Jarvis to a channel with `/invite @Jarvis`.

### Discord

1. Create an app in the [developer portal](https://discord.com/developers/applications).
2. On its Bot page, turn on Message Content Intent. Then reset the token, and copy it to `DISCORD_BOT_TOKEN`.
3. Run `jarvis bot`, and open the link it prints to add Jarvis to your server.

### Who it works for

Jarvis only works for the people you list. Send it a message, and it tells you your ID. Then add that to your settings and start the bot again:

```sh
JARVIS_BOT_USERS=U012AB3CDEF,123456789012345678
```

Everyone on the list can see and change **all** of your projects, and every answer uses your model credit. `JARVIS_BOT_USERS=*` lets in everyone who can write to the bot.

To answer, Jarvis reads the last 50 messages of the thread or direct messages it is in, and nothing else. It leaves out what people who aren't on the list wrote. After a restart, mention it again in older threads.

## Connect other tools

### Trello

Jarvis can work with your Trello boards instead of its own projects.

1. Create a Power-Up at [trello.com/apps/admin](https://trello.com/apps/admin). You only need it to get a key. On its Trello Auth tab, generate an API key.
2. Next to the key, follow the link to make a token.
3. Add both to your settings:

```sh
JARVIS_BACKEND=trello
TRELLO_API_KEY=your-key
TRELLO_API_TOKEN=your-token
```

The token gives access to everything in your Trello account, so keep it to yourself. Invite people to a board in Trello itself.

### Google Calendar

Jarvis can look at a calendar and add events to it. It uses a service account, which is a Google account for a program.

1. In the [Google Cloud console](https://console.cloud.google.com), create a project and [enable the Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com).
2. Under IAM & Admin > Service Accounts, create a service account. On its Keys tab, add a key of the type JSON. This downloads a file.
3. In Google Calendar, open Settings and sharing for your calendar. Share it with the email address of the service account, and allow it to make changes and see event details. Further down, under Integrate calendar, is the calendar ID.
4. Add all three to your settings, with the email address and the key as they are in the file:

```sh
GOOGLE_CALENDAR_ID=you@example.com
GOOGLE_SERVICE_ACCOUNT_EMAIL="the client_email"
GOOGLE_PRIVATE_KEY="the private_key"
```

## Your data

Projects are kept in `~/.jarvis/jarvis.db`. Copy that file to make a backup. The terminal, the AI apps and the bot can all use it at the same time.

What you write, and what Jarvis looks up to answer you, goes to the model provider you chose. With a model that runs on your own computer, it stays there. Jarvis doesn't collect anything about how you use it.

All settings are explained in [`.env.example`](.env.example). They can also be set as environment variables, which win over the file. `JARVIS_HOME` changes the folder that Jarvis uses, and only works as an environment variable.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how the code is laid out, and how to connect another tool such as Linear or GitHub Issues.

## License

[MIT](LICENSE)
