import type { RegisterFn } from './deps.js';
import { register as healthz } from './healthz.js';
import { register as services } from './services.js';
import { register as incidents } from './incidents.js';
import { register as tags } from './tags.js';
import { register as timeline } from './timeline.js';
import { register as incidentExport } from './incident-export.js';
import { register as publicUpdates } from './public-updates.js';
import { register as escalations } from './escalations.js';
import { register as postmortems } from './postmortems.js';
import { register as actionItems } from './action-items.js';
import { register as slo } from './slo.js';
import { register as maintenance } from './maintenance.js';
import { register as publicStatus } from './public.js';
import { register as metrics } from './metrics.js';
import { register as reportsResponseTimes } from './reports-response-times.js';
import { register as reportsVolume } from './reports-volume.js';
import { register as reportsIncidentsCsv } from './reports-incidents-csv.js';
import { register as reportsWeekly } from './reports-weekly.js';
import { register as probes } from './probes.js';
import { register as oncall } from './oncall.js';
import { register as webhooks } from './webhooks.js';
import { register as webhookDeliveries } from './webhook-deliveries.js';
import { register as channels } from './channels.js';

/** Mount order matters: several modules share a base path. healthz comes first. */
export const routeModules: readonly RegisterFn[] = [
  healthz,
  services,
  incidents,
  tags,
  timeline,
  incidentExport,
  publicUpdates,
  escalations,
  postmortems,
  actionItems,
  slo,
  maintenance,
  publicStatus,
  metrics,
  reportsResponseTimes,
  reportsVolume,
  reportsIncidentsCsv,
  reportsWeekly,
  probes,
  oncall,
  webhooks,
  webhookDeliveries,
  channels,
];
