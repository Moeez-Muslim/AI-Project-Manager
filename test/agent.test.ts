import { beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '../src/agent/agent.ts';
import { instructions, stampMessage } from '../src/agent/instructions.ts';
import { loadModel } from '../src/agent/model.ts';
import { LocalBackend } from '../src/backends/local.ts';
import { createTools } from '../src/tools/index.ts';
import { type Step, scriptedModel } from './scripted-model.ts';

const timeZone = 'Asia/Karachi';

describe('createAgent', () => {
  let backend: LocalBackend;

  beforeEach(() => {
    backend = new LocalBackend(':memory:');
  });

  const start = (...steps: Step[]) => {
    const model = scriptedModel(...steps);
    const tools = createTools({ backend, timeZone });
    const agent = createAgent({ model, tools, timeZone, place: 'terminal' });
    return { model, agent };
  };

  it('carries out a request in several steps', async () => {
    const { model, agent } = start(
      [{ tool: 'create_project', input: { name: 'Website' } }],
      [
        {
          tool: 'create_tasks',
          input: { project: 'Website', tasks: [{ title: 'Write copy' }, { title: 'Pick a host' }] },
        },
      ],
      'I set up Website with two tasks.',
    );
    const result = await agent.generate({ prompt: 'Plan a website' });

    expect(result.text).toBe('I set up Website with two tasks.');
    const tasks = await backend.listTasks('1');
    expect(tasks.map((task) => task.title)).toEqual(['Write copy', 'Pick a host']);
    expect(JSON.stringify(model.doGenerateCalls[2]?.prompt)).toContain('Pick a host');
  });

  it('leaves optional fields optional', async () => {
    const { model, agent } = start('Hello.');
    await agent.generate({ prompt: 'Hi' });
    const tools = model.doGenerateCalls[0]?.tools ?? [];
    expect(tools.length).toBeGreaterThan(0);
    // Leaving this out is not enough: OpenAI then tries to turn it on.
    for (const tool of tools) expect(tool).toMatchObject({ strict: false });
  });

  it('shows the model its mistakes so that it can correct them', async () => {
    await backend.createProject('Website');
    const { model, agent } = start(
      [{ tool: 'view_project', input: { project: 'Web site 2' } }],
      [{ tool: 'view_project', input: { project: 'Website' } }],
      'It is empty.',
    );
    expect((await agent.generate({ prompt: 'Show me the site' })).text).toBe('It is empty.');
    expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
      'No project called \\"Web site 2\\". Available: \\"Website\\".',
    );
  });

  it('survives input that does not fit the tool', async () => {
    const { model, agent } = start(
      [{ tool: 'create_tasks', input: { project: 'Website', tasks: 'Write copy' } }],
      'Sorry, I could not do that.',
    );
    await agent.generate({ prompt: 'Add a task' });
    expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain('expected array');
  });

  it('asks Claude to cache what is sent at every step', async () => {
    const { model, agent } = start('Hello');
    await agent.generate({ prompt: 'Hi' });
    expect(model.doGenerateCalls[0]?.providerOptions).toMatchObject({
      anthropic: { cacheControl: { type: 'ephemeral' } },
    });
  });
});

describe('instructions', () => {
  it('never change during a conversation, so they hold no date', () => {
    expect(instructions(timeZone, 'terminal')).toContain('Asia/Karachi');
    expect(instructions(timeZone, 'terminal')).not.toMatch(/\d{4}/);
  });

  it('ask for plain text only where Markdown is not shown', () => {
    expect(instructions(timeZone, 'terminal')).toMatch(/\n- Write plain text\..+$/);
    expect(instructions(timeZone, 'team chat')).not.toContain('plain text');
  });
});

describe('stampMessage', () => {
  const at = new Date('2026-12-25T20:30:00Z');

  it('says when a message was sent, in local time', () => {
    expect(stampMessage('Hi', { at, timeZone })).toBe('[Saturday 2026-12-26 01:30] Hi');
  });

  it('says who sent it, if known', () => {
    expect(stampMessage('Hi', { at, timeZone, from: 'Aisha Khan' })).toBe(
      '[Saturday 2026-12-26 01:30, Aisha Khan] Hi',
    );
  });
});

describe('loadModel', () => {
  it.each([
    ['anthropic/some-model', { ANTHROPIC_API_KEY: 'x' }, 'anthropic', 'some-model'],
    ['openai/some-model', { OPENAI_API_KEY: 'x' }, 'openai', 'some-model'],
    ['google/some-model', { GOOGLE_GENERATIVE_AI_API_KEY: 'x' }, 'google', 'some-model'],
    ['ollama/qwen3:8b', {}, 'ollama', 'qwen3:8b'],
    [
      'openai-compatible/meta-llama/llama-4',
      { OPENAI_COMPATIBLE_BASE_URL: 'https://example.com/v1' },
      'openai-compatible',
      'meta-llama/llama-4',
    ],
  ])('loads %s', async (name, env, provider, modelId) => {
    const model = await loadModel(name, env);
    expect(model).toMatchObject({ modelId, provider: expect.stringContaining(provider) });
  });

  it.each([
    [undefined, 'Choose a model first'],
    ['claude-opus-5-6', 'Use provider/model'],
    ['anthropic/', 'Use provider/model'],
    ['acme/model', 'one of: anthropic, openai, google, ollama, openai-compatible'],
    ['anthropic/some-model', 'set ANTHROPIC_API_KEY in'],
    ['openai-compatible/some-model', 'set OPENAI_COMPATIBLE_BASE_URL in'],
  ])('explains what is wrong with %s', async (name, message) => {
    await expect(loadModel(name, {})).rejects.toThrow(message);
  });
});
