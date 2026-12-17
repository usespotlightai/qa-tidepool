import type { Context } from './commands.js';

/** Reads one line from stdin; only "y" or "yes" (any case) confirms, anything else (including EOF) is a no. */
export async function readConfirmation(ctx: Context): Promise<boolean> {
  const decoder = new TextDecoder();
  let line = '';
  for await (const chunk of ctx.stdin) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    line += text;
    const newlineIndex = line.indexOf('\n');
    if (newlineIndex !== -1) {
      line = line.substring(0, newlineIndex);
      break;
    }
  }
  const response = line.trim().toLowerCase();
  return response === 'y' || response === 'yes';
}
