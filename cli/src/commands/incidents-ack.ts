import { makeTransition } from './incidents-transition.js';

export const incidentsAck = makeTransition({ name: 'ack', past: 'acknowledged', summary: 'Acknowledge an incident' });
