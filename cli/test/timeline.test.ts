import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import type { TimelineEntry } from '../src/types.js';

const NOW = Date.parse('2026-01-02T12:00:00Z');
const tl = (id: number, created_at: string, author: string | null, body: string, kind: TimelineEntry['kind'] = 'note'): TimelineEntry => ({
  id,
  incident_id: 12,
  kind,
  body,
  author,
  created_at,
});
const iso = (ms: number) => new Date(ms).toISOString();

function setup(o: { tl?: TimelineEntry[]; notFound?: boolean } = {}) {
  const urls: string[] = [];
  const searches: string[] = [];
  const outs: string[] = [];
  const errs: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    urls.push(u.pathname);
    searches.push(u.search);
    if (o.notFound) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    return new Response(JSON.stringify(o.tl ?? []));
  }) as typeof fetch;
  const run = (args: string[]) =>
    main(['timeline', ...args], { TIDEPOOL_URL: 'http://api' }, {
      fetch: fakeFetch,
      out: (s) => outs.push(s),
      err: (s) => errs.push(s),
      now: () => NOW,
    });
  return { run, urls, searches, out: () => outs.join(''), err: () => errs.join('') };
}

describe('timeline', () => {
  it.each(['note', 'status_change', 'escalation', 'notification'])('--kind %s is sent to the API', async (k) => {
    const t = setup({ tl: [tl(1, '2026-01-01T00:00:00Z', null, 'x', k as TimelineEntry['kind'])] });
    expect(await t.run(['12', '--kind', k])).toBe(0);
    expect(t.urls).toEqual(['/incidents/12/timeline']);
    expect(t.searches).toEqual([`?kind=${k}`]);
    expect(t.out()).toBe(`2026-01-01T00:00:00.000Z  ${k}  x\n`);
  });

  it('sends no query string without --kind', async () => {
    const t = setup();
    await t.run(['12']);
    expect(t.searches).toEqual(['']);
  });

  it.each(['bogus', 'NOTE', ''])('--kind %j is a usage error and makes no request', async (k) => {
    const t = setup();
    expect(await t.run(['12', '--kind', k])).toBe(2);
    expect(t.err()).toMatch(/invalid --kind .*allowed: note, status_change, escalation, notification/s);
    expect(t.urls).toEqual([]);
  });

  it('--kind combines with --limit and --json', async () => {
    const t = setup({ tl: [tl(1, '2026-01-02T11:00:00Z', null, 'a'), tl(2, '2026-01-02T11:30:00Z', null, 'b')] });
    expect(await t.run(['12', '--kind', 'note', '--limit', '1', '--since', '1d', '--json'])).toBe(0);
    expect(t.err()).toBe('showing first 1 of 2 entries\n');
    expect(JSON.parse(t.out())).toHaveLength(1);
  });

  it('prints entries in server order with optional author', async () => {
    const t = setup({
      tl: [
        tl(1, '2026-01-01T00:09:00Z', 'ann', 'Rolling back'),
        tl(2, '2026-01-01T00:00:00Z', null, 'triggered', 'status_change'),
      ],
    });
    expect(await t.run(['12'])).toBe(0);
    expect(t.urls).toEqual(['/incidents/12/timeline']);
    expect(t.out()).toBe(
      '2026-01-01T00:09:00.000Z  note  Rolling back (ann)\n2026-01-01T00:00:00.000Z  status_change  triggered\n',
    );
  });

  it.each([
    ['30m', 30 * 60_000],
    ['2h', 2 * 3_600_000],
    ['1d', 86_400_000],
    ['2w', 2 * 604_800_000],
  ])('--since %s includes an entry exactly at the cutoff only', async (d, ms) => {
    const t = setup({
      tl: [tl(1, iso(NOW - ms - 1), null, 'before'), tl(2, iso(NOW - ms), null, 'at'), tl(3, iso(NOW), null, 'now')],
    });
    expect(await t.run(['12', '--since', d])).toBe(0);
    expect(t.out()).toBe(`${iso(NOW - ms)}  note  at\n${iso(NOW)}  note  now\n`);
  });

  it.each(['30', '0', '0h', '1.5h', '', 'h', '2x', '1H', '01h'])('rejects --since %j', async (d) => {
    const t = setup();
    expect(await t.run(['12', '--since', d])).toBe(2);
    expect(t.err()).toContain('m, h, d or w');
    expect(t.urls).toEqual([]);
  });

  it('rejects a negative --since (--since=-1h form)', async () => {
    const t = setup();
    expect(await t.run(['12', '--since=-1h'])).toBe(2);
    expect(t.err()).toContain('m, h, d or w');
    expect(t.urls).toEqual([]);
  });

  it('rejects --since without a value', async () => {
    const t = setup();
    expect(await t.run(['12', '--since'])).toBe(2);
    expect(t.urls).toEqual([]);
  });

  it.each([[[]], [['abc']], [['0']], [['-1']], [['1.5']], [['1', '2']]])('rejects id args %j', async (args) => {
    const t = setup();
    expect(await t.run(args)).toBe(2);
    expect(t.urls).toEqual([]);
  });

  it('exits 1 with the API message on 404', async () => {
    const t = setup({ notFound: true });
    expect(await t.run(['99'])).toBe(1);
    expect(t.err()).toContain('not found');
    expect(t.out()).toBe('');
  });

  it('indents continuation lines of multi-line bodies', async () => {
    const t = setup({ tl: [tl(1, '2026-01-01T00:00:00Z', 'ann', 'one\r\ntwo\nthree')] });
    expect(await t.run(['12'])).toBe(0);
    expect(t.out()).toBe('2026-01-01T00:00:00.000Z  note  one\n    two\n    three (ann)\n');
  });

  it('prints nothing for an empty or fully filtered timeline', async () => {
    const empty = setup();
    expect(await empty.run(['12'])).toBe(0);
    expect(empty.out()).toBe('');
    const old = setup({ tl: [tl(1, '2020-01-01T00:00:00Z', null, 'old')] });
    expect(await old.run(['12', '--since', '1h'])).toBe(0);
    expect(old.out()).toBe('');
  });

  it('--limit 2 over 3 entries prints the first two and stderr notice', async () => {
    const t = setup({
      tl: [
        tl(1, iso(NOW - 2 * 60_000), null, 'entry1'),
        tl(2, iso(NOW - 1 * 60_000), null, 'entry2'),
        tl(3, iso(NOW), null, 'entry3'),
      ],
    });
    expect(await t.run(['12', '--limit', '2'])).toBe(0);
    expect(t.out()).toBe(`${iso(NOW - 2 * 60_000)}  note  entry1\n${iso(NOW - 1 * 60_000)}  note  entry2\n`);
    expect(t.err()).toBe('showing first 2 of 3 entries\n');
  });

  it('--limit equal to entry count prints everything with no notice', async () => {
    const t = setup({
      tl: [
        tl(1, iso(NOW - 1 * 60_000), null, 'entry1'),
        tl(2, iso(NOW), null, 'entry2'),
      ],
    });
    expect(await t.run(['12', '--limit', '2'])).toBe(0);
    expect(t.out()).toBe(`${iso(NOW - 1 * 60_000)}  note  entry1\n${iso(NOW)}  note  entry2\n`);
    expect(t.err()).toBe('');
  });

  it('--limit greater than entry count prints everything with no notice', async () => {
    const t = setup({
      tl: [
        tl(1, iso(NOW - 1 * 60_000), null, 'entry1'),
        tl(2, iso(NOW), null, 'entry2'),
      ],
    });
    expect(await t.run(['12', '--limit', '10'])).toBe(0);
    expect(t.out()).toBe(`${iso(NOW - 1 * 60_000)}  note  entry1\n${iso(NOW)}  note  entry2\n`);
    expect(t.err()).toBe('');
  });

  it('--since combined with --limit shows first n of filtered set', async () => {
    const t = setup({
      tl: [
        tl(1, iso(NOW - 2 * 3_600_000), null, 'old'),
        tl(2, iso(NOW - 1 * 60_000), null, 'entry1'),
        tl(3, iso(NOW), null, 'entry2'),
      ],
    });
    expect(await t.run(['12', '--since', '1h', '--limit', '1'])).toBe(0);
    expect(t.out()).toBe(`${iso(NOW - 1 * 60_000)}  note  entry1\n`);
    expect(t.err()).toBe('showing first 1 of 2 entries\n');
  });

  it('request path has no query string when --limit is used', async () => {
    const t = setup({ tl: [tl(1, iso(NOW), null, 'hi')] });
    await t.run(['12', '--limit', '1']);
    expect(t.urls).toEqual(['/incidents/12/timeline']);
  });

  it.each(['0', 'abc', '1.5', ''])('rejects --limit %j', async (v) => {
    const t = setup();
    expect(await t.run(['12', '--limit', v])).toBe(2);
    expect(t.err()).toContain('--limit must be a positive integer');
    expect(t.urls).toEqual([]);
  });

  it('rejects --limit=-1 (negative)', async () => {
    const t = setup();
    expect(await t.run(['12', '--limit=-1'])).toBe(2);
    expect(t.err()).toContain('--limit must be a positive integer');
    expect(t.urls).toEqual([]);
  });

});

describe('timeline with --tz', () => {
  it('keeps ISO output in UTC by default', async () => {
    const t = setup({ tl: [tl(1, '2026-01-01T00:09:00Z', null, 'hi')] });
    await t.run(['12']);
    expect(t.out()).toBe('2026-01-01T00:09:00.000Z  note  hi\n');
  });
  it('uses the zone with its abbreviation', async () => {
    const t = setup({ tl: [tl(1, '2026-01-01T00:09:00Z', null, 'hi')] });
    await t.run(['12', '--tz', 'Europe/Berlin']);
    expect(t.out()).toBe('2026-01-01 01:09:00 CET  note  hi\n');
  });
});

describe('timeline --json', () => {
  const entries = [
    tl(1, '2026-01-01T00:00:00Z', null, 'line one\nline two'),
    tl(2, '2026-01-01T00:09:00Z', 'ann', 'second'),
    tl(3, iso(NOW), 'bob', 'third'),
  ];
  it('prints the raw entries as JSON', async () => {
    const t = setup({ tl: entries });
    expect(await t.run(['12', '--json'])).toBe(0);
    expect(t.out()).toBe(JSON.stringify(entries, null, 2) + '\n');
    expect(JSON.parse(t.out())).toEqual(entries);
  });
  it('combines with --since and --limit, notice on stderr', async () => {
    const t = setup({ tl: entries });
    expect(await t.run(['12', '--json', '--since', '1d', '--limit', '1'])).toBe(0);
    expect(JSON.parse(t.out())).toEqual([entries[2]]);
    expect(t.err()).toBe('');
    const u = setup({ tl: entries });
    await u.run(['12', '--json', '--limit', '2']);
    expect(JSON.parse(u.out())).toEqual(entries.slice(0, 2));
    expect(u.err()).toBe('showing first 2 of 3 entries\n');
  });
  it('prints [] when empty', async () => {
    const t = setup();
    expect(await t.run(['12', '--json'])).toBe(0);
    expect(t.out()).toBe('[]\n');
  });
  it('404 prints the error on stderr only', async () => {
    const t = setup({ notFound: true });
    expect(await t.run(['12', '--json'])).toBe(1);
    expect(t.out()).toBe('');
    expect(t.err()).toContain('error:');
  });
  it('ignores --tz', async () => {
    const t = setup({ tl: entries });
    await t.run(['12', '--json', '--tz', 'Europe/Berlin']);
    expect(JSON.parse(t.out())).toEqual(entries);
  });
});
