import type { Subcommand } from './incidents.js';
import { incidentsList } from './incidents-list.js';

/** Subcommands of `tidepool incidents`. Later tasks add one import and one entry. */
export const incidentSubcommands: Subcommand[] = [incidentsList];
