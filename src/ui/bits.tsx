import { ChevronRight, type LucideIcon } from 'lucide-react';
import { type ComponentProps, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { buzz } from '../app/prefs';
import { toneOf } from '../core/budgets';
import type { Cents } from '../core/money';

export const cx = (...names: (string | false | null | undefined)[]): string => names.filter(Boolean).join(' ');

/** A pane of frosted glass. `i` is its place in the entrance, one after the other. */
export function Tile({ i = 0, flat, className, style, ...rest }: ComponentProps<'div'> & { i?: number; flat?: boolean }) {
  return <div className={cx('tile', flat && 'flat', className)} style={{ '--i': i, ...style }} {...rest} />;
}

export function Button({ kind = 'main', small, className, onClick, ...rest }: ComponentProps<'button'> & { kind?: 'main' | 'glass' | 'plain' | 'danger'; small?: boolean }) {
  return (
    <button
      type="button"
      className={cx('btn', kind, small && 'small', className)}
      onClick={(event) => {
        buzz();
        onClick?.(event);
      }}
      {...rest}
    />
  );
}

/** A round button with only an icon. `label` is what screen readers say. */
export function IconButton({ icon: Icon, label, size = 20, className, onClick, ...rest }: Omit<ComponentProps<'button'>, 'children'> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <button
      type="button"
      className={cx('iconbtn', className)}
      aria-label={label}
      onClick={(event) => {
        buzz();
        onClick?.(event);
      }}
      {...rest}
    >
      <Icon size={size} strokeWidth={1.9} aria-hidden />
    </button>
  );
}

export function Disc({ icon: Icon, tone }: { icon: LucideIcon; tone?: 'gold' | 'amber' | 'red' | 'quiet' | undefined }) {
  return (
    <span className={cx('disc', tone)} aria-hidden>
      <Icon size={19} strokeWidth={1.9} />
    </span>
  );
}

interface RowProps {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  valueSub?: ReactNode;
  onClick?: (() => void) | undefined;
  chevron?: boolean;
  className?: string;
}

export function Row({ icon, title, sub, value, valueSub, onClick, chevron = false, className }: RowProps) {
  const inside = (
    <>
      {icon}
      <span className="row-text">
        <span className="row-title">{title}</span>
        {sub && <span className="row-sub">{sub}</span>}
      </span>
      {(value !== undefined || valueSub) && (
        <span className="row-value num">
          <span>{value}</span>
          {valueSub && <span className="row-sub">{valueSub}</span>}
        </span>
      )}
      {chevron && <ChevronRight className="chevron" size={17} aria-hidden />}
    </>
  );
  return onClick ? (
    <button type="button" className={cx('row', className)} onClick={onClick}>
      {inside}
    </button>
  ) : (
    <div className={cx('row', className)}>{inside}</div>
  );
}

/** Fills up as money is used. Amber near the limit, then red. `good` stays gold: filling up is the point. */
export function Meter({ used, limit, label, good = false }: { used: Cents; limit: Cents; label: string; good?: boolean }) {
  const share = limit > 0 ? Math.min(1, Math.max(0, used / limit)) : used > 0 ? 1 : 0;
  return (
    <span className={cx('meter', !good && toneOf(used, limit))} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
      <i style={{ width: `${share * 100}%` }} />
    </span>
  );
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.visibilityState === 'hidden';

/** Counts up to the number, and from the old one to the new one when it changes. */
export function CountUp({ value, format }: { value: number; format: (value: number) => string }) {
  const [shown, setShown] = useState(() => (still() ? value : 0));
  const from = useRef(shown);
  useEffect(() => {
    const start = from.current;
    if (start === value || still()) {
      from.current = value;
      setShown(value);
      return;
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function step(time) {
      const t = Math.min(1, Math.max(0, time - began) / 750);
      from.current = t === 1 ? value : Math.round(start + (value - start) * (1 - (1 - t) ** 4));
      setShown(from.current);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return (
    <>
      <span aria-hidden>{format(shown)}</span>
      <span className="sr">{format(value)}</span>
    </>
  );
}

interface SegmentedProps<T extends string | number> {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

export function Segmented<T extends string | number>({ label, value, options, onChange }: SegmentedProps<T>) {
  const at = Math.max(0, options.findIndex((option) => option.value === value));
  const pick = (index: number) => {
    const next = options[(index + options.length) % options.length]!;
    if (next.value === value) return;
    buzz();
    onChange(next.value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    pick(at + step);
    const buttons = event.currentTarget.querySelectorAll('button');
    buttons[(at + step + options.length) % options.length]?.focus();
  };
  return (
    <div className="seg" role="radiogroup" aria-label={label} style={{ '--n': options.length, '--at': at }} onKeyDown={onKeyDown}>
      {options.map((option, index) => (
        <button key={option.value} type="button" role="radio" aria-checked={index === at} tabIndex={index === at ? 0 : -1} onClick={() => pick(index)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SwitchRow({ icon, title, sub, on, disabled, onChange }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      className="row"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => {
        buzz();
        onChange(!on);
      }}
    >
      {icon}
      <span className="row-text">
        <span className="row-title">{title}</span>
        {sub && <span className="row-sub">{sub}</span>}
      </span>
      <span className="switch" aria-hidden />
    </button>
  );
}

export function Chip({ on, className, onClick, ...rest }: ComponentProps<'button'> & { on?: boolean }) {
  return (
    <button
      type="button"
      className={cx('chip', on && 'on', className)}
      aria-pressed={on}
      onClick={(event) => {
        buzz();
        onClick?.(event);
      }}
      {...rest}
    />
  );
}

export function Section({ title, aside, children, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('section', className)}>
      {title && (
        <header className="section-head">
          <h2>{title}</h2>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

export function Empty({ icon, title, text, children }: { icon: LucideIcon; title: string; text: string; children?: ReactNode }) {
  return (
    <Tile className="empty">
      <Disc icon={icon} tone="gold" />
      <h2>{title}</h2>
      <p className="mute">{text}</p>
      {children}
    </Tile>
  );
}

export const Spinner = ({ label }: { label: string }) => (
  <span className="spinner" role="status">
    <span className="sr">{label}</span>
  </span>
);
