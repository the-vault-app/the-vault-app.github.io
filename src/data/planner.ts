import { minimumOf } from '../core/debt';
import { diffDays, type ISODate } from '../core/dates';
import { type Cents, sum } from '../core/money';
import { type DebtView, summarize } from '../core/summary';
import { editRepeat, type Moment, openPayment, planCardPayment } from './actions';
import { type Account, applyChanges, type Change, type Id, put, type Recurring, type VaultData } from './model';

/** What you're trying out for one debt. Nothing is saved until you say so. */
export interface DebtDraft {
  cents: Cents;
  /** Whatever the bank asks each month instead, which shrinks with the debt. Cards only. */
  minimum?: boolean;
  /** Only what you changed. Cards only: a loan keeps its dates and its account. */
  next?: ISODate | undefined;
  payFrom?: Id | undefined;
  /** Only when the account doesn't have one yet. */
  apr?: number | undefined;
}

const billOf = (data: VaultData, debtId: Id): Recurring | undefined => [...data.recurring.values()].find((repeat) => repeat.debtId === debtId && repeat.status === 'confirmed');

const debtIn = (data: VaultData, debtId: Id, today: ISODate): DebtView | undefined => summarize(data, today).debts.find(({ account }) => account.id === debtId);

/** What a card asks for its next payment: the amount on the statement for that date, otherwise 5%. */
function minimumFor({ minPayment, dueDate }: Account, owed: Cents, next: ISODate): Cents {
  return minPayment && dueDate && Math.abs(diffDays(dueDate, next)) <= 15 ? Math.min(minPayment, owed) : minimumOf(owed);
}

/** What is owed before the payment you're changing. The one you planned today for today is already off the debt. */
function owedBefore(data: VaultData, debtId: Id, shown: ISODate | undefined, today: ISODate): Cents {
  const { debts, billsBetween } = summarize(data, today);
  const owed = debts.find(({ account }) => account.id === debtId)?.owed ?? 0;
  const gone = shown === today ? billsBetween(today, today).filter(({ repeat, status }) => repeat.debtId === debtId && status === 'assumed') : [];
  return owed + sum(gone.map(({ cents }) => cents));
}

/** The changes that make a draft real. The same ones make the preview, so what you see is what you get. */
export function planDebt(data: VaultData, debtId: Id, { cents, minimum = false, next, payFrom, apr }: DebtDraft, moment: Moment): Change[] {
  const account = data.account.get(debtId);
  if (!account) return [];
  const rate: Change[] = apr !== undefined && apr !== account.apr ? [put('account', { ...account, apr })] : [];
  const bill = billOf(data, debtId);
  if (account.type !== 'card') return [...rate, ...(bill && cents > 0 && cents !== bill.cents ? editRepeat(data, bill.id, { cents }, moment) : [])];
  const shown = bill && openPayment(data, bill, moment.today);
  const due = next ?? shown;
  if (!due) return rate;
  const same = bill && due === shown && (payFrom ?? bill.accountId) === bill.accountId && (minimum ? bill.from === 'statement' : bill.from !== 'statement' && bill.cents === cents);
  if (same) return rate;
  const amount = minimum ? minimumFor(account, owedBefore(data, debtId, shown, moment.today), due) : cents;
  return [...rate, ...planCardPayment(data, debtId, { cents: amount, next: due, payFrom, minimum }, moment)];
}

const MORE_THAN_ANY_DEBT: Cents = 1e11;

/** From the least that makes sense to all of it, interest up to the payment day included. Null when there is nothing to choose. */
export function paymentRange(data: VaultData, debtId: Id, draft: Omit<DebtDraft, 'cents' | 'minimum'>, moment: Moment): { least: Cents; all: Cents } | null {
  const { today } = moment;
  const isCard = data.account.get(debtId)?.type === 'card';
  const bill = billOf(data, debtId);
  const due = (isCard && draft.next) || (bill && openPayment(data, bill, today));
  if (!due) return null;
  /** What really goes out on that day, which can be today. */
  const goesOut = (cents: Cents, minimum = false): Cents => {
    const { billsBetween } = summarize(applyChanges(data, planDebt(data, debtId, { ...draft, cents, minimum }, moment)), today);
    return billsBetween(due, due).find(({ repeat, status }) => repeat.debtId === debtId && status !== 'paid')?.cents ?? 0;
  };
  const all = goesOut(MORE_THAN_ANY_DEBT);
  if (!all) return null;
  if (isCard) return { least: goesOut(0, true), all };
  const debt = debtIn(applyChanges(data, planDebt(data, debtId, { ...draft, cents: 0 }, moment)), debtId, today);
  const interest = debt?.payoff?.payments.find(({ date }) => date === due)?.interest ?? 0;
  return { least: Math.min(all, debt?.plan?.cents ?? all, Math.max(500, Math.ceil(interest / 500) * 500)), all };
}

const STEPS: readonly (readonly [below: Cents, step: Cents])[] = [[20000, 500], [50000, 1000], [100000, 2500], [500000, 10000], [Infinity, 50000]];

/** Where the slider stops: small steps for small payments, bigger ones further on. `keep` is always one of them. */
export function paymentStops(least: Cents, all: Cents, keep?: Cents): Cents[] {
  const stops = new Set([least]);
  for (let at = least; ; ) {
    const step = STEPS.find(([below]) => at < below)![1];
    at = (Math.floor(at / step) + 1) * step;
    if (at >= all) break;
    stops.add(at);
  }
  stops.add(all);
  if (keep !== undefined && keep > least && keep < all) stops.add(keep);
  return [...stops].sort((a, b) => a - b);
}
