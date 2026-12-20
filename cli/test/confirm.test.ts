import { describe, expect, it } from 'vitest';
import { readConfirmation } from '../src/confirm.js';
import type { Context } from '../src/commands.js';

function ctxWith(chunks: Array<string | Uint8Array>): Context {
  const stdin = Object.assign(
    (async function* () {
      for (const c of chunks) yield c;
    })(),
    { isTTY: false },
  );
  return { stdin } as unknown as Context;
}

const enc = (s: string) => new TextEncoder().encode(s);

describe('readConfirmation', () => {
  it.each([['y\n'], ['yes\n'], ['Y\n'], ['YES\n'], ['Yes\n'], [' yes \n'], ['\ty\r\n']])('confirms %j', async (input) => {
    expect(await readConfirmation(ctxWith([enc(input)]))).toBe(true);
  });

  it('confirms string chunks', async () => {
    expect(await readConfirmation(ctxWith(['yes\n']))).toBe(true);
  });

  it.each([['n\n'], ['no\n'], ['yep\n'], ['ye\n'], ['\n'], ['  \n']])('declines %j', async (input) => {
    expect(await readConfirmation(ctxWith([enc(input)]))).toBe(false);
  });

  it('declines empty input', async () => {
    expect(await readConfirmation(ctxWith([]))).toBe(false);
  });

  it('reads a final line with no newline at EOF', async () => {
    expect(await readConfirmation(ctxWith([enc('yes')]))).toBe(true);
    expect(await readConfirmation(ctxWith([enc('no')]))).toBe(false);
  });

  it('joins input split across chunks', async () => {
    expect(await readConfirmation(ctxWith([enc('y'), enc('e'), enc('s\n')]))).toBe(true);
    expect(await readConfirmation(ctxWith([enc('ye'), enc('s'), enc('\n')]))).toBe(true);
  });

  it('only counts the first line', async () => {
    expect(await readConfirmation(ctxWith([enc('n\ny\n')]))).toBe(false);
    expect(await readConfirmation(ctxWith([enc('y\nn\n')]))).toBe(true);
    expect(await readConfirmation(ctxWith([enc('\nyes\n')]))).toBe(false);
  });
});
