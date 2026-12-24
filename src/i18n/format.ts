import { diffDays, type ISODate } from '../core/dates';
import type { Lang } from '../core/money';

const STYLES = {
  /** Monday, November 4 */
  full: { weekday: 'long', month: 'long', day: 'numeric' },
  /** Nov 4 */
  short: { month: 'short', day: 'numeric' },
  /** Nov 4, 2030 */
  year: { month: 'short', day: 'numeric', year: 'numeric' },
  /** Monday */
  weekday: { weekday: 'long' },
  /** November */
  month: { month: 'long' },
  /** Nov 2030 */
  shortMonth: { month: 'short', year: 'numeric' },
  /** November 2030 */
  monthYear: { month: 'long', year: 'numeric' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

export type DateStyle = keyof typeof STYLES;

const made = new Map<string, Intl.DateTimeFormat>();

/** A day in words, starting with a capital. */
export function dateText(date: ISODate, lang: Lang, style: DateStyle): string {
  const key = `${lang}${style}`;
  let format = made.get(key);
  if (!format) {
    // "en-US" writes "Nov 4". "en-CA" would write "Nov. 4".
    format = new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-US', { ...STYLES[style], timeZone: 'UTC' });
    made.set(key, format);
  }
  const words = format.format(new Date(`${date}T00:00:00Z`));
  // A short date never breaks over two lines.
  const text = style === 'short' || style === 'year' || style === 'shortMonth' ? words.replaceAll(' ', '\u00a0') : words;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const CLOSE = {
  en: { 0: 'today', 1: 'tomorrow', [-1]: 'yesterday' },
  fr: { 0: 'aujourd’hui', 1: 'demain', [-1]: 'hier' },
} as const satisfies Record<Lang, Record<number, string>>;

/**
 * The shortest clear way to say a day: "tomorrow", "Friday", "Nov 15".
 * `on` fits after a verb ("due on Friday", "prévu le 15 nov."), `after` fits after words like "since" ("depuis le 15 nov.").
 */
export function nearDay(date: ISODate, today: ISODate, lang: Lang, form: 'plain' | 'on' | 'after' = 'plain'): string {
  const days = diffDays(today, date);
  if (days >= -1 && days <= 1) return CLOSE[lang][days as 0 | 1 | -1];
  if (days > 1 && days < 7) {
    const name = dateText(date, lang, 'weekday');
    if (lang === 'fr') return name.toLowerCase();
    return form === 'on' ? `on ${name}` : name;
  }
  const text = dateText(date, lang, Math.abs(days) > 300 ? 'year' : 'short');
  if (form === 'plain' || (lang === 'en' && form === 'after')) return text;
  return lang === 'fr' ? `le ${text}` : `on ${text}`;
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
