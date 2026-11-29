import { makeTransition } from './incidents-transition.js';

export const incidentsResolve = makeTransition({ name: 'resolve', past: 'resolved', summary: 'Resolve an incident' });
