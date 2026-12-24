import { addDays, addMonths, diffDays, type ISODate, minDate } from './dates';
import type { Cents } from './money';
import type { DatedMoney } from './weekly';

export interface DebtPayment extends DatedMoney {
  /** The part of it that is interest. */
  interest: Cents;
  /** What is still owed after it. */
  left: Cents;
}

/** Every payment left on a debt. */
export interface Payoff {
  payments: DebtPayment[];
  interest: Cents;
  /** Null when these payments never bring it to zero. */
  ends: ISODate | null;
}

interface DebtInput {
  /** Positive. */
  owed: Cents;
  /** Interest that built up before `since` and isn't in `owed` yet. */
  accrued?: number;
  /** The day interest is counted from. */
  since: ISODate;
  /** Yearly rate in percent. */
  apr?: number | undefined;
  from: ISODate;
  /** Payments that are due already. They go out on `from`. */
  now?: readonly Cents[];
  /** The payment dates between two days, both included. */
  dues: (from: ISODate, to: ISODate) => ISODate[];
  /** What is planned for a date, given what is owed by then. */
  amount: (due: ISODate, owed: Cents) => Cents;
}

const YEARS = 50;
/** Looked at a few years at a time: a debt that didn't go down by then never will. */
const STEP_YEARS = 3;

export const interestFor = (owed: Cents, apr: number | undefined, days: number): number => (Math.max(0, owed) * (apr ?? 0) * days) / 36500;

/** What a bank asks each month in Quebec: 5% of what you owe, at least $10. */
export const minimumOf = (owed: Cents): Cents => Math.max(0, Math.min(owed, Math.max(1000, Math.round(owed * 0.05))));

/** What really goes out when `all` is owed: never more, and a few dollars left over aren't worth another payment. */
export function payPart(all: Cents, planned: Cents): Cents {
  const cents = Math.min(all, planned);
  return all - cents <= Math.min(1000, cents * 0.05) ? all : cents;
}

/** Follows a debt payment by payment until nothing is left. New purchases aren't part of it. */
export function payOff({ owed, accrued = 0, since, apr, from, now = [], dues, amount }: DebtInput): Payoff {
  const payments: DebtPayment[] = [];
  let interest = 0;
  const pay = (date: ISODate, planned: (owed: Cents) => Cents) => {
    const part = Math.round(accrued + interestFor(owed, apr, Math.max(0, diffDays(since, date))));
    accrued = 0;
    since = date;
    const all = owed + part;
    const cents = payPart(all, planned(all));
    owed = all - cents;
    interest += part;
    payments.push({ date, cents, interest: part, left: owed });
  };
  if (owed <= 0) return { payments, interest, ends: null };
  for (const cents of now) if (owed > 0) pay(from, () => cents);
  const end = addMonths(from, YEARS * 12);
  for (let start = from; owed > 0 && start <= end; ) {
    const stop = minDate(end, addMonths(start, STEP_YEARS * 12));
    const before = owed;
    for (const due of dues(start, stop)) {
      if (owed > 0) pay(due, (all) => amount(due, all));
    }
    if (owed >= before) break;
    start = addDays(stop, 1);
  }
  return { payments, interest, ends: owed > 0 ? null : (payments.at(-1)?.date ?? null) };
}
