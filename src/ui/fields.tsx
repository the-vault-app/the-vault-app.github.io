import { ChevronsUpDown, Eye, EyeOff, Minus, Plus } from 'lucide-react';
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from 'react';
import { useLang } from '../app/lang';
import type { ISODate } from '../core/dates';
import { type Cents, formatMoney, type Lang, parseAmount } from '../core/money';
import { cx, IconButton } from './bits';

/** Rows of a form in one pane of glass. */
export const Fields = ({ children }: { children: ReactNode }) => <div className="tile flat fields">{children}</div>;

interface Shared {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null | undefined;
}

function Field({ label, hint, error, children, className }: Shared & { children: ReactNode; className?: string }) {
  return (
    <label className={cx('field', error && 'bad', className)}>
      <span className="field-label">
        {label}
        {error ? <small role="alert">{error}</small> : hint && <small>{hint}</small>}
      </span>
      {children}
    </label>
  );
}

export function TextField({ label, hint, error, value, onChange, focus, ...rest }: Shared & { value: string; onChange: (value: string) => void; focus?: boolean } & Omit<ComponentProps<'input'>, 'value' | 'onChange'>) {
  return (
    <Field label={label} hint={hint} error={error}>
      <input value={value} onChange={(event) => onChange(event.target.value)} autoComplete="off" enterKeyHint="done" data-autofocus={focus || undefined} {...rest} />
    </Field>
  );
}

/** `fresh`: a password you make up now, so the phone offers to remember it. */
export function PasswordField({ label, error, value, onChange, focus, fresh = false }: { label: ReactNode; error?: string | false | null; value: string; onChange: (value: string) => void; focus?: boolean; fresh?: boolean }) {
  const { t } = useLang();
  const [shown, setShown] = useState(false);
  return (
    <div className={cx('field password', error && 'bad')}>
      <label className="field-wrap">
        <span className="field-label">
          {label}
          {error && <small role="alert">{error}</small>}
        </span>
        <input type={shown ? 'text' : 'password'} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={fresh ? 'new-password' : 'current-password'} autoCapitalize="none" spellCheck={false} data-autofocus={focus || undefined} />
      </label>
      <IconButton className="bare" icon={shown ? EyeOff : Eye} size={18} label={shown ? t.backup.hide : t.backup.show} onClick={() => setShown(!shown)} />
    </div>
  );
}

const plain = (value: Cents | null, lang: Lang) => (value === null ? '' : formatMoney(value, lang).replace(/[$\s  ]+$|\$/g, '').trim());

interface MoneyFieldProps extends Shared {
  value: Cents | null;
  onChange: (value: Cents | null) => void;
  focus?: boolean;
  placeholder?: string;
  icon?: ReactNode;
  /** A bank account can be overdrawn. Phone number pads have no minus sign, so this adds a button. */
  signed?: string | false | undefined;
}

/** An amount typed with the phone's number pad. Understands "12.50" and "12,50". */
export function MoneyField({ label, hint, error, value, onChange, focus, placeholder, icon, signed }: MoneyFieldProps) {
  const { lang } = useLang();
  const [text, setText] = useState(() => plain(value, lang));
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setText(plain(value, lang));
  }, [value, lang]);
  return (
    <div className={cx('field', error && 'bad')}>
      <label className="field-wrap">
        {icon}
        <span className="field-label">
          {label}
          {error ? <small role="alert">{error}</small> : hint && <small>{hint}</small>}
        </span>
        <span className="money">
          {lang === 'en' && <span aria-hidden>$</span>}
          <input
            className="num"
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            placeholder={placeholder ?? '0'}
            value={text}
            size={Math.max(1, (text || placeholder || '0').length)}
            data-autofocus={focus || undefined}
            onFocus={(event) => {
              typing.current = true;
              event.target.select();
            }}
            onBlur={() => {
              typing.current = false;
              setText(plain(value, lang));
            }}
            onChange={(event) => {
              setText(event.target.value);
              onChange(event.target.value.trim() ? parseAmount(event.target.value) : null);
            }}
          />
          {lang === 'fr' && <span aria-hidden>$</span>}
        </span>
      </label>
      {signed && (
        <button type="button" className={cx('sign', value !== null && value < 0 && 'on')} aria-pressed={value !== null && value < 0} aria-label={signed} onClick={() => value && onChange(-value)}>
          −
        </button>
      )}
    </div>
  );
}

const numberIn = (text: string): number | null => {
  const number = Number(text.replace(',', '.').replace(/[^\d.]/g, ''));
  return text.trim() && Number.isFinite(number) ? number : null;
};

/** A plain number, such as an interest rate. */
export function NumberField({ label, hint, value, unit, onChange, onBlur }: Shared & { value: number | null; unit: string; onChange: (value: number | null) => void; onBlur?: () => void }) {
  const { lang } = useLang();
  const show = (number: number | null) => (number === null ? '' : number.toLocaleString(`${lang}-CA`, { maximumFractionDigits: 3 }));
  const [text, setText] = useState(() => show(value));
  return (
    <Field label={label} hint={hint}>
      <span className="money">
        <input
          className="num"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="0"
          value={text}
          size={Math.max(1, text.length)}
          onChange={(event) => {
            setText(event.target.value);
            onChange(numberIn(event.target.value));
          }}
          onBlur={() => {
            setText(show(value));
            onBlur?.();
          }}
        />
        <span aria-hidden>{unit}</span>
      </span>
    </Field>
  );
}

export function DateField({ label, hint, error, value, onChange, min, max }: Shared & { value: ISODate; onChange: (value: ISODate) => void; min?: ISODate; max?: ISODate }) {
  const { date } = useLang();
  return (
    <Field label={label} hint={hint} error={error}>
      <span className="pick">
        <span>{date(value, 'year')}</span>
        <ChevronsUpDown size={14} aria-hidden />
        <input type="date" value={value} min={min} max={max} onClick={(event) => event.currentTarget.showPicker?.()} onChange={(event) => event.target.value && onChange(event.target.value)} />
      </span>
    </Field>
  );
}

export function SelectField<T extends string>({ label, hint, value, options, onChange }: Shared & { value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <Field label={label} hint={hint}>
      <span className="pick">
        <span>{options.find((option) => option.value === value)?.label}</span>
        <ChevronsUpDown size={14} aria-hidden />
        <select value={value} onChange={(event) => onChange(event.target.value as T)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </span>
    </Field>
  );
}

interface StepperProps extends Shared {
  value: number;
  min: number;
  max: number;
  format: (value: number) => string;
  less: string;
  more: string;
  onChange: (value: number) => void;
}

export function Stepper({ label, hint, value, min, max, format, less, more, onChange }: StepperProps) {
  return (
    <div className="field">
      <span className="field-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className="stepper">
        <IconButton icon={Minus} label={less} disabled={value <= min} onClick={() => onChange(value - 1)} />
        <b className="num" aria-live="polite">
          {format(value)}
        </b>
        <IconButton icon={Plus} label={more} disabled={value >= max} onClick={() => onChange(value + 1)} />
      </span>
    </div>
  );
}
