import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError } from '../api/client';
import { WEBHOOK_EVENT_TYPES } from '../api/types';
import type { DeliveryStatus, WebhookDelivery, WebhookEventType, WebhookPingResult, WebhookSubscription } from '../api/types';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { DeliveryStatusBadge } from '../components/Badges';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { queryKeys } from '../api/queryKeys';
import { useDocumentTitle } from '../useDocumentTitle';

// The API's default page size; a shorter page means the log is exhausted (the API reports no total).
const PAGE_SIZE = 50;

type DeliveryEventType = WebhookEventType | 'webhook.ping';

type Loaded = { kind: 'not-found' } | { kind: 'ok'; sub: WebhookSubscription };

function parseId(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function WebhookDeliveriesPage() {
  const api = useApi();
  const { id: rawId } = useParams();
  const id = parseId(rawId);
  useDocumentTitle(id === undefined ? 'Notification' : `Notification #${id}`);
  const queryClient = useQueryClient();

  const loaded = toAsyncState(
    useQuery<Loaded>({
      queryKey: queryKeys.webhooks.detail(id ?? 0),
      queryFn: async () => {
        if (id === undefined) return { kind: 'not-found' };
        try {
          return { kind: 'ok', sub: await api.getWebhook(id) };
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) return { kind: 'not-found' };
          throw err;
        }
      },
    }),
  );

  return (
    <AsyncView state={loaded} isEmpty={() => false} emptyText="">
      {(data) => {
        const sub = data.kind === 'ok' ? data.sub : null;
        return data.kind === 'not-found' || sub === null ? (
          <section>
            <h1>Subscription not found</h1>
            <Link to="/notifications">Back to subscriptions</Link>
          </section>
        ) : (
          <section>
            <p>
              <Link to="/notifications">Back to subscriptions</Link>
            </p>
            <h1>{sub.url}</h1>
            <dl>
              <dt>Event types</dt>
              <dd>{sub.event_types.join(', ')}</dd>
              <dt>Service</dt>
              <dd>{sub.service_id === null ? 'All services' : `Service #${sub.service_id}`}</dd>
              {sub.description !== '' && (
                <>
                  <dt>Description</dt>
                  <dd>{sub.description}</dd>
                </>
              )}
            </dl>
            {sub.paused && <span className="badge webhook-paused">paused</span>}
            <PingSection subId={sub.id} />
            <DeliveryLog
              sub={sub}
              onStale={() => {
                // A 409 means the subscription is paused elsewhere; refresh it without remounting the log.
                void queryClient.invalidateQueries({ queryKey: queryKeys.webhooks.detail(sub.id) });
              }}
            />
          </section>
        );
      }}
    </AsyncView>
  );
}

function PingSection({ subId }: { subId: number }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WebhookPingResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function ping() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.pingWebhook(subId));
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void ping()}>
        Send test ping
      </button>
      {result !== null && (
        <p role="status">
          Ping {result.attempt.succeeded === 1 ? 'succeeded' : 'failed'}:{' '}
          {result.attempt.status_code === null ? 'no response' : `status ${result.attempt.status_code}`}, {result.attempt.duration_ms} ms
          {result.attempt.error !== null && `, error: ${result.attempt.error}`}
        </p>
      )}
      {error !== null && <p role="alert">{error}</p>}
    </div>
  );
}

function DeliveryLog({ sub, onStale }: { sub: WebhookSubscription; onStale: () => void }) {
  const { tz } = useTimeZone();
  const api = useApi();
  const [filter, setFilter] = useState<DeliveryStatus | ''>('');
  const [eventType, setEventType] = useState<DeliveryEventType | ''>('');
  const [items, setItems] = useState<WebhookDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const requestRef = useRef(0);

  const fetchPage = useCallback(
    async (before: number | undefined, append: boolean) => {
      const request = ++requestRef.current;
      setLoading(true);
      setLoadError(null);
      try {
        const page = await api.listWebhookDeliveries(sub.id, {
          ...(filter !== '' && { status: filter }),
          ...(eventType !== '' && { event_type: eventType }),
          ...(before !== undefined && { before }),
        });
        if (request !== requestRef.current) return;
        setItems((prev) => (append ? [...prev, ...page] : page));
        setHasMore(page.length >= PAGE_SIZE);
      } catch (err) {
        if (request !== requestRef.current) return;
        setLoadError(message(err));
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [api, sub.id, filter, eventType],
  );

  useEffect(() => {
    setItems([]);
    setHasMore(false);
    void fetchPage(undefined, false);
    return () => {
      requestRef.current++;
    };
  }, [fetchPage]);

  async function redeliver(delivery: WebhookDelivery) {
    setBusyId(delivery.id);
    setActionError(null);
    try {
      const created = await api.redeliverWebhook(sub.id, delivery.id);
      // A taken-over pending delivery (200) is already listed: replace it in place. A new delivery is
      // the newest and only belongs in the list if the filters admit it.
      setItems((prev) => {
        if (prev.some((i) => i.id === created.id)) return prev.map((i) => (i.id === created.id ? created : i));
        const admitted = (filter === '' || filter === created.status) && (eventType === '' || eventType === created.event.type);
        return admitted ? [created, ...prev] : prev;
      });
    } catch (err) {
      setActionError(message(err));
      if (err instanceof ApiError && err.status === 409) onStale();
    } finally {
      setBusyId(null);
    }
  }

  function toggle(deliveryId: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(deliveryId)) next.add(deliveryId);
      return next;
    });
  }

  const last = items[items.length - 1];

  return (
    <div>
      <h2>Deliveries</h2>
      <label>
        Status
        <select value={filter} onChange={(e) => setFilter(e.target.value as DeliveryStatus | '')}>
          <option value="">All</option>
          <option value="pending">Pending</option>
          <option value="succeeded">Succeeded</option>
          <option value="failed">Failed</option>
        </select>
      </label>
      <label>
        Event type
        <select value={eventType} onChange={(e) => setEventType(e.target.value as DeliveryEventType | '')}>
          <option value="">All</option>
          {[...WEBHOOK_EVENT_TYPES, 'webhook.ping' as const].map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
      {actionError !== null && <p role="alert">{actionError}</p>}
      {loadError !== null && <p role="alert">{loadError}</p>}
      {loading && items.length === 0 && <p role="status">Loading…</p>}
      {!loading && loadError === null && items.length === 0 && <p>{filter !== '' || eventType !== '' ? 'No deliveries match these filters.' : 'No deliveries yet.'}</p>}
      {items.length > 0 && (
        <ul>
          {items.map((d) => (
            <li key={d.id}>
              <DeliveryStatusBadge status={d.status} /> <strong>{d.event.type}</strong> · {d.attempt_count} attempt{d.attempt_count === 1 ? '' : 's'} · Created {formatTime(d.created_at, tz)}
              {d.status === 'pending' && d.next_attempt_at !== null && <> · Next attempt {formatTime(d.next_attempt_at, tz)}</>}{' '}
              <button type="button" aria-expanded={expanded.has(d.id)} aria-label={`Attempts for delivery ${d.id}`} onClick={() => toggle(d.id)}>
                {expanded.has(d.id) ? 'Hide attempts' : 'Show attempts'}
              </button>{' '}
              <button type="button" aria-label={`Redeliver delivery ${d.id}`} disabled={sub.paused || busyId === d.id} onClick={() => void redeliver(d)}>
                Redeliver
              </button>
              {sub.paused && <span> Resume the subscription to redeliver</span>}
              {expanded.has(d.id) &&
                (d.attempts.length === 0 ? (
                  <p>No attempts yet.</p>
                ) : (
                  <ol>
                    {d.attempts.map((a) => (
                      <li key={a.id}>
                        Attempt {a.attempt}: {a.status_code === null ? 'no response' : `status ${a.status_code}`}, {a.duration_ms} ms
                        {a.error !== null && `, error: ${a.error}`} · started {formatTime(a.started_at, tz)}
                      </li>
                    ))}
                  </ol>
                ))}
            </li>
          ))}
        </ul>
      )}
      {hasMore && last !== undefined && (
        <button type="button" disabled={loading} onClick={() => void fetchPage(last.id, true)}>
          Load more
        </button>
      )}
    </div>
  );
}
