export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

// Compact absolute duration with at most the two largest units, e.g. "1h 5m". The caller adds any sign.
export function formatDuration(seconds: number): string {
  let rest = Math.round(Math.abs(seconds));
  const units: [string, number][] = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]];
  const parts: string[] = [];
  for (const [label, size] of units) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0 && parts.length < 2) parts.push(`${n}${label}`);
  }
  return parts.length > 0 ? parts.join(' ') : '0s';
}

export function formatOptionalDuration(seconds: number | null): string {
  return seconds === null ? 'n/a' : formatDuration(seconds);
}

// "YYYY-MM-DD HH:mm UTC" for an ISO timestamp.
export function formatUtc(iso: string): string {
  return `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
