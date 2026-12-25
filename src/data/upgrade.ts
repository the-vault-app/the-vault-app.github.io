import { addDays, type ISODate, maxDate, weekStartOf } from '../core/dates';
import { isOperation } from '../core/merchants';
import { summarize } from '../core/summary';
import type { Moment } from './actions';
import { type Change, type Goal, put, type VaultData } from './model';

/** Always the same one, so closing the app half way can't make two. */
const SAVINGS = 'savings';

/** Until 1.1.0 "Put away each week" was a setting that only worked next to a pay. Now it's a goal, and the weekly number stays what it was. */
export function savingsToGoal(data: VaultData, { today, now }: Moment): Change[] {
  const settings = data.settings.get('settings');
  if (!settings?.weeklySavings) return [];
  const { weeklySavings: weekly, weekStartsOn } = settings;
  const done = put('settings', { ...settings, weeklySavings: 0 });
  if (settings.mode !== 'pay' || !settings.pay || data.goal.has(SAVINGS)) return [done];

  const { txs, accounts, payTooLow } = summarize(data, today);
  const goal: Goal = { id: SAVINGS, name: '', saved: 0, createdAt: now };
  // Next to a pay that doesn't cover the bills it did nothing.
  if (payTooLow) return [put('goal', goal), done];

  // What left this week for an account like your TFSA counted for it. The weeks before were planned with all of it.
  const week = weekStartOf(today, weekStartsOn);
  const spendable = new Set(accounts.filter(({ account }) => account.spendable).map(({ account }) => account.id));
  const sent = txs.filter((tx) => tx.date >= week && tx.cents < 0 && tx.kind === 'transfer' && !isOperation(tx.merchant) && spendable.has(tx.accountId));
  const cents = Math.min(weekly, sent.reduce((sum, tx) => sum - tx.cents, 0));
  const first = maxDate(addDays(week, -28), weekStartOf(settings.modeSince, weekStartsOn));
  const before: ISODate[] = [28, 21, 14, 7].map((days) => addDays(week, -days)).filter((date) => date >= first);
  const puts = [...before.map((date) => ({ week: date, cents: weekly, most: weekly })), { week, cents, most: weekly }];
  return [put('goal', { ...goal, weekly, puts, ...(cents === weekly && { answered: week }) }), done];
}
