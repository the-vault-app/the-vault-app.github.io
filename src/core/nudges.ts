import type { Account, Recurring, Transaction, VaultData } from '../data/model';
import { addDays, diffDays, type ISODate } from './dates';
import type { Cents } from './money';
import { cadenceDays } from './schedule';
import type { Bill, Summary } from './summary';

/** Something Home should bring up. The most pressing comes first. */
export type Nudge =
  | { id: 'short'; date: ISODate; cents: Cents; bill: Bill | null }
  | { id: 'payday'; date: ISODate; cents: Cents; typedAfter: boolean }
  | { id: 'check'; why: 'week' | 'old' }
  | { id: 'card-bill'; card: Account }
  | { id: 'minimum'; card: Account; due: ISODate; asked: Cents }
  | { id: 'start-pay'; tx: Transaction }
  | { id: 'stop-pay'; since: ISODate }
  | { id: 'stretch'; target: ISODate }
  | { id: 'sort'; tx: Transaction; count: number }
  | { id: 'repeats'; count: number }
  | { id: 'gone'; repeat: Recurring; since: ISODate }
  | { id: 'import' }
  | { id: 'backup'; before: boolean };

const BACKUP_DAYS = 30;
/** After this many days of typing things in, there is something to lose. */
const TYPING_DAYS = 7;
const DAY = 86_400_000;

export function nudges(data: VaultData, summary: Summary, now: number): Nudge[] {
  const { settings, week, today, accounts, txs, bills, suggestions, repeats, payday } = summary;
  const found: Nudge[] = [];
  const spending = accounts.filter(({ account }) => account.spendable);

  if (week.short && spending.length) {
    const { date, cents } = week.short;
    found.push({ id: 'short', date, cents, bill: bills.find(({ status, due }) => (status === 'due' && due === date) || (status === 'late' && date === today)) ?? null });
  }
  if (payday) found.push({ id: 'payday', ...payday });
  if (spending.length && settings.checkedWeek !== week.start) {
    found.push({ id: 'check', why: spending.some(({ account, age }) => account.balanceFrom === 'statement' && age > 7) ? 'old' : 'week' });
  }

  // Old card debt is kept out of the number, so its monthly payment has to be in it.
  const unplanned = accounts.find(({ account, card }) => card && card.carried > 0 && ![...data.recurring.values()].some(({ debtId }) => debtId === account.id));
  if (unplanned) found.push({ id: 'card-bill', card: unplanned.account });

  const raised = summary.debts.find((debt) => debt.raised);
  if (raised) found.push({ id: 'minimum', card: raised.account, ...raised.raised! });

  const lastPay = txs.find((tx) => tx.kind === 'income' && tx.incomeType === 'pay');
  if (settings.mode === 'savings') {
    if (lastPay && lastPay.date >= settings.modeSince && diffDays(lastPay.date, today) <= 14) found.push({ id: 'start-pay', tx: lastPay });
    if (diffDays(today, settings.target) <= 21) found.push({ id: 'stretch', target: settings.target });
  } else if (settings.pay) {
    const since = lastPay && lastPay.date > settings.modeSince ? lastPay.date : settings.modeSince;
    if (diffDays(since, today) > 2 * cadenceDays(settings.pay.cadence) + 3) found.push({ id: 'stop-pay', since });
  }

  const unsure = txs.filter((tx) => tx.unsure && tx.date >= addDays(today, -60));
  if (unsure.length) found.push({ id: 'sort', tx: unsure[0]!, count: unsure.length });
  if (suggestions.length) found.push({ id: 'repeats', count: suggestions.length });
  const gone = repeats.find((view) => view.missingSince);
  if (gone) found.push({ id: 'gone', repeat: gone.repeat, since: gone.missingSince! });
  const toLose = data.import.size > 0 || txs.some((tx) => now - tx.createdAt > TYPING_DAYS * DAY);
  if (toLose && (!settings.lastBackupAt || now - settings.lastBackupAt > BACKUP_DAYS * DAY)) found.push({ id: 'backup', before: !!settings.lastBackupAt });
  if (!data.import.size) found.push({ id: 'import' });

  return found.filter(({ id }) => id === 'short' || !(settings.snoozed[id] && settings.snoozed[id] > today));
}
