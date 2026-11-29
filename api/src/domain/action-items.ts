// An action item is overdue when it is still open and due strictly before today.
// `today` is a UTC calendar day (YYYY-MM-DD); ISO dates compare correctly as text.
export const isOverdue = (item: { status: 'open' | 'done'; due_date: string }, today: string): boolean =>
  item.status === 'open' && item.due_date < today;
