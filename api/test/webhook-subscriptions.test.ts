import { describe, expect, it } from 'vitest';
import { generateSecret, toApi, type SubscriptionRow } from '../src/webhook-subscriptions.js';

const row: SubscriptionRow = {
  id: 7,
  url: 'https://example.com/hook',
  secret: 'stored-secret-value-that-must-not-leak',
  event_types: JSON.stringify(['incident.created', 'budget.alert']),
  service_id: 3,
  paused: 1,
  description: 'pager',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
};

describe('toApi', () => {
  it('never returns the secret', () => {
    const out = toApi(row);
    expect(out).not.toHaveProperty('secret');
    expect(JSON.stringify(out)).not.toContain(row.secret);
    expect(out.secret_set).toBe(true);
  });

  it('parses the stored event types', () => {
    expect(toApi(row).event_types).toEqual(['incident.created', 'budget.alert']);
  });

  it('maps paused to a boolean', () => {
    expect(toApi(row).paused).toBe(true);
    expect(toApi({ ...row, paused: 0 }).paused).toBe(false);
  });
});

describe('generateSecret', () => {
  it('returns 64 hex characters', () => {
    expect(generateSecret()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs on each call', () => {
    const secrets = new Set(Array.from({ length: 20 }, () => generateSecret()));
    expect(secrets.size).toBe(20);
  });
});
