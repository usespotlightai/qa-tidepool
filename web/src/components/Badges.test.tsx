import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DeliveryStatus, IncidentStatus, MaintenanceState, Severity } from '../api/types';
import {
  DeliveryStatusBadge,
  MaintenanceStateBadge,
  SeverityBadge,
  StatusBadge,
  TagChips,
} from './Badges';

describe('SeverityBadge', () => {
  it.each<Severity>(['SEV1', 'SEV2', 'SEV3', 'SEV4'])('renders %s', (severity) => {
    render(<SeverityBadge severity={severity} />);
    const el = screen.getByText(severity);
    expect(el).toHaveClass('badge', `sev-${severity}`);
  });
});

describe('StatusBadge', () => {
  it.each<IncidentStatus>(['triggered', 'acknowledged', 'resolved'])('renders %s', (status) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(status)).toHaveClass('badge', `status-${status}`);
  });
});

describe('MaintenanceStateBadge', () => {
  it.each<MaintenanceState>(['scheduled', 'active', 'completed', 'canceled'])(
    'renders %s',
    (state) => {
      render(<MaintenanceStateBadge state={state} />);
      expect(screen.getByText(state)).toHaveClass('badge', `maint-${state}`);
    },
  );
});

describe('DeliveryStatusBadge', () => {
  it.each<DeliveryStatus>(['pending', 'succeeded', 'failed'])('renders %s', (status) => {
    render(<DeliveryStatusBadge status={status} />);
    expect(screen.getByText(status)).toHaveClass('badge', `delivery-${status}`);
  });
});

describe('TagChips', () => {
  it('renders one chip per tag, in order', () => {
    render(<TagChips tags={['a', 'b']} />);
    const items = screen.getByRole('list', { name: 'Tags' }).querySelectorAll('li');
    expect([...items].map((li) => li.textContent)).toEqual(['a', 'b']);
    items.forEach((li) => expect(li).toHaveClass('badge', 'tag'));
  });

  it('renders nothing for an empty list', () => {
    const { container } = render(<TagChips tags={[]} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('list')).toBeNull();
  });
});
