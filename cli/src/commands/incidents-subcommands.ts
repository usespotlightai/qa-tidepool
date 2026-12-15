import type { Subcommand } from './incidents.js';
import { incidentsAck } from './incidents-ack.js';
import { incidentsCreate } from './incidents-create.js';
import { incidentsEdit } from './incidents-edit.js';
import { incidentsList } from './incidents-list.js';
import { incidentsNote } from './incidents-note.js';
import { incidentsOwner } from './incidents-owner.js';
import { incidentsReopen } from './incidents-reopen.js';
import { incidentsResolve } from './incidents-resolve.js';
import { incidentsShow } from './incidents-show.js';
import { incidentsTag } from './incidents-tag.js';
import { incidentsWatch } from './incidents-watch.js';

/** Subcommands of `tidepool incidents`. Later tasks add one import and one entry. */
export const incidentSubcommands: Subcommand[] = [incidentsList, incidentsShow, incidentsAck, incidentsResolve, incidentsReopen, incidentsNote, incidentsTag, incidentsOwner, incidentsCreate, incidentsWatch, incidentsEdit];
