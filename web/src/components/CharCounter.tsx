const COUNTER_ANNOUNCE_AT = 100;

export function CharCounter({ id, length, max }: { id: string; length: number; max: number }) {
  const remaining = max - length;
  return (
    <small id={id} className="char-counter" aria-live={remaining <= COUNTER_ANNOUNCE_AT ? 'polite' : 'off'}>
      {remaining} characters remaining
    </small>
  );
}
