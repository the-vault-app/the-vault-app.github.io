import type { Account, Recurring, Transaction, VaultData } from '../data/model';
import { type Alert, alerts } from './alerts';
import { addDays, diffDays, type ISODate, todayISO } from './dates';
import { comingBack, coverFor, type GoalView, mayHaveFelt } from './goals';
import { type Cents, sum } from './money';
import { noSpendOf } from './nospend';
import { cadenceDays } from './schedule';
import type { Bill, Summary } from './summary';
import { type WishView, wishViews } from './wishes';

/** Something Home should bring up. The most pressing comes first. */
export type Nudge =
  | { id: 'short'; date: ISODate; cents: Cents; bill: Bill | null; cover: { view: GoalView; cents: Cents } | null }
  | { id: 'payday'; date: ISODate; cents: Cents; typedAfter: boolean }
  | { id: 'fetch'; age: number }
  | { id: 'check'; why: 'week' | 'old' }
  /** `unsure`: a balance you typed may already be without this money. */
  | { id: 'goals'; goals: GoalView[]; cents: Cents; unsure: boolean }
  | { id: 'found'; tx: Transaction; goals: GoalView[] }
  | { id: 'goal-back'; view: GoalView; unsure: boolean }
  | { id: 'goal-date'; view: GoalView }
  | { id: 'card-bill'; card: Account }
  | { id: 'minimum'; card: Account; due: ISODate; asked: Cents }
  | { id: 'start-pay'; tx: Transaction }
  | { id: 'stop-pay'; since: ISODate }
  | Habit
  | { id: 'stretch'; target: ISODate }
  | { id: 'sort'; tx: Transaction; count: number }
  | { id: 'repeats'; count: number }
  | { id: 'gone'; repeat: Recurring; since: ISODate }
  | { id: 'import' }
  | { id: 'backup'; before: boolean };

/** What your habits bring up. Never more than one at a time. */
export type Habit =
  | { id: 'alert'; alert: Alert }
  | { id: 'wish'; view: WishView }
  /** The longest without spending so far, and the best one before it. */
  | { id: 'best'; before: number; since: ISODate };

/** From here on the last file is getting old. */
const FILE_DAYS = 5;
const BACKUP_DAYS = 30;
/** After this many days of typing things in, there is something to lose. */
const TYPING_DAYS = 7;
const DAY = 86_400_000;

/** The last day your bank's files cover, for each account that has some. The one furthest behind comes first. */
export function bankDays(data: VaultData): { account: Account; to: ISODate }[] {
  const newest = new Map<string, ISODate>();
  for (const { accountId, to } of data.import.values()) if (to > (newest.get(accountId) ?? '')) newest.set(accountId, to);
  return [...newest]
    .flatMap(([id, to]) => {
      const account = data.account.get(id);
      return account && !account.closed ? [{ account, to }] : [];
    })
    .sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
}

export const isHabit = (nudge: Nudge): nudge is Habit => nudge.id === 'alert' || nudge.id === 'wish' || nudge.id === 'best';

function habit(data: VaultData, summary: Summary, now: number): Habit | null {
  const [alert] = alerts(summary);
  if (alert) return { id: 'alert', alert };
  const view = wishViews(data.wish.values(), summary, now).find(({ ready }) => ready);
  if (view) return { id: 'wish', view };
  const days = noSpendOf(data, summary);
  return days?.beats && days.since && days.since !== summary.settings.said?.best ? { id: 'best', before: days.beats, since: days.since } : null;
}

export function nudges(data: VaultData, summary: Summary, now: number): Nudge[] {
  const { settings, week, today, accounts, txs, bills, suggestions, repeats, payday } = summary;
  const found: Nudge[] = [];
  const isSnoozed = (id: string) => !!settings.snoozed[id] && settings.snoozed[id] > today;
  const spending = accounts.filter(({ account }) => account.spendable);

  if (week.short && spending.length) {
    const { date, cents } = week.short;
    found.push({ id: 'short', date, cents, bill: bills.find(({ status, due }) => (status === 'due' && due === date) || (status === 'late' && date === today)) ?? null, cover: coverFor(summary) });
  }
  if (payday) found.push({ id: 'payday', ...payday });
  const [behind] = bankDays(data);
  const age = behind ? diffDays(behind.to, today) : 0;
  const added = [...data.import.values()].some(({ at }) => todayISO(new Date(at)) >= week.start);
  const fetch = age >= FILE_DAYS && !added && !isSnoozed('fetch');
  if (fetch) found.push({ id: 'fetch', age });
  // The bank's file can bring this week's balances. Only cash is always counted by hand.
  const banked = spending.filter(({ account }) => account.type !== 'cash');
  const told = banked.length > 0 && banked.every(({ account }) => account.balanceFrom !== 'you' && account.balanceDate >= week.start);
  if (spending.length && settings.checkedWeek !== week.start && !told && !fetch) {
    found.push({ id: 'check', why: spending.some(({ account, age }) => account.balanceFrom !== 'you' && age > 7) ? 'old' : 'week' });
  }

  // Not before the money is there, and never next to the question that tells whether it is.
  const waiting = found.some(({ id }) => id === 'payday' || id === 'fetch' || (id === 'check' && !isSnoozed(id)));
  const asked = summary.goals.filter(({ week }) => week > 0);
  if (summary.found && !waiting) found.push({ id: 'found', tx: summary.found.tx, goals: summary.goals.filter(({ goal }) => summary.found!.parts.some(({ id }) => id === goal.id)) });
  else if (asked.length && !waiting) found.push({ id: 'goals', goals: asked, cents: sum(asked.map((view) => view.week)), unsure: asked.some(({ inside }) => !inside) && mayHaveFelt(summary) });
  const back = summary.goals.find(({ toMove }) => toMove > 0);
  if (back) found.push({ id: 'goal-back', view: back, unsure: !!comingBack(back, summary)?.mayHaveFelt });
  const overdue = summary.goals.find((view) => view.overdue);
  if (overdue) found.push({ id: 'goal-date', view: overdue });

  // Old card debt is kept out of the number, so its monthly payment has to be in it.
  const unplanned = accounts.find(({ account, card }) => card && card.carried > 0 && ![...data.recurring.values()].some(({ debtId }) => debtId === account.id));
  if (unplanned) found.push({ id: 'card-bill', card: unplanned.account });

  const raised = summary.debts.find((debt) => debt.raised);
  if (raised) found.push({ id: 'minimum', card: raised.account, ...raised.raised! });

  const lastPay = txs.find((tx) => tx.kind === 'income' && tx.incomeType === 'pay');
  if (settings.mode === 'savings') {
    if (lastPay && lastPay.date >= settings.modeSince && diffDays(lastPay.date, today) <= 14) found.push({ id: 'start-pay', tx: lastPay });
  } else if (settings.pay) {
    const since = lastPay && lastPay.date > settings.modeSince ? lastPay.date : settings.modeSince;
    if (diffDays(since, today) > 2 * cadenceDays(settings.pay.cadence) + 3) found.push({ id: 'stop-pay', since });
  }
  const mine = habit(data, summary, now);
  if (mine) found.push(mine);
  if (settings.mode === 'savings' && diffDays(today, settings.target) <= 21) found.push({ id: 'stretch', target: settings.target });

  const unsure = txs.filter((tx) => tx.unsure && tx.date >= addDays(today, -60));
  if (unsure.length) found.push({ id: 'sort', tx: unsure[0]!, count: unsure.length });
  if (suggestions.length) found.push({ id: 'repeats', count: suggestions.length });
  const gone = repeats.find((view) => view.missingSince);
  if (gone) found.push({ id: 'gone', repeat: gone.repeat, since: gone.missingSince! });
  const toLose = data.import.size > 0 || txs.some((tx) => now - tx.createdAt > TYPING_DAYS * DAY);
  if (toLose && (!settings.lastBackupAt || now - settings.lastBackupAt > BACKUP_DAYS * DAY)) found.push({ id: 'backup', before: !!settings.lastBackupAt });
  if (!data.import.size) found.push({ id: 'import' });

  return found.filter(({ id }) => id === 'short' || !isSnoozed(id));
}
