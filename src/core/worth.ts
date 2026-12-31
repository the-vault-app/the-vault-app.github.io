import type { Settings, Transaction } from '../data/model';
import type { Cents } from './money';
import { perWeek } from './schedule';
import type { Summary } from './summary';

/** What a price means to you: time at work, or how much of your week it takes. */
export type Worth = { minutes: number } | { share: number };

/** Never said of these: nobody weighs medicine against hours. */
const NEEDED: readonly string[] = ['groceries', 'health', 'debt', 'fees'];
const STEP = 15;

/** What an hour of work leaves in your bank. Null when it can't be known. */
export function perHour({ mode, pay, hoursAWeek, workPay }: Settings): number | null {
  if (!hoursAWeek || hoursAWeek <= 0) return null;
  const weekly = pay && perWeek(pay.cents, pay.cadence);
  const week = mode === 'pay' && weekly ? weekly : workPay || weekly;
  return week ? week / hoursAWeek : null;
}

export function worthOf(cents: Cents, { settings, week }: Pick<Summary, 'settings' | 'week'>): Worth | null {
  if (settings.worthOff || cents <= 0) return null;
  const hour = perHour(settings);
  if (hour) {
    const minutes = Math.round((cents / hour) * (60 / STEP)) * STEP;
    return minutes ? { minutes } : null;
  }
  const share = week.allowance > 0 ? cents / week.allowance : 0;
  return share >= 0.005 ? { share } : null;
}

/** The same for something you bought. Bills aren't a choice, so they say nothing. */
export function worthOfTx(tx: Transaction, summary: Summary): Worth | null {
  if (tx.kind !== 'expense' || tx.cents >= 0 || tx.source === 'adjustment' || summary.links.has(tx.id) || NEEDED.includes(tx.categoryId)) return null;
  const worth = worthOf(-tx.cents, summary);
  return worth && 'share' in worth && tx.date < summary.week.start ? null : worth;
}
