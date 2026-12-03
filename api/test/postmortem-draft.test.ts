import { describe, expect, it } from 'vitest';
import type { IncidentRow } from '../src/db.js';
import { draftTimeline } from '../src/domain/postmortem.js';
import type { EscalationRow } from '../src/escalations.js';
import type { TimelineKind, TimelineRow } from '../src/timeline.js';

const incident: IncidentRow = {
  id: 1, service_id: 1, title: 'x', severity: 'SEV1', status: 'resolved',
  created_at: '2026-01-01T00:00:00.000Z', acknowledged_at: null, resolved_at: '2026-01-01T02:00:00.000Z',
  responder: null, resolved_by: null, acknowledged_by: null, owner_name: null, owner_email: null,
};
const tl = (id: number, kind: TimelineKind, body: string, at: string): TimelineRow => ({
  id, incident_id: 1, kind, body, author: null, created_at: at,
});
const esc = (id: number, from: string, to: string, at: string): EscalationRow => ({
  id, incident_id: 1, from_name: from, to_name: to, to_email: 'a@x.io', created_at: at,
});

describe('draftTimeline', () => {
  it('merges notes, status changes and escalations in time order, adding creation and resolution', () => {
    const out = draftTimeline(
      incident,
      [
        tl(1, 'note', 'late note', '2026-01-01T01:30:00.000Z'),
        tl(2, 'status_change', 'Acknowledged', '2026-01-01T00:10:00.000Z'),
      ],
      [esc(1, 'Ann', 'Bob', '2026-01-01T01:00:00.000Z')],
    );
    expect(out).toEqual([
      { at: '2026-01-01T00:00:00.000Z', kind: 'status_change', text: 'Incident created (triggered)' },
      { at: '2026-01-01T00:10:00.000Z', kind: 'status_change', text: 'Acknowledged' },
      { at: '2026-01-01T01:00:00.000Z', kind: 'escalation', text: 'Escalated from Ann to Bob' },
      { at: '2026-01-01T01:30:00.000Z', kind: 'note', text: 'late note' },
      { at: '2026-01-01T02:00:00.000Z', kind: 'status_change', text: 'Incident resolved' },
    ]);
  });

  it('ignores notification rows', () => {
    const out = draftTimeline(incident, [tl(1, 'notification', 'Notified slack channel #a of escalation to Bob', '2026-01-01T01:00:00.000Z')], []);
    expect(out.map((e) => e.kind)).toEqual(['status_change', 'status_change']);
  });

  it('does not duplicate escalations mirrored in the timeline table', () => {
    const out = draftTimeline(
      incident,
      [tl(1, 'escalation', 'Escalated from Ann to Bob after 15 minutes', '2026-01-01T01:00:00.000Z')],
      [esc(1, 'Ann', 'Bob', '2026-01-01T01:00:00.000Z')],
    );
    expect(out.filter((e) => e.kind === 'escalation')).toEqual([
      { at: '2026-01-01T01:00:00.000Z', kind: 'escalation', text: 'Escalated from Ann to Bob' },
    ]);
  });

  it('skips creation and resolution when a status_change already covers them', () => {
    const byTime = draftTimeline(
      incident,
      [
        tl(1, 'status_change', 'triggered', incident.created_at),
        tl(2, 'status_change', 'closed out', incident.resolved_at as string),
      ],
      [],
    );
    expect(byTime.map((e) => e.text)).toEqual(['triggered', 'closed out']);
    const byText = draftTimeline(incident, [tl(1, 'status_change', 'Marked resolved', '2026-01-01T01:59:00.000Z')], []);
    expect(byText.map((e) => e.text)).toEqual(['Incident created (triggered)', 'Marked resolved']);
  });

  it('breaks ties: creation, timeline, escalations, resolution', () => {
    const t = incident.created_at;
    const out = draftTimeline(
      { ...incident, resolved_at: t },
      [tl(1, 'note', 'n', t)],
      [esc(1, 'A', 'B', t)],
    );
    expect(out.map((e) => e.kind)).toEqual(['status_change', 'note', 'escalation', 'status_change']);
    expect(out[3]?.text).toBe('Incident resolved');
  });

  describe('acknowledgement', () => {
    const acked = { ...incident, acknowledged_at: '2026-01-01T00:10:00.000Z' };
    const ack = { at: '2026-01-01T00:10:00.000Z', kind: 'status_change', text: 'Incident acknowledged' };

    it('adds it between creation and resolution', () => {
      expect(draftTimeline(acked, [], []).map((e) => e.text)).toEqual([
        'Incident created (triggered)', 'Incident acknowledged', 'Incident resolved',
      ]);
      expect(draftTimeline(acked, [], [])[1]).toEqual(ack);
    });

    it('adds nothing when acknowledged_at is null', () => {
      expect(draftTimeline(incident, [], []).map((e) => e.text)).toEqual([
        'Incident created (triggered)', 'Incident resolved',
      ]);
    });

    it('skips it when a status_change is at that time or mentions acknowledged', () => {
      const byTime = draftTimeline(acked, [tl(1, 'status_change', 'ack', acked.acknowledged_at as string)], []);
      expect(byTime.map((e) => e.text)).toEqual(['Incident created (triggered)', 'ack', 'Incident resolved']);
      const byText = draftTimeline(acked, [tl(1, 'status_change', 'Acknowledged', '2026-01-01T00:11:00.000Z')], []);
      expect(byText.map((e) => e.text)).toEqual(['Incident created (triggered)', 'Acknowledged', 'Incident resolved']);
    });

    it('sorts after creation and before timeline rows at the same instant', () => {
      const t = incident.created_at;
      const out = draftTimeline({ ...acked, acknowledged_at: t }, [tl(1, 'note', 'n', t)], []);
      expect(out.map((e) => e.text)).toEqual(['Incident created (triggered)', 'Incident acknowledged', 'n', 'Incident resolved']);
    });
  });
});
