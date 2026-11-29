import { describe, expect, it } from 'vitest';
import { isOverdue } from '../src/domain/action-items.js';

describe('isOverdue', () => {
  it('open and due before today is overdue', () => {
    expect(isOverdue({ status: 'open', due_date: '2026-06-14' }, '2026-06-15')).toBe(true);
  });
  it('due today or later is not overdue', () => {
    expect(isOverdue({ status: 'open', due_date: '2026-06-15' }, '2026-06-15')).toBe(false);
    expect(isOverdue({ status: 'open', due_date: '2026-06-16' }, '2026-06-15')).toBe(false);
  });
  it('done is never overdue', () => {
    expect(isOverdue({ status: 'done', due_date: '2020-01-01' }, '2026-06-15')).toBe(false);
  });
});
