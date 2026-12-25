import type { ReactNode } from 'react';
import { buzz } from '../app/prefs';
import type { Cents } from '../core/money';

/** Moves from stop to stop. `children` are the two ends, under it. */
export function Slider({ label, stops, value, format, onPick, children }: { label: string; stops: readonly Cents[]; value: Cents; format: (cents: Cents) => string; onPick: (cents: Cents, at: number) => void; children: ReactNode }) {
  const last = stops.length - 1;
  const over = stops.findIndex((stop) => stop >= value);
  const at = over < 0 ? last : over;
  if (last < 1) return null;
  return (
    <>
      <input
        type="range"
        className="slider"
        aria-label={label}
        aria-valuetext={format(stops[at]!)}
        min={0}
        max={last}
        value={at}
        style={{ '--at': at / last }}
        onChange={(event) => {
          const to = Number(event.target.value);
          buzz(4);
          onPick(stops[to]!, to);
        }}
      />
      <p className="between mute small num">{children}</p>
    </>
  );
}
