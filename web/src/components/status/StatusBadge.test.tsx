import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ServiceStatus } from '../../api/types';
import { StatusBadge } from './StatusBadge';

describe('service StatusBadge', () => {
  it.each<ServiceStatus>(['operational', 'degraded', 'outage', 'maintenance'])(
    'renders %s',
    (status) => {
      render(<StatusBadge status={status} />);
      const el = screen.getByText(status);
      expect(el).toHaveClass('status-badge', `status-${status}`);
      expect(el).not.toHaveClass('badge');
    },
  );
});
