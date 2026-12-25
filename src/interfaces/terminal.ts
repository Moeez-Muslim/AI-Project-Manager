import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { styleText } from 'node:util';
import type { AnswerPart, Conversation } from '../agent/conversation.ts';
import { UserError } from '../core/errors.ts';

export interface Terminal {
  input: Readable;
  output: Writable & { columns?: number };
  /** For progress and problems, so that an answer can be saved to a file on its own. */
  notes: Writable & { isTTY?: boolean };
}

const TERMINAL: Terminal = {
  input: process.stdin,
  output: process.stdout,
  notes: process.stderr,
};

/** Lines that arrive this close together were pasted, not typed. */
const PASTE_GAP_MS = 30;

/** Chats until the person leaves. */
export async function chat(
  conversation: Conversation,
  from?: string,
  terminal = TERMINAL,
): Promise<void> {
  const { input, output, notes } = terminal;
  const lines = createInterface({ input, output, prompt: '> ' });
  let open = true;
  let answering: AbortController | undefined;
  lines.on('SIGINT', () => (answering ? answering.abort() : lines.close()));
  lines.on('close', () => {
    open = false;
    // Leaves the line that the prompt is on. An answer ends its line itself.
    if (!answering) output.write('\n');
  });

  output.write('What are you working on? Press Ctrl+C to stop an answer, or to leave.\n\n');
  lines.prompt();
  for await (const message of readMessages(lines)) {
    if (message) {
      answering = new AbortController();
      output.write('\n');
      try {
        await printAnswer(conversation.send(message, { from, signal: answering.signal }), terminal);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        notes.write(`${error.message}\n`);
      }
      answering = undefined;
      output.write('\n');
    }
    if (open) lines.prompt();
  }
}

/** Joins lines that were pasted together into one message. */
async function* readMessages(lines: Interface): AsyncGenerator<string> {
  let arrived = 0;
  let read = 0;
  let message = '';
  lines.on('line', () => {
    arrived += 1;
  });
  for await (const line of lines) {
    read += 1;
    message += `${line}\n`;
    await sleep(PASTE_GAP_MS);
    // The last line of a paste stays on the prompt until the person presses Enter.
    if (arrived > read || lines.line) continue;
    yield message.trim();
    message = '';
  }
  if (message) yield message.trim();
}

/** Shows an answer while it is being written, and the tools it uses. */
export async function printAnswer(
  answer: AsyncIterable<AnswerPart>,
  { output, notes }: Pick<Terminal, 'output' | 'notes'> = TERMINAL,
): Promise<void> {
  const dim = (text: string) => styleText('dim', text, { stream: notes });
  const showWaiting = () => notes.isTTY && notes.write(dim('Thinking…'));
  const hideWaiting = () => notes.isTTY && notes.write('\r\x1b[K');

  const lines = breakLines(output);
  let writing = false;
  let tool = '';
  let times = 0;
  const endText = () => (writing ? lines.end() : hideWaiting());

  showWaiting();
  try {
    for await (const part of answer) {
      if (part.type === 'tool') {
        endText();
        writing = false;
        times = part.title === tool ? times + 1 : 1;
        tool = part.title;
        // One line with a count takes the place of a long row of the same line.
        const count = notes.isTTY && times > 1 ? ` × ${times}` : '';
        notes.write(`${count && '\x1b[A\x1b[K'}${dim(`· ${tool}${count}\n`)}`);
        showWaiting();
        continue;
      }
      const text = removeControlCharacters(writing ? part.text : part.text.trimStart());
      if (!text) continue;
      if (!writing) hideWaiting();
      writing = true;
      tool = '';
      lines.write(text);
    }
  } finally {
    endText();
  }
}

/** Emoji, Chinese, Japanese and Korean: two columns each, and lines can break between them. */
const WIDE = String.raw`\p{Emoji_Presentation}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3001-\u303f\uff01-\uff60`;
const PIECES = new RegExp(String.raw`(\n)|([^\S\n]+)|([${WIDE}])|[^\s${WIDE}]+`, 'gu');

/**
 * Breaks long lines between words. A terminal on its own breaks them wherever
 * they reach its edge. Text that goes to a file stays as it is.
 */
function breakLines(output: Terminal['output']) {
  let column = 0;
  let gap = '';
  let word = '';
  let width = 0;

  const startLine = () => {
    column = 0;
    gap = '';
    return '\n';
  };

  /** Only works for a whole word, so each one waits for what comes after it. */
  const placeWord = (edge: number) => {
    if (!word) return '';
    const isFull = column > 0 && column + gap.length + width > edge;
    const placed = (isFull ? startLine() : gap) + word;
    // The terminal still breaks what is longer than a line, such as a link.
    column = ((column + gap.length + width - 1) % edge) + 1;
    gap = '';
    word = '';
    width = 0;
    return placed;
  };

  return {
    write(text: string) {
      const edge = output.columns;
      if (!edge) {
        output.write(text);
        return;
      }
      let ready = '';
      for (const [piece, newline, space, wide] of text.matchAll(PIECES)) {
        if (newline || space || wide) ready += placeWord(edge);
        if (newline) {
          ready += startLine();
        } else if (space) {
          gap += space;
        } else {
          word += piece;
          width += wide ? 2 : piece.length;
          if (wide) ready += placeWord(edge);
        }
      }
      output.write(ready);
    },
    end() {
      output.write(placeWord(output.columns ?? 0) + startLine());
    },
  };
}

/** Text from a shared board could contain codes that take over the terminal. */
const removeControlCharacters = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, '');
