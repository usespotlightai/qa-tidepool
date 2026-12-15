export function UptimeRangeSelect({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  return (
    <select aria-label="Uptime range" value={days} onChange={(e) => onChange(Number(e.target.value))}>
      <option value={30}>30 days</option>
      <option value={90}>90 days</option>
    </select>
  );
}
