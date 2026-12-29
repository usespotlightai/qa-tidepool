import { afterEach, describe, expect, it, vi } from 'vitest';
import { logEmailSender } from '../src/email.js';

describe('logEmailSender', () => {
  afterEach(() => vi.restoreAllMocks());

  const sendAndCapture = async (to: string) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(logEmailSender.send(to, 'hello')).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    return JSON.parse(log.mock.calls[0]![0] as string) as Record<string, unknown>;
  };

  it('masks the address, keeping the first character and the domain', async () => {
    const line = await sendAndCapture('a@b.com');
    expect(line.to).toBe('a***@b.com');
    expect(line.event).toBe('email_sent');
  });

  it('logs one JSON object', async () => {
    const line = await sendAndCapture('alice@example.com');
    expect(line).toMatchObject({ event: 'email_sent', to: 'a***@example.com', body: 'hello' });
  });

  it.each(['nobody', '@b.com', ''])('logs %j as ***', async (addr) => {
    expect((await sendAndCapture(addr)).to).toBe('***');
  });
});
