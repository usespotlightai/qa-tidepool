import { formatDuration } from '../format';

interface Props {
  name: string;
  used: number;
  total: number;
  remaining: number;
}

export function budgetUsedPercent(used: number, total: number): number {
  return total > 0 ? (used / total) * 100 : used > 0 ? 100 : 0;
}

export function BudgetBar({ name, used, total, remaining }: Props) {
  const pct = budgetUsedPercent(used, total);
  const fill = Math.min(pct, 100);
  const over = remaining < 0;
  const status = over
    ? `Over budget by ${formatDuration(remaining)}`
    : remaining === 0
      ? 'Budget exhausted'
      : `Remaining: ${formatDuration(remaining)}`;
  return (
    <div className={over ? 'budget over' : 'budget'}>
      <div
        className="budget-bar"
        role="progressbar"
        aria-label={`Error budget used for ${name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill)}
        aria-valuetext={`${Math.round(fill)}% used, ${status}`}
      >
        <div className="budget-fill" style={{ width: `${fill}%` }} />
      </div>
      <div className="budget-text">
        {formatDuration(used)} / {formatDuration(total)}
      </div>
      <div className="budget-text">{over ? `! ${status}` : status}</div>
    </div>
  );
}
