import { describe, expect, it } from 'vitest';
import { actionItemsCommand } from '../src/commands/action-items.js';
import { main } from '../src/main.js';

const base = { postmortem_id: 1, status: 'open', created_at: '2026-05-01T00:00:00.000Z', updated_at: '2026-05-01T00:00:00.000Z', completed_at: null, service_id: 1, service_name: 'Billing' };
const late = { ...base, id: 4, title: 'Add alert', owner_email: 'a@x.io', due_date: '2026-05-02', incident_id: 12, overdue: true };
const soon = { ...base, id: 9, title: 'Write runbook', owner_email: 'b@x.io', due_date: '2026-06-30', incident_id: 7, overdue: false };

function setup(rows: unknown[] = [late, soon], status = 200) {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url.replace('http://api', ''));
    return new Response(JSON.stringify(status === 200 ? rows : { error: 'boom' }), { status });
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main([...argv, '--url', 'http://api', '--tz', 'UTC'], {}, { commands: [actionItemsCommand], fetch: f, out: (s) => (out += s), err: (s) => (err += s) });
    return { code, out, err };
  };
  return { run, calls };
}

describe('action-items', () => {
  it('always asks for open items only', async () => {
    const { run, calls } = setup();
    expect((await run('action-items')).code).toBe(0);
    expect(calls).toEqual(['/action-items?status=open']);
  });

  it('--overdue sends overdue=true', async () => {
    const { run, calls } = setup();
    await run('action-items', '--overdue');
    expect(calls).toEqual(['/action-items?status=open&overdue=true']);
  });

  it('--owner is url-encoded and trimmed', async () => {
    const { run, calls } = setup();
    await run('action-items', '--owner', ' a@x.io ');
    expect(calls).toEqual(['/action-items?status=open&owner=a%40x.io']);
  });

  it('combines --overdue and --owner', async () => {
    const { run, calls } = setup();
    await run('action-items', '--overdue', '--owner', 'a@x.io');
    expect(calls).toEqual(['/action-items?status=open&overdue=true&owner=a%40x.io']);
  });

  it('--json prints the API rows, [] when empty', async () => {
    expect(JSON.parse((await setup().run('action-items', '--json')).out)).toEqual([late, soon]);
    expect((await setup([]).run('action-items', '--json')).out).toBe('[]\n');
  });

  it('prints an aligned table with an overdue marker', async () => {
    const { out } = await setup().run('action-items');
    expect(out.split('\n')).toEqual([
      'ID  DUE         OVERDUE  OWNER   INCIDENT  SERVICE  TITLE',
      '4   2026-05-02  OVERDUE  a@x.io  #12       Billing  Add alert',
      '9   2026-06-30           b@x.io  #7        Billing  Write runbook',
      '',
    ]);
  });

  it('prints an empty-state message', async () => {
    expect((await setup([]).run('action-items')).out).toBe('no open action items\n');
    expect((await setup([]).run('action-items', '--owner', 'a@x.io', '--overdue')).out).toBe('no open action items for a@x.io (overdue)\n');
  });

  it('rejects a blank --owner without a request', async () => {
    const { run, calls } = setup();
    const r = await run('action-items', '--owner', '  ');
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage: tidepool action-items');
    expect(calls).toEqual([]);
  });

  it('rejects a positional argument', async () => {
    const { run, calls } = setup();
    expect((await run('action-items', 'extra')).code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('exits 1 on an API error', async () => {
    const r = await setup([], 500).run('action-items');
    expect(r.code).toBe(1);
    expect(r.err).toContain('error');
  });
});
