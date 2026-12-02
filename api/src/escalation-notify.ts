import type { Db } from './db.js';
import type { EmailSender } from './email.js';
import { loadChannelsForTeam, type ChannelTarget } from './notification-channels.js';
import { addTimelineEntry } from './timeline.js';
import type { SecretBox } from './webhook-secrets.js';

export type ChannelNotice = {
  incident_id: number;
  service_id: number;
  title: string;
  severity: string;
  to_name: string;
};

export type NotifyOptions = {
  box: SecretBox;
  email: EmailSender;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
};

const DEFAULT_TIMEOUT_MS = 10000;

const label = (c: ChannelTarget): string => c.name || `#${c.id}`;

// The Slack URL is pinned to https://hooks.slack.com/services/ when the channel is written, so no
// resolver guard (webhook-url-guard.ts) is needed here.
async function sendSlack(
  c: Extract<ChannelTarget, { kind: 'slack' }>,
  text: string,
  opts: NotifyOptions,
): Promise<void> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(c.webhook_url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      redirect: 'manual',
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    // Transport errors can embed the URL, so report only the error class.
    const name = err instanceof Error ? err.name : '';
    throw new Error(name === 'TimeoutError' || name === 'AbortError' ? 'timed out' : 'request failed');
  }
  if (res.status < 200 || res.status > 299) throw new Error(`HTTP ${res.status}`);
}

function failureMessage(err: unknown, channel: ChannelTarget): string {
  let msg = err instanceof Error ? err.message : String(err);
  if (channel.kind === 'slack') msg = msg.split(channel.webhook_url).join('[redacted]');
  return msg;
}

// Never throws: each send is best effort (no retries) and one failing channel does not stop the others.
export async function dispatchChannelNotices(
  db: Db,
  notice: ChannelNotice,
  opts: NotifyOptions,
): Promise<void> {
  try {
    const svc = db.prepare('SELECT owner_team FROM services WHERE id = ?').get(notice.service_id) as
      | { owner_team: string }
      | undefined;
    if (!svc) return;
    const channels = loadChannelsForTeam(db, opts.box, svc.owner_team);
    const text = `Tidepool: incident #${notice.incident_id} ${notice.title} (${notice.severity}) escalated to ${notice.to_name}`;
    for (const c of channels) {
      let error: string | null = null;
      try {
        if (c.kind === 'email') await opts.email.send(c.address, text);
        else await sendSlack(c, text, opts);
      } catch (err) {
        error = failureMessage(err, c);
      }
      const who = c.kind === 'email' ? c.address : label(c);
      const body =
        error === null
          ? `Notified ${c.kind} channel ${who} of escalation to ${notice.to_name}`
          : `Failed to notify ${c.kind} channel ${who}: ${error}`;
      const line = { incident_id: notice.incident_id, channel_id: c.id, kind: c.kind };
      if (error === null) console.log(JSON.stringify({ event: 'notification_sent', ...line }));
      else console.error(JSON.stringify({ event: 'notification_failed', ...line, message: error }));
      try {
        addTimelineEntry(db, notice.incident_id, 'notification', body, undefined, opts.now?.() ?? new Date());
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'notification_timeline_failed',
            ...line,
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'escalation_notify_failed',
        incident_id: notice.incident_id,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
