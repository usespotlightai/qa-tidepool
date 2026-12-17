import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApi } from '../api/ApiContext';
import { ApiError, type ChannelFilters, type ChannelInput } from '../api/client';
import type { Channel, ChannelKind } from '../api/types';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { queryKeys } from '../api/queryKeys';
import { formatTime } from '../format';
import { useTimeZone } from '../TimeZoneContext';
import { useDocumentTitle } from '../useDocumentTitle';

const SLACK_URL_MESSAGE = 'must be an https://hooks.slack.com/services/ URL';
const FIELDS = ['address', 'webhook_url', 'name'] as const;
type Field = (typeof FIELDS)[number];
const KINDS: readonly ChannelKind[] = ['email', 'slack'];

function parseKind(value: string | null): ChannelKind | undefined {
  return KINDS.find((k) => k === value);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isSlackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === 'hooks.slack.com' && url.pathname.startsWith('/services/');
  } catch {
    return false;
  }
}

function label(channel: Channel): string {
  if (channel.name !== '') return channel.name;
  return channel.kind === 'email' ? channel.address : `#${channel.id}`;
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return text === undefined ? null : (
    <p id={id} role="alert">
      {text}
    </p>
  );
}

function RenameCell({ team, channel, pendingId, onDone }: { team: string; channel: Channel; pendingId: number | null; onDone: () => void }) {
  const api = useApi();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(channel.name);
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  async function save() {
    const trimmed = value.trim();
    if (trimmed === '') {
      setFieldError('Enter a name');
      return;
    }
    if (trimmed === channel.name) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setFieldError(undefined);
    try {
      await api.updateChannel(team, channel.id, { name: trimmed });
      onDone();
    } catch (err) {
      if (err instanceof ApiError) {
        for (const issue of err.issues) {
          if (issue.path[0] === 'name') {
            setFieldError(issue.message);
            return;
          }
        }
        if (err.status === 409) {
          setFieldError('channel name already in use');
          return;
        }
        if (err.status === 404) {
          setEditing(false);
          onDone();
          return;
        }
      }
      setFieldError(message(err));
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <td>
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={64}
          disabled={saving}
          aria-invalid={fieldError !== undefined}
          aria-describedby={fieldError !== undefined ? `name-error-${channel.id}` : undefined}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') {
              setEditing(false);
              setFieldError(undefined);
              setValue(channel.name);
            }
          }}
        />
        {fieldError !== undefined && <p id={`name-error-${channel.id}`} role="alert">{fieldError}</p>}
        <button type="button" disabled={saving} onClick={() => void save()}>
          Save
        </button>
        <button type="button" disabled={saving} onClick={() => { setEditing(false); setFieldError(undefined); setValue(channel.name); }}>
          Cancel
        </button>
      </td>
    );
  }

  return (
    <td>
      {channel.name}
      <button
        type="button"
        aria-label={`Edit name for ${label(channel)}`}
        disabled={pendingId === channel.id || saving}
        onClick={() => setEditing(true)}
      >
        Edit
      </button>
    </td>
  );
}

function AddChannelForm({ team, onCreated }: { team: string; onCreated: () => void }) {
  const api = useApi();
  const [kind, setKind] = useState<ChannelKind>('email');
  const [address, setAddress] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const trimmedName = name.trim();
    let input: ChannelInput;
    if (kind === 'email') {
      if (address.trim() === '') {
        setFieldErrors({ address: 'Enter an email address' });
        return;
      }
      input = { kind, address: address.trim(), ...(trimmedName !== '' && { name: trimmedName }) };
    } else {
      if (!isSlackUrl(webhookUrl.trim())) {
        setFieldErrors({ webhook_url: SLACK_URL_MESSAGE });
        return;
      }
      input = { kind, webhook_url: webhookUrl.trim(), ...(trimmedName !== '' && { name: trimmedName }) };
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      await api.createChannel(team, input);
      setAddress('');
      setWebhookUrl('');
      setName('');
      onCreated();
    } catch (err) {
      const next: Partial<Record<Field, string>> = {};
      if (err instanceof ApiError) {
        for (const issue of err.issues) {
          const field = FIELDS.find((f) => f === issue.path[0]);
          if (field !== undefined && next[field] === undefined) next[field] = issue.message;
        }
      }
      setFieldErrors(next);
      if (Object.keys(next).length === 0) setFormError(message(err));
    } finally {
      setSubmitting(false);
    }
  }

  const describe = (f: Field) => (fieldErrors[f] !== undefined ? `${f}-error` : undefined);

  return (
    <form className="note-form" onSubmit={(e) => void submit(e)}>
      <h2>Add channel</h2>
      <label>
        Kind
        <select value={kind} onChange={(e) => setKind(e.target.value === 'slack' ? 'slack' : 'email')}>
          <option value="email">Email</option>
          <option value="slack">Slack</option>
        </select>
      </label>
      {kind === 'email' ? (
        <>
          <label>
            Email address
            <input
              type="email"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              maxLength={254}
              aria-invalid={fieldErrors.address !== undefined}
              aria-describedby={describe('address')}
            />
          </label>
          <FieldError id="address-error" text={fieldErrors.address} />
        </>
      ) : (
        <>
          <label>
            Slack webhook URL
            <input
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              autoComplete="off"
              maxLength={2000}
              aria-invalid={fieldErrors.webhook_url !== undefined}
              aria-describedby={describe('webhook_url')}
            />
          </label>
          <FieldError id="webhook_url-error" text={fieldErrors.webhook_url} />
        </>
      )}
      <label>
        Name (optional)
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} aria-invalid={fieldErrors.name !== undefined} aria-describedby={describe('name')} />
      </label>
      <FieldError id="name-error" text={fieldErrors.name} />
      {formError !== null && <p role="alert">{formError}</p>}
      <button type="submit" disabled={submitting}>
        Add
      </button>
    </form>
  );
}

export function ChannelsPage() {
  const api = useApi();
  const { tz } = useTimeZone();
  const { team = '' } = useParams();
  useDocumentTitle(team ? `Channels · ${team}` : 'Channels');
  const [params, setParams] = useSearchParams();
  const kind = parseKind(params.get('kind'));
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<number | null>(null);

  const filters: ChannelFilters = {};
  if (kind) filters.kind = kind;
  const channels = toAsyncState(useQuery({ queryKey: queryKeys.channels.list(team, filters), queryFn: () => api.listChannels(team, filters) }));
  const reload = () => void queryClient.invalidateQueries({ queryKey: queryKeys.channels.all });

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next);
  }

  async function remove(channel: Channel) {
    if (!window.confirm(`Remove channel ${label(channel)}?`)) return;
    setActionError(null);
    setPendingId(channel.id);
    try {
      await api.deleteChannel(team, channel.id);
      reload();
    } catch (err) {
      setActionError(message(err));
      if (err instanceof ApiError && err.status === 404) reload();
    } finally {
      setPendingId(null);
    }
  }

  return (
    <section aria-labelledby="channels-heading">
      <p>
        <Link to="/services">Back to services</Link>
      </p>
      <h1 id="channels-heading">Channels for {team}</h1>
      <div className="filters">
        <label>
          Filter by kind
          <select value={kind ?? ''} onChange={(e) => setFilter('kind', e.target.value)}>
            <option value="">All</option>
            <option value="email">Email</option>
            <option value="slack">Slack</option>
          </select>
        </label>
      </div>
      <AsyncView state={channels} isEmpty={(list) => list.length === 0} emptyText={kind ? 'No channels of this kind.' : 'No channels yet.'}>
        {(list) => (
          <table>
            <thead>
              <tr>
                <th>Kind</th>
                <th>Name</th>
                <th>Target</th>
                <th>Added</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td>{c.kind}</td>
                  <RenameCell team={team} channel={c} pendingId={pendingId} onDone={reload} />
                  <td>{c.kind === 'email' ? c.address : 'Webhook set'}</td>
                  <td>
                    <time dateTime={c.created_at}>{formatTime(c.created_at, tz)}</time>
                  </td>
                  <td>
                    <button type="button" aria-label={`Remove ${label(c)}`} disabled={pendingId === c.id} onClick={() => void remove(c)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AsyncView>
      {actionError !== null && <p role="alert">{actionError}</p>}
      <AddChannelForm team={team} onCreated={reload} />
    </section>
  );
}
