import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { createErrorReporter } from '../src/error-reports.js';

describe('error reports', () => {
  it('reports nothing without a DSN', () => {
    expect(createErrorReporter({})).toBeUndefined();
  });

  it('reports an unexpected error with its route, and no expected one', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reportError = vi.fn();
    const db = openDb(':memory:');
    const app = createApp(db, { reportError });
    expect((await app.request('/no-such-path')).status).toBe(404);
    expect(reportError).not.toHaveBeenCalled();
    db.close();
    expect((await app.request('/incidents')).status).toBe(500);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(expect.any(Error), 'GET /incidents');
    log.mockRestore();
  });
});
