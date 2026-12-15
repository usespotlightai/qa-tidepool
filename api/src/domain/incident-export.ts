import type { ActionItemRow, IncidentRow, PostmortemRow } from '../db.js';
import type { EscalationRow } from '../escalations.js';
import type { PublicUpdateRow } from '../public-updates.js';
import type { TimelineRow } from '../timeline.js';

export type ExportedPostmortem = Omit<PostmortemRow, 'timeline'> & { timeline: unknown };

/** The JSON contract of `GET /incidents/:id/export`. */
export type IncidentExport = {
  version: 1;
  exported_at: string;
  incident: IncidentRow;
  tags: string[];
  watchers: string[];
  timeline: TimelineRow[];
  public_updates: PublicUpdateRow[];
  escalations: EscalationRow[];
  postmortem: ExportedPostmortem | null;
  action_items: ActionItemRow[];
};

const LINE_BREAKS = /[\r\n\u0085\u2028\u2029]+/g;

/** Collapses line breaks so a single-line field cannot leave its heading or bullet. */
export const oneLine = (s: string): string => s.replace(LINE_BREAKS, ' ').trim();

/** Indents every continuation line so the text stays inside its bullet. */
export const indentBlock = (s: string, indent = '  '): string =>
  s
    .split(/\r\n|\r|\n|\u0085|\u2028|\u2029/)
    .map((line, i) => (i === 0 || line === '' ? line : indent + line))
    .join('\n');

const dash = (v: string | null): string => (v === null || v === '' ? '—' : oneLine(v));

type DraftedEntry = { at: string; kind: string; text: string };

const draftedEntries = (timeline: unknown): DraftedEntry[] => {
  if (!Array.isArray(timeline)) return [];
  return timeline.flatMap((e: unknown) => {
    if (typeof e !== 'object' || e === null) return [];
    const { at, kind, text } = e as Record<string, unknown>;
    return [{ at: String(at), kind: String(kind), text: String(text) }];
  });
};

export function renderIncidentMarkdown(data: IncidentExport, serviceName: string | null): string {
  const { incident: i, postmortem: pm } = data;
  const out: string[] = [];
  out.push(`# Incident ${i.id}: ${oneLine(i.title)}`, '');
  out.push(`- Service: ${serviceName === null ? `#${i.service_id}` : `${oneLine(serviceName)} (#${i.service_id})`}`);
  out.push(`- Severity: ${i.severity}`);
  out.push(`- Status: ${i.status}`);
  out.push(`- Created: ${i.created_at}`);
  out.push(`- Acknowledged: ${dash(i.acknowledged_at)}`);
  out.push(`- Resolved: ${dash(i.resolved_at)}`);
  out.push(`- Responder: ${dash(i.responder)}`);
  out.push(`- Owner: ${i.owner_name === null ? '—' : `${oneLine(i.owner_name)} <${dash(i.owner_email)}>`}`);
  out.push(`- Tags: ${data.tags.length === 0 ? '—' : data.tags.map(oneLine).join(', ')}`);
  out.push(`- Watchers: ${data.watchers.length === 0 ? '—' : data.watchers.map(oneLine).join(', ')}`, '');

  out.push('## Timeline', '');
  if (data.timeline.length === 0) out.push('_No entries._');
  for (const e of data.timeline) {
    const author = e.author ? ` (${oneLine(e.author)})` : '';
    out.push(`- ${e.created_at} [${oneLine(e.kind)}] ${indentBlock(e.body)}${author}`);
  }
  out.push('');

  out.push('## Public updates', '');
  if (data.public_updates.length === 0) out.push('_No entries._');
  for (const u of data.public_updates) {
    out.push(`- ${u.created_at} [${oneLine(u.status)}] ${indentBlock(u.message)}`);
  }
  out.push('');

  out.push('## Escalations', '');
  if (data.escalations.length === 0) out.push('_No entries._');
  for (const e of data.escalations) {
    out.push(`- ${e.created_at} ${oneLine(e.from_name)} → ${oneLine(e.to_name)} <${oneLine(e.to_email)}>`);
  }
  out.push('');

  out.push('## Postmortem', '');
  if (pm === null) {
    out.push('_No postmortem._');
  } else {
    out.push(`- State: ${pm.state}`);
    out.push(`- Summary: ${indentBlock(pm.summary)}`);
    out.push(`- Impact: ${indentBlock(pm.impact)}`);
    out.push(`- Root cause: ${indentBlock(pm.root_cause)}`);
    const drafted = draftedEntries(pm.timeline);
    out.push('- Timeline:');
    if (drafted.length === 0) out.push('  - _No entries._');
    for (const e of drafted) {
      out.push(`  - ${oneLine(e.at)} [${oneLine(e.kind)}] ${indentBlock(e.text, '    ')}`);
    }
  }
  out.push('');

  out.push('## Action items', '');
  if (data.action_items.length === 0) out.push('_None._');
  for (const a of data.action_items) {
    out.push(`- [${a.status === 'done' ? 'x' : ' '}] ${oneLine(a.title)} (owner: ${oneLine(a.owner_email)}, due: ${oneLine(a.due_date)})`);
  }
  return out.join('\n') + '\n';
}
