import { cardState, gapEnd, isAfterBalance, POSTING_DAYS, shrinkGap } from '../core/balances';
import { addDays, diffDays, type ISODate, minDate } from '../core/dates';
import { looksMoved } from '../core/goals';
import { type Identity, identify, isOperation } from '../core/merchants';
import { type Cents, sum } from '../core/money';
import { findPayments, LATE_DAYS, openAccounts } from '../core/payments';
import { changeFrom, hasDates, linkRepeats, provesPayment } from '../core/repeats';
import { cadenceDays } from '../core/schedule';
import { fold } from '../core/text';
import { atBank, deleteAccount, evened, relink, unmoved, unnamed } from '../data/actions';
import {
  type Account,
  applyChanges,
  type BalanceSnapshot,
  type Explained,
  type CardFacts,
  chain,
  type Change,
  drop,
  type ImportBatch,
  newId,
  put,
  type Recurring,
  type Rule,
  type Transaction,
  type VaultData,
} from '../data/model';
import type { ParsedLine, ParsedStatement } from './types';

export interface LineReview {
  /** new: will be added. known: already there. matched: confirms a quick add. */
  status: 'new' | 'known' | 'matched';
  tx: Transaction;
  /** What you had typed, when the bank has another amount. */
  typed?: Cents;
}

/** Everything an import would do, shown to you before anything is saved. */
export interface StatementReview {
  statement: ParsedStatement;
  account: Account;
  accountIsNew: boolean;
  alreadyImported: ImportBatch | null;
  lines: LineReview[];
  added: number;
  known: number;
  matched: number;
  /** Card statements print a payment and a due date: offered as a monthly bill. */
  bill: Recurring | null;
  billIsNew: boolean;
  billBefore: Recurring | null;
  batch: ImportBatch;
  changes: Change[];
}

const bankKey = (line: ParsedLine): string => `${line.date}|${line.cents}|${fold(`${line.type} ${line.text}`)}`;

function findAccount({ bank, type, last4 }: ParsedStatement, accounts: Iterable<Account>): Account | undefined {
  const open = [...accounts].filter((a) => !a.closed && a.bank === bank && (a.type === 'card') === (type === 'card'));
  const same = open.filter((a) => last4 && a.last4 === last4);
  return same.find((a) => a.type === type) ?? same[0] ?? open.find((a) => a.type === type && (!a.last4 || !last4));
}

type Fits = (tx: Transaction, line: ParsedLine) => boolean;

const samePrice: Fits = (tx, line) => tx.cents === line.cents;
/** How far off the price you typed was, as a share of it. Small ones count as $6.67, so a dollar off is always fine. */
const priceGap = (tx: Transaction, line: ParsedLine): number => Math.abs(tx.cents - line.cents) / Math.max(Math.abs(tx.cents), 667);
/** Close enough for a rounded price, the tax, a small tip, or pay that changes a little. */
const closePrice: Fits = (tx, line) => tx.cents > 0 === line.cents > 0 && priceGap(tx, line) <= 0.15;

/** Pairs bank lines with what you typed, as many as possible: whatever misses its line counts twice. */
function pairOff(typed: readonly Transaction[], lines: readonly ParsedLine[], fits: Fits, unlikely: Fits = () => false): Map<ParsedLine, Transaction> {
  const distance = (tx: Transaction, line: ParsedLine): number => {
    const days = diffDays(tx.date, line.date) + (unlikely(tx, line) ? 2 * POSTING_DAYS : 0);
    // An account prints the day it was posted, rarely before you typed it. A card prints the day you bought it: you typed it a day late.
    const wait = days >= 0 ? days : line.posted ? 0.5 : POSTING_DAYS - days;
    return samePrice(tx, line) ? wait : wait + 2 + 50 * priceGap(tx, line);
  };
  const options = typed
    .flatMap((tx) => lines.filter((line) => fits(tx, line)).map((line) => ({ tx, line, far: distance(tx, line) })))
    .sort((a, b) => a.far - b.far);

  // The closest ones first.
  const pairs = new Map<ParsedLine, Transaction>();
  const paired = new Set<Transaction>();
  for (const { tx, line } of options) {
    if (pairs.has(line) || paired.has(tx)) continue;
    pairs.set(line, tx);
    paired.add(tx);
  }

  // When something you typed is left over, others move to another line to make room. An exact price never moves to a close one.
  const place = (tx: Transaction, tried: Set<ParsedLine>, exact = false): boolean => {
    const open = options.filter((option) => option.tx === tx && !tried.has(option.line) && (!exact || samePrice(tx, option.line))).map(({ line }) => line);
    const free = open.find((line) => !pairs.has(line));
    if (free) {
      pairs.set(free, tx);
      return true;
    }
    return open.some((line) => {
      if (tried.has(line)) return false;
      tried.add(line);
      const other = pairs.get(line)!;
      if (!place(other, tried, samePrice(other, line))) return false;
      pairs.set(line, tx);
      return true;
    });
  };
  for (const tx of typed) if (!paired.has(tx)) place(tx, new Set());
  return pairs;
}

/** Which lines confirm what you typed: first on this account, then on your other ones, in case you picked the wrong card. A transfer is no purchase you typed somewhere else. */
function confirmedBy(all: readonly ParsedLine[], account: Account, data: VaultData): Map<ParsedLine, Transaction> {
  const what = new Map(all.map((line) => [line, identify({ ...line, card: account.type === 'card' })]));
  const who = (line: ParsedLine) => what.get(line)!.merchant;
  // A bill you said was paid knows its merchant, so it goes first.
  const billOf = ({ recurringId, due }: Transaction) => (recurringId && due ? data.recurring.get(recurringId) : undefined);
  const every = [...data.transaction.values()].filter(({ source }) => source === 'quick' || source === 'pay');
  const proven = pairOff(
    every.filter(billOf),
    all,
    (tx, line) => {
      const bill = billOf(tx)!;
      const late = diffDays(tx.date, line.date);
      // You may say it days after paying, but last week's payment of a weekly bill is another one.
      const early = Math.min(LATE_DAYS, Math.floor(cadenceDays(bill.cadence) / 7));
      // On another account than the one you said, a price that fits isn't enough.
      if (tx.accountId !== account.id && who(line) !== bill.merchant) return false;
      return late >= -early && late <= POSTING_DAYS && provesPayment(bill, tx.cents, { cents: line.cents, merchant: who(line) });
    },
  );
  const lines = all.filter((line) => !proven.has(line));
  const typed = every.filter((tx) => !billOf(tx));
  const here = typed.filter((tx) => tx.accountId === account.id);
  const elsewhere = typed.filter((tx) => tx.accountId !== account.id && ['chequing', 'savings', 'card'].includes(data.account.get(tx.accountId)?.type ?? ''));

  // A close price is only for things you buy. The app expects your bills without you typing them.
  const bills = new Set([...data.recurring.values()].filter(({ status }) => status === 'confirmed').map(({ merchant }) => merchant));
  const bought = new Set(
    lines.filter((line) => {
      const { kind, merchant } = what.get(line)!;
      return line.cents < 0 && kind === 'expense' && !isOperation(merchant) && !bills.has(merchant);
    }),
  );
  const fits = (tx: Transaction, line: ParsedLine, close: boolean): boolean => {
    const late = diffDays(tx.date, line.date);
    if (tx.source === 'pay') return Math.abs(late) <= 3 && closePrice(tx, line);
    // Money you moved for a goal, on any day of the week you said it.
    if (tx.goal?.with) return line.date >= minDate(tx.since ?? tx.date, tx.date) && late <= POSTING_DAYS && samePrice(tx, line) && looksMoved(what.get(line)!);
    // The bank shows a purchase from a day before you typed it to five days after.
    return late >= -1 && late <= POSTING_DAYS && (samePrice(tx, line) || (close && tx.kind === 'expense' && closePrice(tx, line)));
  };

  // Money you moved for a goal goes before a purchase of the same price.
  const found = pairOff(here, lines, (tx, line) => fits(tx, line, bought.has(line)), (tx, line) => tx.kind === 'expense' && looksMoved(what.get(line)!));
  const left = lines.filter((line) => !found.has(line));
  return new Map([...proven, ...found, ...pairOff(elsewhere, left, (tx, line) => fits(tx, line, false) && (tx.kind !== 'expense' || what.get(line)!.kind !== 'transfer'))]);
}

/** What you chose for this merchant. Money coming in has its own rule, and what counts as a refund follows the purchases. */
function ruleFor(identity: Identity, cents: Cents, rules: readonly Rule[]): Rule | undefined {
  if (isOperation(identity.merchant)) return undefined;
  const find = (into: boolean) => rules.find((rule) => rule.merchant === identity.merchant && !!rule.into === into);
  const bought = find(false);
  if (cents < 0) return bought;
  const came = find(true);
  if ((came?.kind ?? identity.kind) !== 'expense') return came;
  return bought && came ? { ...bought, ...came } : (came ?? bought);
}

function applyRule(identity: Identity, rule: Rule | undefined): Pick<Transaction, 'kind' | 'categoryId' | 'categoryBy' | 'incomeType' | 'unsure'> {
  const kind = rule?.kind ?? identity.kind;
  const incomeType = rule?.incomeType ?? identity.incomeType;
  return {
    kind,
    categoryId: rule?.categoryId ?? identity.category,
    categoryBy: rule ? 'rule' : 'auto',
    ...(kind === 'income' && { incomeType: incomeType ?? 'other' }),
    ...(identity.unsure && !rule && { unsure: true }),
  };
}

export function reviewStatement(statement: ParsedStatement, data: VaultData, { hash, at }: { hash: string; at: number }): StatementReview {
  const importId = newId();
  const existing = findAccount(statement, data.account.values());
  const isCard = statement.type === 'card';
  const account: Account = existing ?? {
    id: newId(),
    name: '',
    bank: statement.bank,
    type: statement.type,
    spendable: !isCard,
    balance: statement.opening,
    balanceDate: addDays(statement.from, -1),
    balanceAt: at,
    balanceFrom: 'statement',
    order: data.account.size,
    createdAt: at,
  };
  const mine = [...data.transaction.values()].filter((tx) => tx.accountId === account.id);
  const batches = [...data.import.values()].filter((batch) => batch.accountId === account.id);
  const rules = [...data.rule.values()];

  // What is already here, as a pile to take from: two identical coffees need two matches.
  // Only a statement for some of the same days can repeat a line. The next card statement can still start
  // with a day from the last one, because it prints the day you bought something.
  const shared = new Set(batches.filter((batch) => batch.from <= statement.to && statement.from <= batch.to).map(({ id }) => id));
  const unused = new Set(mine.filter((tx) => tx.source === 'statement' && tx.importId && shared.has(tx.importId)));
  const known = new Map<ParsedLine, Transaction>();
  for (const line of statement.lines) {
    const here = [...unused];
    // Same month imported in the other language: the words differ, the day and amount don't.
    const found = here.find((tx) => tx.bankKey === bankKey(line)) ?? here.find((tx) => tx.bankKey?.startsWith(`${line.date}|${line.cents}|`));
    if (!found) continue;
    unused.delete(found);
    known.set(line, found);
  }

  const confirmed = confirmedBy(statement.lines.filter((line) => !known.has(line)), account, data);
  const replaced: Transaction[] = [];
  const fresh: Transaction[] = [];
  const lines = statement.lines.map((line): LineReview => {
    const here = known.get(line);
    if (here) return { status: 'known', tx: here };

    const identity = identify({ ...line, card: isCard });
    const rule = ruleFor(identity, line.cents, rules);
    const tx: Transaction = {
      id: newId(),
      accountId: account.id,
      date: line.date,
      cents: line.cents,
      name: identity.name,
      merchant: identity.merchant,
      raw: [line.type, line.text].filter(Boolean).join(' | '),
      ...applyRule(identity, rule),
      source: 'statement',
      importId,
      bankKey: bankKey(line),
      createdAt: at,
    };
    const quick = confirmed.get(line);
    if (quick) {
      replaced.push(quick);
      const merged: Transaction = {
        ...tx,
        id: quick.id,
        kind: quick.kind,
        categoryId: quick.categoryId,
        categoryBy: 'you',
        incomeType: quick.incomeType,
        unsure: undefined,
        note: quick.note,
        recurringId: quick.recurringId,
        due: quick.due,
        planned: quick.planned,
        createdAt: quick.createdAt,
        ...(isAfterBalance(account, quick) && { typed: true }),
        ...(quick.goal && { goal: quick.goal, since: quick.since }),
      };
      return { status: 'matched', tx: merged, ...(quick.cents !== line.cents && { typed: quick.cents }) };
    }
    if (identity.reversal) {
      const bought = [...mine, ...fresh]
        .filter((other) => other.merchant === tx.merchant && other.cents === -tx.cents && other.date <= tx.date && diffDays(other.date, tx.date) <= 45)
        .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (bought) Object.assign(tx, { categoryId: bought.categoryId, categoryBy: bought.categoryBy });
    }
    fresh.push(tx);
    return { status: 'new', tx };
  });

  // Goals pay the bank's price.
  let priced = data;
  for (const tx of cheaperFirst(lines.filter(({ tx: { goal }, status }) => goal && status === 'matched').map(({ tx }) => tx), data)) {
    tx.goal = relink(priced, data.transaction.get(tx.id)!, tx);
    priced = applyChanges(priced, [put('transaction', tx)]);
  }

  const changes: Change[] = lines.filter(({ status }) => status !== 'known').map(({ tx }) => put('transaction', tx));

  // Cash taken from a machine goes into the wallet.
  const wallet = [...data.account.values()].find((other) => other.type === 'cash' && !other.closed);
  if (wallet) {
    for (const tx of fresh.filter(({ merchant }) => merchant === 'cash-out')) {
      changes.push(put('transaction', { ...tx, id: newId(), accountId: wallet.id, cents: -tx.cents, bankKey: undefined }));
    }
  }

  // "Not tracked" money is explained, partly or fully, by the lines that just came in.
  // Confirmed bills don't count here: they were already expected when you typed that balance.
  const bills = linkRepeats([...mine, ...fresh], [...data.recurring.values()]);
  // What you typed was expected too, but at your price and on the account you said.
  let open = data;
  for (const { tx, status } of lines) {
    const typed = status === 'matched' && data.transaction.get(tx.id);
    if (!typed) continue;
    const more = atBank(open, typed, tx);
    open = applyChanges(open, more);
    changes.push(...more);
  }
  const untracked = (of: VaultData) => [...of.transaction.values()].filter((tx) => tx.source === 'adjustment');
  for (const gap of untracked(open).filter((tx) => tx.accountId === account.id)) {
    const since = gap.since ?? gap.date;
    const until = gapEnd(gap, account);
    const explained = sum(fresh.filter((tx) => tx.kind === gap.kind && tx.date > since && tx.date <= until && !bills.has(tx.id)).map((tx) => tx.cents));
    if (!explained && statement.to < until) continue;
    const left = statement.to >= until ? null : shrinkGap(gap, explained);
    changes.push(left ? put('transaction', left) : drop('transaction', gap.id));
  }

  const oldBill = [...data.recurring.values()].find((bill) => bill.debtId === account.id);
  const after = applyChanges(data, changes);
  const gaps = [...new Map([...untracked(after), ...untracked(data)].map((gap) => [gap.id, gap])).values()]
    .map((gap): Explained => ({ gap, cents: (data.transaction.get(gap.id)?.cents ?? 0) - (after.transaction.get(gap.id)?.cents ?? 0) }))
    .filter(({ cents }) => cents);
  const updated = nextAccount(statement, account, existing ? after : null, at);
  changes.push(put('account', updated));
  for (const snapshot of snapshotsOf(statement, account.id)) if (!data.snapshot.has(snapshot.id)) changes.push(put('snapshot', snapshot));

  const count = (status: LineReview['status']) => lines.filter((line) => line.status === status).length;
  const batch: ImportBatch = {
    id: importId,
    fileHash: hash,
    bank: statement.bank,
    accountId: account.id,
    from: statement.from,
    to: statement.to,
    opening: statement.opening,
    closing: statement.closing,
    added: count('new'),
    duplicates: count('known'),
    matched: count('matched'),
    at,
    replaced,
    ...(gaps.length && { gaps }),
    accountBefore: existing ?? null,
    facts: factsOf(statement),
  };
  changes.push(put('import', batch));

  const bill = cardBill(statement, updated, oldBill, data.account.values(), at);
  return {
    statement,
    account: updated,
    accountIsNew: !existing,
    alreadyImported:
      batches.find((other) => other.from === statement.from && other.to === statement.to && (other.fileHash === hash || batch.added + batch.matched === 0)) ?? null,
    lines,
    added: batch.added,
    known: batch.duplicates,
    matched: batch.matched,
    bill,
    billIsNew: !!bill && !oldBill,
    billBefore: oldBill ?? null,
    batch,
    changes,
  };
}

const factsOf = ({ last4, apr, creditLimit, minPayment, dueDate }: ParsedStatement): CardFacts => ({
  ...(last4 && { last4 }),
  ...(apr !== undefined && { apr }),
  ...(creditLimit !== undefined && { creditLimit }),
  ...(minPayment && dueDate && { minPayment, dueDate }),
});

/** Moves the known balance to the end of the statement, unless you typed a newer one. */
function nextAccount(statement: ParsedStatement, account: Account, known: VaultData | null, at: number): Account {
  const { minPayment, dueDate, ...rest } = factsOf(statement);
  // An older statement doesn't take the place of what the newest one asks.
  const facts: CardFacts = { ...rest, ...(dueDate && dueDate > (account.dueDate ?? '') && { minPayment, dueDate }) };
  if (known && statement.to <= account.balanceDate) return { ...account, ...facts };
  return {
    ...account,
    ...facts,
    balance: statement.closing,
    balanceDate: statement.to,
    balanceAt: at,
    balanceFrom: 'statement',
    ...(statement.type === 'card' && { carried: carriedAt(statement, known && account, known) }),
  };
}

/** The old debt in what a card statement ends on: the rest is purchases made since `before`. All of it when nothing is known from before. */
function carriedAt({ closing, to }: Pick<ParsedStatement, 'closing' | 'to'>, before: Account | null, data: VaultData | null): Cents {
  const owed = Math.max(0, -closing);
  if (!before || !data) return owed;
  const txs = [...data.transaction.values()];
  const { planned } = findPayments(openAccounts(data.account.values()), txs, [...data.recurring.values()].filter(hasDates));
  return Math.max(0, Math.min(owed, cardState(before, txs, { plannedPayments: planned, until: to }).carried));
}

function snapshotsOf(statement: ParsedStatement, accountId: string): BalanceSnapshot[] {
  const at = (date: ISODate, cents: Cents): BalanceSnapshot => ({ id: `${accountId}:${date}`, accountId, date, cents, from: 'statement' });
  return [at(addDays(statement.from, -1), statement.opening), at(statement.to, statement.closing)];
}

function cardBill(statement: ParsedStatement, card: Account, old: Recurring | undefined, accounts: Iterable<Account>, at: number): Recurring | null {
  const { minPayment, dueDate } = statement;
  if (!minPayment || !dueDate || old?.status === 'dismissed') return null;
  if (old) {
    if (old.from !== 'statement' || old.anchor >= dueDate) return null;
    const next = { ...old, cents: minPayment, min: Math.min(old.min, minPayment), max: Math.max(old.max, minPayment), anchor: dueDate, day: undefined };
    // Everything due after the statement ended is on this one now.
    return changeFrom(old, next, statement.to);
  }
  const spendable = [...accounts].filter((a) => a.spendable && !a.closed && a.type !== 'cash');
  return {
    id: newId(),
    status: 'confirmed',
    name: '',
    merchant: 'card-payment',
    accountId: (spendable.find((a) => a.bank === card.bank) ?? spendable[0])?.id,
    debtId: card.id,
    categoryId: 'debt',
    cadence: 'monthly',
    anchor: dueDate,
    cents: minPayment,
    min: minPayment,
    max: minPayment,
    from: 'statement',
    createdAt: at,
  };
}

/** The changes to save once you agree. The card payment is only added if you leave it ticked. */
export function saveReview({ changes, batch, bill, billBefore }: StatementReview, { withBill = true } = {}): Change[] {
  if (!withBill || !bill) return changes;
  return [...changes.map((change) => (change.kind === 'import' ? put('import', { ...batch, bill: { before: billBefore, after: bill } }) : change)), put('recurring', bill)];
}

/** Whether you left a bill the way it was. Confirming a balance only adds what went out. */
const same = (a: Recurring | null | undefined, b: Recurring | null | undefined): boolean => JSON.stringify(a && { ...a, settled: undefined }) === JSON.stringify(b && { ...b, settled: undefined });

export interface StatementFile {
  hash: string;
  statement: ParsedStatement;
}

/** Reviews several statements at once, oldest first, each one knowing what the ones before it would add. */
export function reviewAll(files: readonly StatementFile[], data: VaultData, { at, withBill = true }: { at: number; withBill?: boolean }): StatementReview[] {
  let state = data;
  return [...files]
    .sort((a, b) => (a.statement.to < b.statement.to ? -1 : a.statement.to > b.statement.to ? 1 : 0))
    .map(({ hash, statement }) => {
      const review = reviewStatement(statement, state, { hash, at });
      state = applyChanges(state, saveReview(review, { withBill }));
      return review;
    });
}

/** What an account says about itself without one statement: the others may still say it, and otherwise it's as it was. */
function factsWithout({ facts, accountBefore }: ImportBatch, account: Account, others: readonly ImportBatch[]): CardFacts {
  const { last4, apr, creditLimit, minPayment, dueDate } = account;
  const left: CardFacts = { last4, apr, creditLimit, minPayment, dueDate };
  const known = others.flatMap((other) => other.facts ?? []);
  if (facts?.dueDate && account.dueDate === facts.dueDate) {
    const asks = [...known, ...(accountBefore ? [accountBefore] : [])].filter(({ dueDate }) => dueDate).sort((a, b) => (a.dueDate! < b.dueDate! ? 1 : -1))[0];
    Object.assign(left, { minPayment: asks?.minPayment, dueDate: asks?.dueDate });
  }
  for (const part of ['last4', 'apr', 'creditLimit'] as const) {
    if (facts?.[part] === undefined || account[part] !== facts[part]) continue;
    Object.assign(left, { [part]: known.filter((other) => other[part] !== undefined).at(-1)?.[part] ?? (accountBefore ?? account)[part] });
  }
  return left;
}

/** Takes an import back out, even from under newer ones. Everything you typed comes back. */
export const undoImport = (batch: ImportBatch, data: VaultData): Change[] => evened(data, withoutImport(batch, data));

/** Goals pay each purchase after the one before. What costs less than it did goes first: that money can pay for the others. */
function cheaperFirst(txs: readonly Transaction[], data: VaultData): Transaction[] {
  const more = ({ id, cents }: Transaction) => Math.max(0, (data.transaction.get(id)?.cents ?? cents) - cents);
  return [...txs].sort((a, b) => Number(more(a) > 0) - Number(more(b) > 0));
}

/** What you typed, back in the place of the bank's line. What you said about your goals since then still counts. */
function stillFor(data: VaultData, typed: Transaction): Transaction {
  const now = data.transaction.get(typed.id);
  if (!now || (!now.goal && !typed.goal)) return typed;
  const goal = relink(data, now, typed);
  const isSame = goal?.from === typed.goal?.from && JSON.stringify(goal?.parts) === JSON.stringify(typed.goal?.parts);
  return { ...typed, goal: isSame ? typed.goal : goal, since: now.since };
}

/** "Not tracked" money the way an older version kept it with a statement, without what got a name since. */
function sinceThen(data: VaultData, gap: Transaction): Transaction {
  const named = [...data.transaction.values()].flatMap(({ explains }) => (explains?.gap.id === gap.id ? explains.cents : []));
  return { ...gap, cents: gap.cents - sum(named) };
}

function withoutImport({ id }: ImportBatch, data: VaultData): Change[] {
  const batch = data.import.get(id);
  if (!batch) return [];
  const changes: Change[] = [drop('import', id)];
  const gone = [...data.transaction.values()].filter((tx) => tx.importId === id);
  const own = gone.filter((tx) => !batch.replaced.some((one) => one.id === tx.id));
  const itsOwn = [...own.map((tx) => drop('transaction', tx.id)), ...unmoved(data, own)];
  changes.push(...gone.map((tx) => drop('transaction', tx.id)), ...itsOwn);

  const others = [...data.import.values()].filter((other) => other.id !== id && other.accountId === batch.accountId);
  // Its card payment goes too, unless you or a newer statement changed it since.
  const { before: billBefore = null, after: billAfter } = batch.bill ?? {};
  const billNow = billAfter && data.recurring.get(billAfter.id);
  if (billNow && same(billNow, billAfter)) changes.push(billBefore ? put('recurring', { ...billBefore, settled: billNow.settled }) : drop('recurring', billNow.id));

  const newer = others.filter((other) => other.at > batch.at || (other.at === batch.at && other.to >= batch.to)).sort((a, b) => a.at - b.at || (a.to < b.to ? -1 : 1));
  const found = batch.accountBefore;
  const leftByThis = (account: Account | null) => account?.balanceFrom === 'statement' && account.balanceDate === batch.to;
  /** The account without what this statement said. Its number and rate go too, unless a newer one repeated them. */
  const without = (account: Account | null, next: boolean, among: readonly ImportBatch[]): Account | null => {
    const left = leftByThis(account) ? found : account;
    if (left && batch.facts) return { ...left, ...factsWithout(batch, account!, among) };
    return left && found && next ? { ...left, last4: found.last4, apr: found.apr, creditLimit: found.creditLimit, minPayment: found.minPayment, dueDate: found.dueDate } : left;
  };

  // Newer ones remember how this one left things. From now on they remember how things were before it.
  const before = new Map(batch.replaced.map((tx) => [tx.id, tx]));
  newer.forEach((other, i) => {
    const replaced = other.replaced.map((tx) => {
      const first = before.get(tx.id) ?? tx;
      before.delete(tx.id);
      return first;
    });
    const bill = billAfter && same(other.bill?.before, billAfter) ? { ...other.bill!, before: billBefore } : other.bill;
    changes.push(put('import', { ...other, replaced, accountBefore: without(other.accountBefore, i === 0, others.filter(({ at }) => at < other.at)), ...(bill && { bill }) }));
  });
  let priced = applyChanges(data, itsOwn);
  for (const tx of cheaperFirst([...before.values()], data)) {
    if (!data.account.has(tx.accountId)) continue;
    const back = put('transaction', tx.source === 'adjustment' ? sinceThen(data, tx) : stillFor(priced, tx));
    priced = applyChanges(priced, [back]);
    changes.push(back);
  }
  const now = applyChanges(data, changes);
  changes.push(...chain(now, ...(batch.gaps ?? []).map((one) => (then: VaultData) => unnamed(then, one))));

  for (const date of [addDays(batch.from, -1), batch.to]) {
    const snapshot = data.snapshot.get(`${batch.accountId}:${date}`);
    const stillUsed = others.some((other) => other.to === date || addDays(other.from, -1) === date);
    if (snapshot?.from === 'statement' && !stillUsed) changes.push(drop('snapshot', snapshot.id));
  }

  const account = data.account.get(batch.accountId);
  if (!account) return changes;
  let back = without(account, !newer.length, others);
  // When its balance came from this statement, it goes back to the newest one that's left, one statement after the other.
  const left = applyChanges(data, changes);
  for (const other of leftByThis(account) ? [...others].sort((a, b) => (a.to < b.to ? -1 : 1)) : []) {
    const { to, closing, at } = other;
    if (back && back.balanceDate >= to) continue;
    back = { ...account, ...factsWithout(batch, account, others), balance: closing, balanceDate: to, balanceAt: at, ...(account.type === 'card' && { carried: carriedAt(other, back, left) }) };
  }
  if (back) return back === account ? changes : [...changes, put('account', { ...back, name: account.name, spendable: account.spendable })];
  const inUse = [...applyChanges(data, changes).transaction.values()].some((tx) => tx.accountId === account.id);
  return inUse ? changes : chain(data, () => changes, (rest) => deleteAccount(rest, account.id));
}
