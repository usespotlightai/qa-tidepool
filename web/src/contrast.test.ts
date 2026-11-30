// WCAG AA contrast check of the colour pairs declared in styles.css (jsdom cannot compute
// contrast, so a11y.test.tsx disables axe's color-contrast rule; this covers it).
//
// Pairs: every rule that declares both `color` and `background`/`background-color` as hex,
// plus EXTRA_PAIRS for rules that declare only one side and inherit the other. Threshold is
// 4.5, or 3 for bold text / font-size >= 1.2rem (kept simple: only those declared in the rule).
//
// KNOWN_CONTRAST_FAILURES lists selectors that fail today. A new failing pair fails the test,
// and so does a listed selector that now passes: delete the entry when you fix it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

export function luminance(hex: string): number {
  const h = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

interface Pair {
  selector: string;
  fg: string;
  bg: string;
  large: boolean;
}

const HEX = /#[0-9a-fA-F]{3,6}\b/;

export function parsePairs(css: string): Pair[] {
  const pairs: Pair[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1]!.trim().replace(/\s+/g, ' ');
    const body = m[2]!;
    const fg = /(?:^|[;\s])color:\s*(#[0-9a-fA-F]{3,6})\b/.exec(body)?.[1];
    const bgDecl = /background(?:-color)?:\s*([^;]+)/.exec(body)?.[1];
    // Only a plain hex background; gradients are not a single colour.
    const bg = bgDecl !== undefined && !bgDecl.includes('gradient') ? HEX.exec(bgDecl)?.[0] : undefined;
    if (fg === undefined || bg === undefined) continue;
    const size = /font-size:\s*([\d.]+)rem/.exec(body)?.[1];
    const large = /font-weight:\s*(bold|[7-9]00)/.test(body) || (size !== undefined && Number(size) >= 1.2);
    pairs.push({ selector, fg, bg, large });
  }
  return pairs;
}

const WHITE = '#ffffff';
// Pairs where the rule declares one side and inherits the other.
const EXTRA_PAIRS: Pair[] = [
  { selector: 'body', fg: '#1a1a1a', bg: WHITE, large: false },
  { selector: '.nav a', fg: '#cfe3f5', bg: '#12304a', large: false },
  { selector: '.nav a.active', fg: '#fff', bg: '#12304a', large: true },
  { selector: '.nav .brand', fg: '#fff', bg: '#12304a', large: false },
  { selector: "[role='alert']", fg: '#a11', bg: WHITE, large: false },
  { selector: '.overdue-label', fg: '#a11', bg: WHITE, large: true },
  { selector: '.timeline-meta', fg: '#555', bg: WHITE, large: false },
  { selector: '.badge', fg: '#1a1a1a', bg: '#eee', large: false },
  // Badge text inherits the body colour; these rules only set the background.
  ...['.sev-SEV1 #f8c9c9', '.sev-SEV2 #fbdcb4', '.sev-SEV3 #fbf0b4', '.status-resolved #cdeccd', '.maint-scheduled #cfe0f8', '.maint-active #fbdcb4', '.maint-completed #cdeccd', '.badge.alert #f8c9c9', '.badge.webhook-paused #fde3a7', '.badge.delivery-pending #fde3a7', '.badge.delivery-succeeded #c9ecc9', '.badge.delivery-failed #f8c9c9'].map((e): Pair => {
    const [selector, bg] = e.split(' ') as [string, string];
    return { selector, fg: '#1a1a1a', bg, large: false };
  }),
  { selector: '.budget.over .budget-text', fg: '#a00', bg: WHITE, large: true },
];

const KNOWN_CONTRAST_FAILURES: string[] = [];

describe('colour contrast (WCAG AA)', () => {
  const css = readFileSync(resolve(import.meta.dirname, 'styles.css'), 'utf8');
  const pairs = [...parsePairs(css), ...EXTRA_PAIRS];
  const rows = pairs.map((p) => {
    const ratio = contrastRatio(p.fg, p.bg);
    const min = p.large ? 3 : 4.5;
    return { selector: p.selector, fg: p.fg, bg: p.bg, ratio: Number(ratio.toFixed(2)), min, pass: ratio >= min };
  });

  it('computes ratios', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#fff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 1);
  });

  it('finds pairs in styles.css', () => {
    expect(parsePairs(css).length).toBeGreaterThan(5);
  });

  it('has no new failing pairs, and every known failure still fails', () => {
    console.table(rows);
    const failing = rows.filter((r) => !r.pass).map((r) => r.selector);
    const fresh = failing.filter((s) => !KNOWN_CONTRAST_FAILURES.includes(s));
    expect(fresh, 'new contrast failures').toEqual([]);
    const fixed = KNOWN_CONTRAST_FAILURES.filter((s) => !failing.includes(s));
    expect(fixed, 'now passing: remove from KNOWN_CONTRAST_FAILURES').toEqual([]);
  });
});
