import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../api/ApiContext';
import { incidentsCsvUrl } from '../api/client';
import type { DurationStats, Severity } from '../api/types';
import { queryKeys } from '../api/queryKeys';
import { AsyncView, toAsyncState } from '../components/AsyncView';
import { VolumeChart } from '../components/VolumeChart';
import { formatOptionalDuration } from '../format';
import { useDocumentTitle } from '../useDocumentTitle';
import { SEVERITIES } from './IncidentsPage';

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const HINT = `Choose a range of at most ${MAX_DAYS} days with From on or before To.`;
const PRESETS = [7, 30, 90] as const;

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// Last N UTC days counting today, both ends included.
function presetRange(days: number, nowMs = Date.now()): { from: string; to: string } {
  const today = Date.parse(`${isoDate(nowMs)}T00:00:00.000Z`);
  return { from: isoDate(today - (days - 1) * DAY_MS), to: isoDate(today) };
}

function isValidRange(from: string, to: string): boolean {
  const f = Date.parse(`${from}T00:00:00.000Z`);
  const t = Date.parse(`${to}T00:00:00.000Z`);
  if (Number.isNaN(f) || Number.isNaN(t) || f > t) return false;
  return (t - f) / DAY_MS + 1 <= MAX_DAYS;
}

function StatCells({ mtta, mttr }: { mtta: DurationStats; mttr: DurationStats }) {
  return (
    <>
      <td>{formatOptionalDuration(mtta.median_seconds)}</td>
      <td>{formatOptionalDuration(mtta.p90_seconds)}</td>
      <td>{formatOptionalDuration(mttr.median_seconds)}</td>
      <td>{formatOptionalDuration(mttr.p90_seconds)}</td>
    </>
  );
}

function StatHeads() {
  return (
    <>
      <th>MTTA median</th>
      <th>MTTA p90</th>
      <th>MTTR median</th>
      <th>MTTR p90</th>
    </>
  );
}

function ReportsData({
  fromIso,
  toIso,
  team,
  serviceId,
  includeLoadtest,
}: {
  fromIso: string;
  toIso: string;
  team: string;
  serviceId: string;
  includeLoadtest: boolean;
}) {
  const api = useApi();
  const filters = {
    from: fromIso,
    to: toIso,
    team,
    ...(serviceId ? { service_id: serviceId } : {}),
    ...(includeLoadtest ? { include_loadtest: 'true' } : {}),
  };
  const state = toAsyncState(
    useQuery({
      queryKey: queryKeys.reports.summary(filters),
      queryFn: async () => {
        const [times, volume] = await Promise.all([api.getResponseTimes(filters), api.getVolume(filters)]);
        return { times, volume };
      },
    }),
  );

  return (
    <AsyncView
      state={state}
      isEmpty={(d) => d.times.services.length === 0 && d.volume.weeks.every((w) => w.total === 0)}
      emptyText="No incidents in this range."
    >
      {({ times, volume }) => (
        <>
          <h2>Response times</h2>
          <p>Maintenance time is excluded from MTTA and MTTR.</p>
          <table>
            <caption>Services</caption>
            <thead>
              <tr>
                <th>Service</th>
                <th>Team</th>
                <th>Incidents</th>
                <StatHeads />
              </tr>
            </thead>
            <tbody>
              {times.services.map((s) => (
                <tr key={s.service_id}>
                  <td>{s.service_name}</td>
                  <td>{s.owner_team}</td>
                  <td>{s.incident_count}</td>
                  <StatCells mtta={s.mtta} mttr={s.mttr} />
                </tr>
              ))}
            </tbody>
          </table>
          <table>
            <caption>Teams</caption>
            <thead>
              <tr>
                <th>Team</th>
                <th>Incidents</th>
                <StatHeads />
              </tr>
            </thead>
            <tbody>
              {times.teams.map((t) => (
                <tr key={t.team}>
                  <td>{t.team}</td>
                  <td>{t.incident_count}</td>
                  <StatCells mtta={t.mtta} mttr={t.mttr} />
                </tr>
              ))}
            </tbody>
          </table>
          <h2>Weekly volume</h2>
          <VolumeChart weeks={volume.weeks} />
        </>
      )}
    </AsyncView>
  );
}

export function ReportsPage() {
  useDocumentTitle('Reports');
  const api = useApi();
  const [defaults] = useState(() => {
    const today = Date.parse(`${isoDate(Date.now())}T00:00:00.000Z`);
    return { from: isoDate(today - 30 * DAY_MS), to: isoDate(today) };
  });
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);
  const [team, setTeam] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [includeLoadtest, setIncludeLoadtest] = useState(false);
  const [severities, setSeverities] = useState<Severity[]>([]);
  const services = toAsyncState(useQuery({ queryKey: queryKeys.services.list(), queryFn: () => api.listServices() }));
  const teams = services.status === 'success' ? [...new Set(services.data.map((s) => s.owner_team))].sort() : [];

  const valid = isValidRange(from, to);
  const fromIso = `${from}T00:00:00.000Z`;
  const toIso = `${to}T23:59:59.999Z`;

  return (
    <section>
      <h1>Reports</h1>
      <div className="report-controls">
        <label>
          From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        {PRESETS.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => {
              const range = presetRange(n);
              setFrom(range.from);
              setTo(range.to);
            }}
          >
            Last {n} days
          </button>
        ))}
        <label>
          Team{' '}
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">All teams</option>
            {teams.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Service{' '}
          <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">All services</option>
            {services.status === 'success' &&
              services.data.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={includeLoadtest} onChange={(e) => setIncludeLoadtest(e.target.checked)} /> Include load-test services
        </label>
        <fieldset>
          <legend>CSV severities (none ticked = all; CSV only)</legend>
          {SEVERITIES.map((sev) => (
            <label key={sev}>
              <input
                type="checkbox"
                checked={severities.includes(sev)}
                onChange={(e) => setSeverities((cur) => (e.target.checked ? [...cur, sev] : cur.filter((x) => x !== sev)))}
              />{' '}
              {sev}
            </label>
          ))}
        </fieldset>
        {valid ? (
          <a href={incidentsCsvUrl(fromIso, toIso, team, serviceId, undefined, includeLoadtest, severities)} download>
            Download CSV
          </a>
        ) : (
          <a role="link" aria-disabled="true" aria-describedby="csv-hint">
            Download CSV
          </a>
        )}
      </div>
      <p>Dates are UTC days; both ends included.</p>
      {!valid && (
        <p id="csv-hint" role="alert">
          {HINT}
        </p>
      )}
      {valid && <ReportsData fromIso={fromIso} toIso={toIso} team={team} serviceId={serviceId} includeLoadtest={includeLoadtest} />}
    </section>
  );
}
