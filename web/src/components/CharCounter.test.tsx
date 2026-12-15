import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CharCounter } from './CharCounter';

describe('CharCounter', () => {
  it('shows characters remaining', () => {
    render(<CharCounter id="test-counter" length={5} max={10} />);
    expect(screen.getByText('5 characters remaining')).toBeInTheDocument();
  });

  it('calculates remaining correctly with custom max', () => {
    render(<CharCounter id="test-counter" length={1900} max={2000} />);
    expect(screen.getByText('100 characters remaining')).toBeInTheDocument();
  });

  it('has aria-live off when above 100 remaining', () => {
    render(<CharCounter id="test-counter" length={5} max={110} />);
    expect(screen.getByText('105 characters remaining')).toHaveAttribute('aria-live', 'off');
  });

  it('has aria-live polite when at 100 remaining', () => {
    render(<CharCounter id="test-counter" length={1900} max={2000} />);
    expect(screen.getByText('100 characters remaining')).toHaveAttribute('aria-live', 'polite');
  });

  it('has aria-live polite when below 100 remaining', () => {
    render(<CharCounter id="test-counter" length={1950} max={2000} />);
    expect(screen.getByText('50 characters remaining')).toHaveAttribute('aria-live', 'polite');
  });

  it('renders with the provided id', () => {
    render(<CharCounter id="custom-id" length={5} max={10} />);
    expect(screen.getByText('5 characters remaining')).toHaveAttribute('id', 'custom-id');
  });
});
