import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BudgetBar, budgetUsedPercent } from './BudgetBar';

describe('BudgetBar', () => {
  it('renders normal case with correct progress and status', () => {
    const { container } = render(<BudgetBar name="test" used={3600} total={14400} remaining={10800} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '25');
    expect(progressBar).toHaveAttribute('aria-valuetext', '25% used, Remaining: 3h');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '25%' });

    expect(screen.getByText('1h / 4h')).toBeInTheDocument();
    expect(screen.getByText('Remaining: 3h')).toBeInTheDocument();

    const wrapper = progressBar.closest('.budget');
    expect(wrapper).toHaveClass('budget');
    expect(wrapper).not.toHaveClass('over');
  });

  it('renders exhausted case at 100% with Budget exhausted status', () => {
    const { container } = render(<BudgetBar name="test" used={3600} total={3600} remaining={0} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '100');
    expect(progressBar).toHaveAttribute('aria-valuetext', '100% used, Budget exhausted');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '100%' });

    expect(screen.getByText('1h / 1h')).toBeInTheDocument();
    expect(screen.getByText('Budget exhausted')).toBeInTheDocument();

    const wrapper = progressBar.closest('.budget');
    expect(wrapper).toHaveClass('budget');
    expect(wrapper).not.toHaveClass('over');
  });

  it('renders over budget case with clamped fill and over class', () => {
    const { container } = render(<BudgetBar name="test" used={7200} total={3600} remaining={-3600} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '100');
    expect(progressBar).toHaveAttribute('aria-valuetext', '100% used, Over budget by 1h');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '100%' });

    expect(screen.getByText('2h / 1h')).toBeInTheDocument();
    expect(screen.getByText('! Over budget by 1h')).toBeInTheDocument();

    const wrapper = progressBar.closest('.budget');
    expect(wrapper).toHaveClass('budget');
    expect(wrapper).toHaveClass('over');
  });

  it('handles zero total with used > 0 (over budget)', () => {
    const { container } = render(<BudgetBar name="test" used={1000} total={0} remaining={-1000} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '100');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '100%' });

    const wrapper = progressBar.closest('.budget');
    expect(wrapper).toHaveClass('over');

    // Ensure no NaN or Infinity in output
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
  });

  it('handles zero total with zero used (pins current behaviour)', () => {
    const { container } = render(<BudgetBar name="test" used={0} total={0} remaining={0} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '0');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '0%' });

    expect(screen.getByText('Budget exhausted')).toBeInTheDocument();
  });

  it('rounds percentage correctly', () => {
    const { container } = render(<BudgetBar name="test" used={1} total={3} remaining={2} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '33');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    // 1/3 * 100 = 33.333...%
    expect(fill.style.width).toMatch(/^33\.33/);

    expect(screen.getByText('Remaining: 2s')).toBeInTheDocument();
  });

  it('renders partial budget with zero usage', () => {
    const { container } = render(<BudgetBar name="test" used={0} total={1000} remaining={1000} />);

    const progressBar = screen.getByRole('progressbar', { name: 'Error budget used for test' });
    expect(progressBar).toHaveAttribute('aria-valuenow', '0');

    const fill = container.querySelector('.budget-fill') as HTMLElement;
    expect(fill).toHaveStyle({ width: '0%' });

    expect(screen.getByText('0s / 16m 40s')).toBeInTheDocument();
    expect(screen.getByText('Remaining: 16m 40s')).toBeInTheDocument();

    const wrapper = progressBar.closest('.budget');
    expect(wrapper).not.toHaveClass('over');
  });
});

describe('budgetUsedPercent', () => {
  it('is the used share of the total, unclamped', () => {
    expect(budgetUsedPercent(300, 600)).toBe(50);
    expect(budgetUsedPercent(1320, 600)).toBeCloseTo(220);
  });

  it('handles a zero total without NaN', () => {
    expect(budgetUsedPercent(0, 0)).toBe(0);
    expect(budgetUsedPercent(5, 0)).toBe(100);
  });
});
