import { describe, expect, it } from 'vitest';
import { actionItemsCommand } from '../src/commands/action-items.js';
import { main } from '../src/main.js';

const base = { postmortem_id: 1, status: 'open', created_at: '2026-05-01T00:00:00.000Z', updated_at: '2026-05-01T00:00:00.000Z', completed_at: null, service_id: 1, service_name: 'Billing' };
const late = { ...base, id: 4, title: 'Add alert', owner_email: 'a@x.io', due_date: '2026-05-02', incident_id: 12, overdue: true };
const soon = { ...base, id: 9, title: 'Write runbook', owner_email: 'b@x.io', due_date: '2026-06-30', incident_id: 7, overdue: false };

function setup(rows: unknown[] = [late, soon], status = 200) {
  const calls: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push(url.replace('http://api', ''));
    inits.push(init);
    if (url.startsWith('http://api/services')) return new Response(JSON.stringify([{ id: 1, name: 'Billing' }, { id: 2, name: 'Search' }]), { status: 200 });
    return new Response(JSON.stringify(status === 200 ? rows : { error: 'boom' }), { status });
  }) as unknown as typeof fetch;
  const run = async (...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main([...argv, '--url', 'http://api', '--tz', 'UTC'], {}, { commands: [actionItemsCommand], fetch: f, out: (s) => (out += s), err: (s) => (err += s) });
    return { code, out, err };
  };
  return { run, calls, inits };
}

describe('action-items --done', () => {
  it('asks for done items', async () => {
    const { run, calls } = setup();
    expect((await run('action-items', '--done')).code).toBe(0);
    expect(calls).toEqual(['/action-items?status=done']);
  });

  it('combines with --owner and --service', async () => {
    const a = setup();
    await a.run('action-items', '--done', '--owner', 'a@x.io');
    expect(a.calls).toEqual(['/action-items?status=done&owner=a%40x.io']);
    const b = setup();
    await b.run('action-items', '--done', '--service', 'Billing');
    expect(b.calls).toEqual(['/services', '/action-items?status=done&service_id=1']);
  });

  it('rejects --overdue and the done subcommand with exit 2 and no request', async () => {
    for (const argv of [['action-items', '--done', '--overdue'], ['action-items', 'done', '5', '--done']]) {
      const { run, calls } = setup();
      expect((await run(...argv)).code).toBe(2);
      expect(calls).toEqual([]);
    }
  });

  it('prints rows with --json and says so when empty', async () => {
    const a = setup([soon]);
    expect(JSON.parse((await a.run('action-items', '--done', '--json')).out)).toEqual([soon]);
    const b = setup([]);
    expect((await b.run('action-items', '--done')).out).toBe('no completed action items\n');
    const c = setup([]);
    expect((await c.run('action-items', '--done', '--owner', 'a@x.io', '--service', 'Billing')).out).toBe('no completed action items for a@x.io in Billing\n');
  });
});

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

  it('--service resolves a name (case-insensitive) or id and sends service_id', async () => {
    for (const ref of ['billing', '1']) {
      const { run, calls } = setup();
      expect((await run('action-items', '--service', ref)).code).toBe(0);
      expect(calls).toEqual(['/services', '/action-items?status=open&service_id=1']);
    }
  });

  it('combines --service with --overdue and --owner', async () => {
    const { run, calls } = setup();
    await run('action-items', '--overdue', '--owner', 'a@x.io', '--service', 'Billing');
    expect(calls).toEqual(['/services', '/action-items?status=open&overdue=true&owner=a%40x.io&service_id=1']);
  });

  it('an unknown --service exits 1 without listing items', async () => {
    const { run, calls } = setup();
    const r = await run('action-items', '--service', 'nope');
    expect(r).toEqual({ code: 1, out: '', err: 'error: unknown service "nope"; available: Billing, Search\n' });
    expect(calls).toEqual(['/services']);
  });

  it('rejects a blank --service without a request', async () => {
    const { run, calls } = setup();
    expect((await run('action-items', '--service', ' ')).code).toBe(2);
    expect(calls).toEqual([]);
  });

  it('the empty-state message names the service', async () => {
    expect((await setup([]).run('action-items', '--service', 'Billing', '--owner', 'a@x.io', '--overdue')).out).toBe('no open action items for a@x.io in Billing (overdue)\n');
  });

  it('--team sends team, trimmed', async () => {
    for (const ref of ['Payments', ' Payments ']) {
      const { run, calls } = setup();
      expect((await run('action-items', '--team', ref)).code).toBe(0);
      expect(calls).toEqual(['/action-items?status=open&team=Payments']);
    }
  });

  it('rejects a blank or missing --team without a request', async () => {
    for (const argv of [['--team', ''], ['--team', '   '], ['--team']]) {
      const { run, calls } = setup();
      const r = await run('action-items', ...argv);
      expect(r.code).toBe(2);
      expect(r.err).toContain('usage: tidepool action-items');
      expect(calls).toEqual([]);
    }
  });

  it('a blank --team names the flag', async () => {
    expect((await setup().run('action-items', '--team', ' ')).err).toContain('--team must not be empty');
  });

  it('combines --team with --overdue, --owner, --done and --service', async () => {
    const a = setup();
    await a.run('action-items', '--team', 'Payments', '--overdue', '--owner', 'a@x.io');
    expect(a.calls).toEqual(['/action-items?status=open&overdue=true&owner=a%40x.io&team=Payments']);
    const b = setup();
    await b.run('action-items', '--done', '--team', 'Payments');
    expect(b.calls).toEqual(['/action-items?status=done&team=Payments']);
    const c = setup();
    await c.run('action-items', '--team', 'Payments', '--service', 'Billing');
    expect(c.calls).toEqual(['/services', '/action-items?status=open&service_id=1&team=Payments']);
  });

  it('the empty-state message names the team', async () => {
    expect((await setup([]).run('action-items', '--team', 'Payments')).out).toBe('no open action items in team Payments\n');
    expect((await setup([]).run('action-items', '--service', 'Billing', '--owner', 'a@x.io', '--team', 'Payments', '--overdue')).out).toBe('no open action items for a@x.io in Billing in team Payments (overdue)\n');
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

  describe('done / reopen', () => {
    const item = { id: 4, postmortem_id: 1, title: 'Add alert', owner_email: 'a@x.io', due_date: '2026-05-02', status: 'done', created_at: base.created_at, updated_at: base.updated_at, completed_at: base.updated_at };

    it('done PATCHes status=done and prints a line', async () => {
      const { run, calls, inits } = setup(item as unknown as unknown[]);
      const f = await run('action-items', 'done', '4');
      expect(f).toEqual({ code: 0, out: '#4 done — Add alert\n', err: '' });
      expect(calls).toEqual(['/action-items/4']);
      expect(inits[0]?.method).toBe('PATCH');
      expect(new Headers(inits[0]?.headers).get('content-type')).toBe('application/json');
      expect(inits[0]?.body).toBe('{"status":"done"}');
    });

    it('reopen PATCHes status=open', async () => {
      const { run, inits } = setup({ ...item, status: 'open' } as unknown as unknown[]);
      const r = await run('action-items', 'reopen', '4');
      expect(r.out).toBe('#4 reopened — Add alert\n');
      expect(inits[0]?.body).toBe('{"status":"open"}');
    });

    it('--json prints the item', async () => {
      expect(JSON.parse((await setup(item as unknown as unknown[]).run('action-items', 'done', '4', '--json')).out)).toEqual(item);
    });

    it('an unknown id exits 1 naming it', async () => {
      const f = (async () => new Response(JSON.stringify({ error: 'action item 99 not found' }), { status: 404 })) as unknown as typeof fetch;
      let out = '';
      let err = '';
      const code = await main(['action-items', 'done', '99', '--url', 'http://api'], {}, { commands: [actionItemsCommand], fetch: f, out: (s) => (out += s), err: (s) => (err += s) });
      expect(code).toBe(1);
      expect(err).toContain('action item 99 not found');
      expect(out).toBe('');
    });

    it.each([['done'], ['done', '0'], ['done', 'abc'], ['done', '1.5'], ['done', '4', '5'], ['done', '4', '--overdue'], ['reopen', '4', '--owner', 'a@x.io'], ['done', '4', '--service', 'x'], ['done', '4', '--team', 'x'], ['reopen', '4', '--team', 'x'], ['foo'], ['foo', '4']])('rejects %j without a request', async (...args) => {
      const { run, calls } = setup();
      expect((await run('action-items', ...args)).code).toBe(2);
      expect(calls).toEqual([]);
    });
  });
});
