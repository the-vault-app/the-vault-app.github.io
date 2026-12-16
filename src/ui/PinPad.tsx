import { Delete } from 'lucide-react';
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useLang } from '../app/lang';
import { buzz } from '../app/prefs';
import { cx } from './bits';

const LENGTH = 6;

interface Props {
  title: string;
  text?: ReactNode;
  /** A message from outside, such as how long to wait. */
  notice?: string | null;
  disabled?: boolean;
  /** The free spot at the bottom left. */
  corner?: ReactNode;
  /** Called with the 6 digits. Answers with what went wrong, or null. */
  onDone: (pin: string) => Promise<string | null>;
}

export function PinPad({ title, text, notice, disabled = false, corner, onDone }: Props) {
  const { t } = useLang();
  const typed = useRef('');
  const [length, setLength] = useState(0);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<{ text: string; times: number } | null>(null);

  const set = (digits: string) => {
    typed.current = digits;
    setLength(digits.length);
  };
  const press = async (key: string) => {
    if (busy || disabled) return;
    if (key === 'Backspace') {
      set(typed.current.slice(0, -1));
      return;
    }
    if (typed.current.length >= LENGTH) return;
    buzz();
    setWrong(null);
    set(typed.current + key);
    if (typed.current.length < LENGTH) return;
    setBusy(true);
    // Lets the last dot show before the phone gets busy.
    await new Promise((done) => setTimeout(done, 60));
    const problem = await onDone(typed.current).catch(() => t.go.saveFailed);
    set('');
    setBusy(false);
    if (problem) {
      buzz([30, 40, 30]);
      setWrong((before) => ({ text: problem, times: (before?.times ?? 0) + 1 }));
    }
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement) return;
    if (/^\d$/.test(event.key) || event.key === 'Backspace') void press(event.key);
  });
  // Before the pad is even painted, so a fast first digit isn't lost.
  useLayoutEffect(() => {
    const listen = (event: KeyboardEvent) => onKeyDown(event);
    addEventListener('keydown', listen);
    return () => removeEventListener('keydown', listen);
  }, []);

  const message = notice ?? wrong?.text;
  return (
    <div className="pin">
      <h1>{title}</h1>
      <p className={cx('pin-text', message && 'bad')} role="status">
        {message ?? text ?? ' '}
      </p>
      <div key={wrong?.times} className={cx('dots', busy && 'busy', wrong && 'shake')} role="img" aria-label={busy ? t.pin.checking : t.pin.digits(length)}>
        {Array.from({ length: LENGTH }, (_, i) => (
          <i key={i} className={i < length ? 'on' : undefined} />
        ))}
      </div>
      <div className="pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button key={digit} type="button" className="key" disabled={disabled} onClick={() => void press(digit)}>
            {digit}
          </button>
        ))}
        <span className="pad-corner">{corner}</span>
        <button type="button" className="key" disabled={disabled} onClick={() => void press('0')}>
          0
        </button>
        <button type="button" className="key bare" disabled={disabled || !length} aria-label={t.go.erase} onClick={() => void press('Backspace')}>
          <Delete size={26} strokeWidth={1.7} aria-hidden />
        </button>
      </div>
    </div>
  );
}
