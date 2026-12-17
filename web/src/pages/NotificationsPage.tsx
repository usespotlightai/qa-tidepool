import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError, type WebhookInput } from '../api/client';
import { WEBHOOK_EVENT_TYPES, type Service, type WebhookEventType, type WebhookSubscription } from '../api/types';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { queryKeys } from '../api/queryKeys';
import { useDocumentTitle } from '../useDocumentTitle';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface FormProps {
  mode: 'create' | 'edit';
  initial?: WebhookSubscription;
  services: Service[];
  onSubmit: (input: WebhookInput) => Promise<void>;
  onCancel?: () => void;
}

function SubscriptionForm({ mode, initial, services, onSubmit, onCancel }: FormProps) {
  const [url, setUrl] = useState(initial?.url ?? '');
  const [events, setEvents] = useState<WebhookEventType[]>(initial?.event_types ?? []);
  const [serviceId, setServiceId] = useState(initial?.service_id === null || initial === undefined ? '' : String(initial.service_id));
  const [description, setDescription] = useState(initial?.description ?? '');
  const [secret, setSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(type: WebhookEventType, checked: boolean) {
    setEvents((cur) => (checked ? [...cur, type] : cur.filter((t) => t !== type)));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (events.length === 0) {
      setError('Select at least one event type');
      return;
    }
    setSubmitting(true);
    setError(null);
    const input: WebhookInput = {
      url: url.trim(),
      event_types: WEBHOOK_EVENT_TYPES.filter((t) => events.includes(t)),
      service_id: serviceId === '' ? null : Number(serviceId),
      description,
    };
    if (mode === 'create' && secret !== '') input.secret = secret;
    try {
      await onSubmit(input);
      if (mode === 'create') {
        setUrl('');
        setEvents([]);
        setServiceId('');
        setDescription('');
        setSecret('');
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="note-form" onSubmit={(e) => void submit(e)}>
      <h2>{mode === 'create' ? 'Create subscription' : 'Edit subscription'}</h2>
      <label>
        URL
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={2000} />
      </label>
      <fieldset>
        <legend>Event types</legend>
        {WEBHOOK_EVENT_TYPES.map((t) => (
          <label key={t}>
            <input type="checkbox" checked={events.includes(t)} onChange={(e) => toggle(t, e.target.checked)} />
            {t}
          </label>
        ))}
      </fieldset>
      <label>
        Service
        <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          <option value="">All services</option>
          {services.map((s) => (
            <option key={s.id} value={String(s.id)}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Description
        <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
      </label>
      {mode === 'create' && (
        <label>
          Secret (optional, generated if blank)
          <input value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        </label>
      )}
      {error !== null && <p role="alert">{error}</p>}
      <button type="submit" disabled={submitting}>
        {mode === 'create' ? 'Create' : 'Save'}
      </button>
      {onCancel !== undefined && (
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      )}
    </form>
  );
}

function SecretCallout({ secret, onDismiss }: { secret: string; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      // clipboard unavailable; the secret stays selectable on screen
    }
  }

  return (
    <div role="status" className="secret-callout">
      <p>Copy this secret now. It will not be shown again.</p>
      <p>
        <code>{secret}</code>
      </p>
      <button type="button" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <button type="button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

interface RowProps {
  sub: WebhookSubscription;
  serviceName: string;
  services: Service[];
  busy: boolean;
  onTogglePause: () => void;
  onDelete: () => void;
  onUpdate: (input: WebhookInput) => Promise<void>;
}

function SubscriptionRow({ sub, serviceName, services, busy, onTogglePause, onDelete, onUpdate }: RowProps) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <tr>
        <td>{sub.url}</td>
        <td>{sub.event_types.join(', ')}</td>
        <td>{serviceName}</td>
        <td>{sub.paused && <span className="badge webhook-paused">paused</span>}</td>
        <td>{sub.description}</td>
        <td>
          <button type="button" aria-label={`${sub.paused ? 'Resume' : 'Pause'} ${sub.url}`} disabled={busy} onClick={onTogglePause}>
            {sub.paused ? 'Resume' : 'Pause'}
          </button>
          <Link to={`/notifications/${sub.id}`} aria-label={`Deliveries ${sub.url}`}>
            Deliveries
          </Link>
          <button type="button" aria-label={`Edit ${sub.url}`} onClick={() => setEditing((v) => !v)}>
            Edit
          </button>
          <button type="button" aria-label={`Delete ${sub.url}`} onClick={onDelete}>
            Delete
          </button>
        </td>
      </tr>
      {editing && (
        <tr>
          <td colSpan={6}>
            <SubscriptionForm
              mode="edit"
              initial={sub}
              services={services}
              onSubmit={async (input) => {
                await onUpdate(input);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          </td>
        </tr>
      )}
    </>
  );
}

const FILTERS = ['active', 'paused'] as const;
type SubscriptionFilter = (typeof FILTERS)[number];

function parseFilter(value: string | null): SubscriptionFilter | undefined {
  return FILTERS.find((f) => f === value);
}

const ALL_SERVICES = 'all';

function parseServiceFilter(value: string | null): number | typeof ALL_SERVICES | undefined {
  if (value === ALL_SERVICES) return ALL_SERVICES;
  if (value === null || !/^[1-9]\d*$/.test(value)) return undefined;
  return Number(value);
}

export function NotificationsPage() {
  useDocumentTitle('Notifications');
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const statusFilter = parseFilter(params.get('status'));
  const serviceFilter = parseServiceFilter(params.get('service_id'));
  const queryClient = useQueryClient();
  const [secret, setSecret] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);

  const subs = toAsyncState(useQuery({ queryKey: queryKeys.webhooks.list(), queryFn: () => api.listWebhooks() }));
  const services = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));
  const serviceList = services.status === 'success' ? services.data : [];
  const serviceNames = new Map(serviceList.map((s) => [s.id, s.name]));
  const serviceMissing =
    typeof serviceFilter === 'number' && services.status === 'success' && !serviceList.some((s) => s.id === serviceFilter);

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next);
  }

  const reload = () => void queryClient.invalidateQueries({ queryKey: queryKeys.webhooks.all });

  async function create(input: WebhookInput) {
    setSecret(null);
    const created = await api.createWebhook(input);
    setSecret(created.secret);
    reload();
  }

  async function act(id: number, fn: () => Promise<unknown>) {
    setActionError(null);
    setPendingId(id);
    try {
      await fn();
      reload();
    } catch (err) {
      setActionError(message(err));
      if (err instanceof ApiError && err.status === 404) reload();
    } finally {
      setPendingId(null);
    }
  }

  function remove(sub: WebhookSubscription) {
    if (!window.confirm(`Delete subscription for ${sub.url}?`)) return;
    void act(sub.id, () => api.deleteWebhook(sub.id));
  }

  return (
    <section aria-labelledby="notifications-heading">
      <h1 id="notifications-heading">Notifications</h1>
      {secret !== null && <SecretCallout secret={secret} onDismiss={() => setSecret(null)} />}
      <div className="filters">
        <label>
          Status
          <select value={statusFilter ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">All</option>
            {FILTERS.map((f) => (
              <option key={f} value={f}>
                {f.charAt(0).toUpperCase() + f.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Service filter
          <select value={serviceFilter === undefined ? '' : String(serviceFilter)} onChange={(e) => setFilter('service_id', e.target.value)}>
            <option value="">All</option>
            <option value={ALL_SERVICES}>All services</option>
            {serviceList.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.name}
              </option>
            ))}
            {serviceMissing && <option value={String(serviceFilter)}>{`Service #${serviceFilter}`}</option>}
          </select>
        </label>
      </div>
      <AsyncView state={subs} isEmpty={(list) => list.length === 0} emptyText="No subscriptions yet.">
        {(all) => {
          const list = all.filter(
            (sub) =>
              (statusFilter === undefined || sub.paused === (statusFilter === 'paused')) &&
              (serviceFilter === undefined || sub.service_id === (serviceFilter === ALL_SERVICES ? null : serviceFilter)),
          );
          if (list.length === 0) {
            return <p>{serviceFilter === undefined ? `No ${statusFilter} subscriptions.` : 'No subscriptions match the filters.'}</p>;
          }
          return (
            <table>
              <thead>
                <tr>
                  <th>URL</th>
                  <th>Events</th>
                  <th>Service</th>
                  <th>Status</th>
                  <th>Description</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((sub) => (
                  <SubscriptionRow
                    key={sub.id}
                    sub={sub}
                    serviceName={sub.service_id === null ? 'All services' : (serviceNames.get(sub.service_id) ?? `Service #${sub.service_id}`)}
                    services={serviceList}
                    busy={pendingId === sub.id}
                    onTogglePause={() => void act(sub.id, () => (sub.paused ? api.resumeWebhook(sub.id) : api.pauseWebhook(sub.id)))}
                    onDelete={() => remove(sub)}
                    onUpdate={async (input) => {
                      await api.updateWebhook(sub.id, input);
                      reload();
                    }}
                  />
                ))}
              </tbody>
            </table>
          );
        }}
      </AsyncView>
      {actionError !== null && <p role="alert">{actionError}</p>}
      {services.status === 'error' && <p>Services could not be loaded; only "All services" is available.</p>}
      <SubscriptionForm mode="create" services={serviceList} onSubmit={create} />
    </section>
  );
}
