import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeVolume } from '../test-utils';
import { VolumeChart } from './VolumeChart';

describe('VolumeChart', () => {
  it('renders one stack per week with proportional segments, omitting zeros', () => {
    const { weeks } = makeVolume();
    render(<VolumeChart weeks={weeks} />);
    const w1 = screen.getByTestId('week-2026-11-02');
    const rects = w1.querySelectorAll('rect');
    expect(rects).toHaveLength(2);
    const h1 = Number(rects[0]?.getAttribute('height'));
    const h2 = Number(rects[1]?.getAttribute('height'));
    expect(h1).toBeCloseTo(h2 * 3);
    expect(rects[0]?.getAttribute('class')).toBe('sev-SEV1');
    expect(within(w1).getByText('2026-11-02 SEV1: 3', { selector: 'title' })).toBeInTheDocument();
    expect(screen.getByTestId('week-2026-11-09').querySelectorAll('rect')).toHaveLength(2);
    expect(screen.getByText('2026-11-09', { selector: 'text' })).toBeInTheDocument();
  });

  it('has a legend, accessible name and hidden table', () => {
    render(<VolumeChart weeks={makeVolume().weeks} />);
    expect(screen.getByRole('img', { name: /^Incidents per week by severity 2026-11-02: SEV1 3/ })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Severity legend' })).getAllByRole('listitem')).toHaveLength(4);
    const row = screen.getByRole('cell', { name: '2026-11-02' }).closest('tr') as HTMLElement;
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['2026-11-02', '3', '1', '0', '0', '4']);
  });

  it('renders with all-zero weeks', () => {
    render(<VolumeChart weeks={[{ week_start: '2026-11-02', total: 0, by_severity: { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 } }]} />);
    expect(screen.getByTestId('week-2026-11-02').querySelectorAll('rect')).toHaveLength(0);
  });
});
