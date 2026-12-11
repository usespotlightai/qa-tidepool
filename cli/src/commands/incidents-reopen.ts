import { makeTransition } from './incidents-transition.js';

export const incidentsReopen = makeTransition({ name: 'reopen', past: 'reopened', summary: 'Reopen a resolved incident' });
