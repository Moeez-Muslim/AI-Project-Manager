import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };

const CLI = join(import.meta.dirname, '../src/cli.ts');

let home: string;
let env: Record<string, string>;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'jarvis-test-'));
  env = { PATH: process.env.PATH ?? '', JARVIS_HOME: home, JARVIS_TIME_ZONE: 'Asia/Karachi' };
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const jarvis = (...args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env }, (error, stdout, stderr) => {
      resolve({ code: Number(error?.code ?? 0), stdout, stderr });
    });
  });

describe('jarvis', () => {
  it('shows its help and version', async () => {
    expect((await jarvis('--help')).stdout).toContain('jarvis ask <question>');
    expect((await jarvis('--version')).stdout).toBe(`${packageJson.version}\n`);
  });

  it.each([
    [['dance'], 'There is no "dance" command.'],
    [['--dance'], "Unknown option '--dance'"],
    [['ask'], 'Add a question'],
    [['ask', 'hello'], 'JARVIS_MODEL=anthropic/claude-opus-5-6'],
    [['bot'], 'Connect the bot to Slack or Discord first'],
  ])('explains what is wrong with %j', async (args, message) => {
    const { code, stdout, stderr } = await jarvis(...args);
    expect({ code, stdout }).toEqual({ code: 1, stdout: '' });
    expect(stderr).toContain(message);
    expect(stderr).not.toContain('    at ');
  });
});

describe('jarvis mcp', () => {
  it('gives an app the tools, without needing a model', async () => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI, 'mcp'],
        env: { ...env, JARVIS_USER: 'Aisha Khan' },
        stderr: 'ignore',
      }),
    );
    const call = async (name: string, input: Record<string, unknown>) => {
      const { content, isError = false } = await client.callTool({ name, arguments: input });
      const [first] = content;
      return { isError, text: first?.type === 'text' ? first.text : '' };
    };

    try {
      expect(client.getInstructions()).toContain('"Me" and "my" mean Aisha Khan.');

      const { tools } = await client.listTools();
      const hints = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));
      expect(hints.view_project).toEqual({ readOnlyHint: true });
      expect(hints.create_tasks).toEqual({ readOnlyHint: false, destructiveHint: false });
      expect(hints.update_task).toEqual({ readOnlyHint: false, destructiveHint: true });

      expect((await call('create_project', { name: 'Website' })).isError).toBe(false);
      const tasks = [{ title: 'Write copy', due: '2030-01-05' }];
      expect((await call('create_tasks', { project: 'website', tasks })).isError).toBe(false);
      const project = JSON.parse((await call('view_project', { project: 'Website' })).text);
      expect(project.now).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
      expect(JSON.stringify(project)).toContain('"due":"2030-01-05 23:59"');

      expect(await call('view_project', { project: 'Shop' })).toEqual({
        isError: true,
        text: 'No project called "Shop". Available: "Website".',
      });
    } finally {
      await client.close();
    }
  });

  it('still works with apps that use the older protocol', async () => {
    const server = spawn(process.execPath, [CLI, 'mcp'], {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const params = {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'older app', version: '1.0.0' },
    };
    server.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params })}\n`,
    );
    for await (const line of createInterface({ input: server.stdout })) {
      expect(JSON.parse(line)).toMatchObject({
        id: 1,
        result: { protocolVersion: '2025-06-18', serverInfo: { name: 'jarvis' } },
      });
      server.stdin.end();
    }
    expect(server.exitCode ?? (await new Promise((resolve) => server.on('exit', resolve)))).toBe(0);
  });
});
