/** Money is always whole cents. Out is negative. */
export type Cents = number;
export type Lang = 'en' | 'fr';

const MINUS = '−';

/** Reads an amount typed by hand or printed on a statement, in French or English. */
export function parseAmount(text: string): Cents | null {
  let s = text.replace(/[\s  $]/g, '').replace(/[−‒–—]/g, '-');
  let negative = false;
  if (/cr$/i.test(s)) {
    negative = true;
    s = s.slice(0, -2);
  }
  if (/^\(.+\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.endsWith('-')) {
    negative = true;
    s = s.slice(0, -1);
  }
  const match = /^(\d*|\d{1,3}([.,])\d{3}(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/.exec(s);
  // The same mark can't separate both thousands and cents.
  if (!match || (match[2] && match[2] === match[3])) return null;
  const whole = (match[1] ?? '').replace(/[.,]/g, '');
  const part = match[4] ?? '';
  if (!whole && !part) return null;
  const cents = Number(whole || '0') * 100 + Number(part.padEnd(2, '0') || '0');
  return negative && cents !== 0 ? -cents : cents;
}

const formatters = new Map<string, Intl.NumberFormat>();
function formatter(lang: Lang, cents: boolean): Intl.NumberFormat {
  const key = `${lang}${cents}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', {
      style: 'currency',
      currency: 'CAD',
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: cents ? 2 : 0,
      maximumFractionDigits: cents ? 2 : 0,
    });
    formatters.set(key, found);
  }
  return found;
}

export interface MoneyOptions {
  /** false shows whole dollars, rounded down so it never promises money that isn't there. */
  cents?: boolean;
  sign?: 'auto' | 'always' | 'never';
}

export function formatMoney(value: Cents, lang: Lang, { cents = true, sign = 'auto' }: MoneyOptions = {}): string {
  const size = Math.abs(value);
  const shown = formatter(lang, cents).format(cents ? size / 100 : Math.floor(size / 100));
  if (sign === 'never') return shown;
  if (value < 0) return MINUS + shown;
  return sign === 'always' && value > 0 ? `+${shown}` : shown;
}

export const sum = (values: Iterable<Cents>): Cents => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};
