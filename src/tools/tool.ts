import type { z } from 'zod';

/**
 * Something Jarvis can do. Every interface offers the same tools, so a new one
 * only has to be written once.
 *
 * A tool reports a problem by throwing. The model sees the message, so a
 * UserError should say what to do instead.
 */
export interface Tool<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  /** A short label for people, shown by MCP clients. */
  title: string;
  /** Tells the model when and how to use the tool. */
  description: string;
  input: Input;
  /** Whether it only reads, only adds, or changes what is already there. */
  effect: 'read' | 'add' | 'change';
  run(input: z.infer<Input>): Promise<object>;
}

/** Gives `run` the type of its input. */
export const defineTool = <Input extends z.ZodObject>(tool: Tool<Input>): Tool => tool;
