import type { ISODate } from '../core/dates';
import { type Cents, formatMoney, type Lang, type MoneyOptions } from '../core/money';
import { en, type Words } from '../i18n/en';
import { dateText, type DateStyle, nearDay } from '../i18n/format';
import { fr } from '../i18n/fr';
import { usePrefs } from './prefs';

const make = (lang: Lang, t: Words) => ({
  lang,
  t,
  money: (cents: Cents, options?: MoneyOptions) => formatMoney(cents, lang, options),
  /** Whole dollars, rounded down. */
  dollars: (cents: Cents) => formatMoney(cents, lang, { cents: false }),
  date: (date: ISODate, style: DateStyle = 'short') => dateText(date, lang, style),
  near: (date: ISODate, today: ISODate, form?: 'plain' | 'on' | 'after') => nearDay(date, today, lang, form),
});

const voices = { en: make('en', en), fr: make('fr', fr) };
export type Voice = ReturnType<typeof make>;

/** The words, amounts and dates of the language you picked. */
export const useLang = (): Voice => voices[usePrefs().lang];
