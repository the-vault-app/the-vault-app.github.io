import type { ISODate } from '../core/dates';
import type { Cents, Lang } from '../core/money';
import type { Cadence } from '../core/schedule';

export type Id = string;

export type BankId = 'scotia' | 'bmo' | 'wealthsimple' | 'other';
export type AccountType = 'chequing' | 'savings' | 'cash' | 'card' | 'tfsa' | 'loan';

export interface Account {
  id: Id;
  name: string;
  bank: BankId;
  type: AccountType;
  last4?: string | undefined;
  /** Counts toward safe-to-spend. Never true for the TFSA, cards and loans. */
  spendable: boolean;
  /** Last known balance. Debts are negative. */
  balance: Cents;
  /** The day that balance was true, and the exact moment it was entered. */
  balanceDate: ISODate;
  balanceAt: number;
  /** A download is what the bank said on some day. A statement is final. */
  balanceFrom: 'you' | 'statement' | 'download';
  /** Cards: old debt as of that balance, kept apart from new purchases. Positive. */
  carried?: Cents | undefined;
  /** Yearly interest rate in percent. */
  apr?: number | undefined;
  creditLimit?: Cents | undefined;
  /** Cards: what the last statement asked for, and by when. */
  minPayment?: Cents | undefined;
  dueDate?: ISODate | undefined;
  /** Bills (`repeat|date`) you said were not taken out yet when you typed this balance. */
  pending?: readonly string[] | undefined;
  order: number;
  closed?: boolean | undefined;
  createdAt: number;
}

export type TxKind = 'expense' | 'income' | 'transfer';
export type IncomeType = 'pay' | 'side' | 'benefits' | 'other';

export interface Transaction {
  id: Id;
  accountId: Id;
  date: ISODate;
  /** Card statements: the day the bank added it, when it isn't `date`. */
  posted?: ISODate | undefined;
  /** Out is negative. A refund is an expense above zero. */
  cents: Cents;
  kind: TxKind;
  /** Clean name shown on screen. */
  name: string;
  /** Key that groups the same merchant together. */
  merchant: string;
  /** The bank's own words. */
  raw?: string | undefined;
  categoryId: Id;
  categoryBy: 'auto' | 'rule' | 'you';
  incomeType?: IncomeType | undefined;
  /** Money came in and nobody said yet what it was. */
  unsure?: boolean | undefined;
  note?: string | undefined;
  /** download: a file you took from the bank any day has it, and no statement yet. */
  source: 'quick' | 'statement' | 'download' | 'adjustment' | 'pay';
  importId?: Id | undefined;
  /** Same account, day, amount and bank text give the same key. Used to skip duplicates. */
  bankKey?: string | undefined;
  /** Set by hand: this is a payment of that repeat. Otherwise links are worked out on the fly. */
  recurringId?: Id | undefined;
  /** "I already paid it": the date of that bill it stands for, however early it was paid. */
  due?: ISODate | undefined;
  /** The part of a card payment that was the monthly one. The rest was for new purchases. */
  planned?: Cents | undefined;
  /** Adjustments: covers everything untracked after this day, up to `date`. Money you moved for a goal: the first day the bank's line can have. */
  since?: ISODate | undefined;
  /** Adjustments: the day the balance was typed. A gap that opened before this week is dated last week. */
  until?: ISODate | undefined;
  /** You typed it at `createdAt`, after that day's balance and before the bank's line took its place. */
  typed?: true | undefined;
  /** The "not tracked" money it gave a name to, and how much. `known` is the amount that balance did expect, when you corrected it since. */
  explains?: Explained & { known?: Cents | undefined } | undefined;
  /** You added it after the balance that had felt it, and nothing was missing there. */
  late?: true | undefined;
  /** Bought with cash the app didn't know about, and you typed what is in your wallet since. This much of it. */
  unseen?: Cents | undefined;
  goal?: GoalLink | undefined;
  createdAt: number;
}

/** "Not tracked" money as it was, and how much of it got a name. */
export interface Explained {
  gap: Transaction;
  cents: Cents;
}

/** What a transaction has to do with your savings goals. */
export interface GoalLink {
  /** Bought: what the goal pays. Moved: what each goal got, below zero when it came back out. One move can be for several. */
  parts: readonly { id: Id; cents: Cents }[];
  /** Another amount than you said first. Moved for several: what each of them got then. Bought: all the goal had for it. */
  first?: readonly { id: Id; cents: Cents }[] | undefined;
  /** Moved: the account on the other side, the one the goals are kept in. */
  with?: Id | undefined;
  /** Moved back to pay for what you bought. The purchase already took it from the goal. */
  back?: boolean | undefined;
  /** Moved as your yes for that week. If it didn't happen after all, the week has to be answered again. */
  yes?: true | undefined;
  /** Moved because the goal is kept somewhere else now, so no week gave it anything. How much that was, where it was, and what sat in your bank already. */
  placed?: { cents: Cents; was?: Id | undefined; by?: Id | undefined; over: Cents } | undefined;
  /** Bought: this is what it saved for, so nothing more is needed. */
  done?: true | undefined;
  /** Bought: the goal's money was still in this account. */
  from?: Id | undefined;
}

export interface Category {
  id: Id;
  /** Only your own categories carry a name. Built-in ones are translated. */
  name?: string | undefined;
  icon: string;
  order: number;
  hidden?: boolean | undefined;
}

/** "Always do this for this merchant." */
export interface Rule {
  id: Id;
  merchant: string;
  /** Learned on money coming in. Purchases at the same place have their own rule, and refunds follow them. */
  into?: boolean | undefined;
  categoryId?: Id | undefined;
  kind?: TxKind | undefined;
  incomeType?: IncomeType | undefined;
  createdAt: number;
}

export interface Budget {
  id: Id;
  categoryId: Id;
  cents: Cents;
  period: 'week' | 'month';
  createdAt: number;
}

/** How a bill was until you changed it. What was due by then keeps its day, amount and account. */
export interface EarlierTerms {
  until: ISODate;
  cadence: Cadence;
  anchor: ISODate;
  day?: number | undefined;
  cents: Cents;
  from: Recurring['from'];
  accountId?: Id | undefined;
  /** You closed that account since. What it paid doesn't come off another one. */
  gone?: true | undefined;
  setOn?: ISODate | undefined;
  plannedOn?: ISODate | undefined;
  /** The last day before you stopped it. After it, only what was really paid counts. */
  stopped?: ISODate | undefined;
}

export interface SettledDue {
  due: ISODate;
  /** What went out, when the debt was confirmed since: its new balance doesn't tell any more. */
  cents?: Cents | undefined;
  /** It came on top of a part you paid. */
  rest?: boolean | undefined;
  /** The day it went out, for one that was late. */
  date?: ISODate | undefined;
}

/** What a card statement says about the card itself. */
export type CardFacts = Pick<Account, 'last4' | 'apr' | 'creditLimit' | 'minPayment' | 'dueDate'>;

export interface Recurring {
  id: Id;
  status: 'confirmed' | 'dismissed';
  name: string;
  merchant?: string | undefined;
  /** Where it is paid from. */
  accountId?: Id | undefined;
  /** The card or loan this payment brings down. */
  debtId?: Id | undefined;
  categoryId: Id;
  cadence: Cadence;
  /** One real date of the series. */
  anchor: ISODate;
  day?: number | undefined;
  /** Usual amount, always positive. */
  cents: Cents;
  min: Cents;
  max: Cents;
  from: 'found' | 'you' | 'statement';
  /** The day you last set the amount. Payments seen after it adjust the amount by themselves. */
  setOn?: ISODate | undefined;
  /** The day you last changed its dates, amount or account. What went out before it wasn't for the dates you picked then. */
  plannedOn?: ISODate | undefined;
  /** Oldest first. A payment you stopped has only these left. */
  earlier?: readonly EarlierTerms[] | undefined;
  /** What went out on days that later balances already hold. */
  settled?: readonly SettledDue[] | undefined;
  createdAt: number;
}

export interface ImportBatch {
  id: Id;
  /** Taken from the bank's website any day, instead of a monthly statement. */
  download?: true | undefined;
  /** Downloads: what the file looks like, and whether its amounts had to be turned around. The next one like it goes the same way. */
  layout?: string | undefined;
  flipped?: true | undefined;
  fileHash: string;
  bank: BankId;
  accountId: Id;
  from: ISODate;
  to: ISODate;
  /** Null when a download doesn't print it. */
  opening: Cents | null;
  closing: Cents | null;
  /** The day of the closing balance, when it isn't `to`. */
  asOf?: ISODate | undefined;
  added: number;
  duplicates: number;
  matched: number;
  at: number;
  /** Lines of this file that an earlier one had brought, with the words this one has for them. They stay when that one goes. */
  also?: readonly { id: Id; key: string }[] | undefined;
  /** What the import replaced, so it can be undone. */
  replaced: Transaction[];
  /** The "not tracked" money its lines gave a name to. */
  gaps?: Explained[] | undefined;
  accountBefore: Account | null;
  /** The card payment it set up or moved to the next month, and what was there before. */
  bill?: { before: Recurring | null; after: Recurring } | undefined;
  facts?: CardFacts | undefined;
}

export interface BalanceSnapshot {
  id: Id;
  accountId: Id;
  date: ISODate;
  cents: Cents;
  from: 'you' | 'statement';
  /** When you typed it. */
  at?: number | undefined;
}

export interface Pay {
  cents: Cents;
  cadence: Cadence;
  anchor: ISODate;
  day?: number | undefined;
  accountId?: Id | undefined;
}

export interface Settings {
  id: 'settings';
  /** 'savings': no income, money must last until `target`. 'pay': regular pay. */
  mode: 'savings' | 'pay';
  modeSince: ISODate;
  target: ISODate;
  pay?: Pay | undefined;
  /** Until 1.1.0: put away every week while in pay mode. It becomes a goal, see `savingsToGoal`. */
  weeklySavings: Cents;
  /** Never counted as spendable. */
  cushion: Cents;
  weekStartsOn: number;
  quickAccountId?: Id | undefined;
  /** First day of the last week you confirmed your balances for. */
  checkedWeek?: ISODate | undefined;
  lastBackupAt?: number | undefined;
  /** Cards on the home screen you put off, with the day they may come back. */
  snoozed: Record<string, ISODate>;
  /** How long you work in a week, to say what a price is in hours. */
  hoursAWeek?: number | undefined;
  /** What a week of work brought in, typed for that only. Used while you have no pay. */
  workPay?: Cents | undefined;
  /** You don't want to see it. */
  worthOff?: true | undefined;
  alertsOff?: readonly AlertKind[] | undefined;
  /** What Home told you once, and when. `mine|shop`: two at the same price there are both yours. */
  said?: Readonly<Record<string, ISODate>> | undefined;
  /** Follow the days without buying anything in these. `quiet`: past days you said had nothing. */
  noSpend?: { categories: readonly Id[]; quiet?: readonly ISODate[] | undefined } | undefined;
  createdAt: number;
}

/** Charged twice, a bill that went up, a bank fee, much bigger than usual, a week that goes fast. */
export type AlertKind = 'twice' | 'raised' | 'fee' | 'big' | 'fast';

// ---------------------------------------------------------------------------
// Phase 2: habits and debt. Typed now so adding them needs no migration.

/** Below zero when it came out. With `tx`, when it moved between accounts. */
export interface PutMove {
  cents: Cents;
  /** All the goal wanted that week. */
  most: Cents;
  tx?: Id | undefined;
}

export interface Goal {
  id: Id;
  /** Empty for the one that was "Put away each week": its name is translated. */
  name: string;
  icon?: string | undefined;
  /** The price. Without one it just grows. */
  target?: Cents | undefined;
  /** Put in by hand minus taken out. What it holds also counts the transactions that name it. */
  saved: Cents;
  /** Be full by this day, or this much a week. Never both. */
  by?: ISODate | undefined;
  weekly?: Cents | undefined;
  /** Kept in this account, one that isn't counted as money to spend. Otherwise it stays in the accounts that are. */
  accountId?: Id | undefined;
  /** First day of the last week you said yes or no for. */
  answered?: ISODate | undefined;
  /** What went in for a week, never more than it wanted, and each time some went in or came out. This week and the four before it. */
  puts?: readonly { week: ISODate; cents: Cents; moves?: readonly PutMove[] | undefined }[] | undefined;
  /** The day you bought it. Nothing more is saved for it while that purchase is there. */
  bought?: ISODate | undefined;
  /** What it paid for, when that account is gone and its purchases with it. */
  spent?: Cents | undefined;
  /** Came back to your bank for what it bought, on top of the transactions that say so. Below zero when some of that was taken out. */
  returned?: Cents | undefined;
  /** The transaction that moved it to where it's kept now. Nothing when no money had to move. */
  placedBy?: Id | undefined;
  /** Bought on an account you closed since: what still has to come back from where its money was. Below zero when it came back to that one. */
  owing?: readonly { id: Id; cents: Cents }[] | undefined;
  /** The part of `saved` it paid out before that money was there: you changed how much went in. It goes once the money shows up. */
  missing?: Cents | undefined;
  createdAt: number;
}

export interface Wish {
  id: Id;
  name: string;
  cents: Cents;
  /** 48 hours after it was added. */
  decideAt: number;
  outcome?: 'bought' | 'skipped' | 'goal' | undefined;
  decidedAt?: number | undefined;
  /** What you bought, so the same purchase isn't offered for another wish. */
  txId?: Id | undefined;
  createdAt: number;
}

export interface Reminder {
  id: Id;
  recurringId: Id;
  daysBefore: number;
  enabled: boolean;
}

export interface PayPlan {
  id: Id;
  steps: { label: string; cents?: Cents; percent?: number; goalId?: Id; accountId?: Id }[];
  createdAt: number;
}

export interface DebtPlan {
  id: Id;
  accountId: Id;
  method: 'avalanche' | 'snowball' | 'fixed';
  extraMonthly: Cents;
  createdAt: number;
}

export interface SpendingAlert {
  id: Id;
  categoryId?: Id | undefined;
  above: Cents;
  period: 'purchase' | 'week' | 'month';
  enabled: boolean;
}

// Phase 3: big picture.

export interface Asset {
  id: Id;
  name: string;
  cents: Cents;
  date: ISODate;
  type: 'vehicle' | 'investment' | 'property' | 'other';
}

export interface TaxYear {
  id: Id;
  year: number;
  tfsaRoom?: Cents | undefined;
  tfsaContributed: Cents;
  sideIncome: Cents;
  sideExpenses: Cents;
}

export interface HealthScore {
  id: Id;
  month: string;
  score: number;
  parts: Record<string, number>;
}

// Phase 4: home screen widget.

export interface WidgetSnapshot {
  id: Id;
  safeThisWeek: Cents;
  weekEnds: ISODate;
  at: number;
}

export interface Records {
  account: Account;
  transaction: Transaction;
  category: Category;
  rule: Rule;
  budget: Budget;
  recurring: Recurring;
  import: ImportBatch;
  snapshot: BalanceSnapshot;
  settings: Settings;
  goal: Goal;
  wish: Wish;
  reminder: Reminder;
  payPlan: PayPlan;
  debtPlan: DebtPlan;
  alert: SpendingAlert;
  asset: Asset;
  taxYear: TaxYear;
  healthScore: HealthScore;
  widget: WidgetSnapshot;
}

export type Kind = keyof Records;

export const KINDS: readonly Kind[] = [
  'account', 'transaction', 'category', 'rule', 'budget', 'recurring', 'import', 'snapshot', 'settings',
  'goal', 'wish', 'reminder', 'payPlan', 'debtPlan', 'alert',
  'asset', 'taxYear', 'healthScore',
  'widget',
];

/** Everything in the vault, decrypted, only ever in memory. */
export type VaultData = { readonly [K in Kind]: ReadonlyMap<Id, Records[K]> };

export type Change = { [K in Kind]: { kind: K; id: Id; value: Records[K] | null } }[Kind];

export const put = <K extends Kind>(kind: K, value: Records[K]): Change => ({ kind, id: value.id, value }) as Change;
export const drop = (kind: Kind, id: Id): Change => ({ kind, id, value: null }) as Change;

export const emptyData = (): VaultData => Object.fromEntries(KINDS.map((kind) => [kind, new Map()])) as unknown as VaultData;

export function applyChanges(data: VaultData, changes: readonly Change[]): VaultData {
  const next: Record<string, Map<Id, unknown>> = { ...data } as never;
  const copied = new Set<Kind>();
  for (const { kind, id, value } of changes) {
    if (!copied.has(kind)) {
      next[kind] = new Map(data[kind] as ReadonlyMap<Id, unknown>);
      copied.add(kind);
    }
    if (value) next[kind]!.set(id, value);
    else next[kind]!.delete(id);
  }
  return next as unknown as VaultData;
}

/** The changes that put everything back the way it is in `before`. */
export function inverse(before: VaultData, changes: readonly Change[]): Change[] {
  const seen = new Set<string>();
  return changes.flatMap(({ kind, id }) => {
    if (seen.has(`${kind}:${id}`)) return [];
    seen.add(`${kind}:${id}`);
    const value = (before[kind] as ReadonlyMap<Id, Records[Kind]>).get(id);
    return [{ kind, id, value: value ?? null } as Change];
  });
}

/** Runs actions one after the other, each seeing what the ones before did. */
export function chain(data: VaultData, ...steps: ((data: VaultData) => readonly Change[])[]): Change[] {
  const all: Change[] = [];
  for (const step of steps) {
    const changes = step(data);
    all.push(...changes);
    data = applyChanges(data, changes);
  }
  return all;
}

export const newId = (): Id => crypto.randomUUID();

export type { Lang };
