import { assign, LAST_RESORT } from '../core/assign';
import { cardState, gapEnd, isAfterBalance, POSTING_DAYS, shrinkGap } from '../core/balances';
import { addDays, diffDays, type ISODate, minDate } from '../core/dates';
import { looksMoved } from '../core/goals';
import { type Identity, identify, isOperation } from '../core/merchants';
import { type Cents, sum } from '../core/money';
import { findPayments, LATE_DAYS, openAccounts } from '../core/payments';
import { changeFrom, hasDates, linkRepeats, provesPayment } from '../core/repeats';
import { cadenceDays } from '../core/schedule';
import { fold } from '../core/text';
import { atBank, deleteAccount, evened, inBatch, relink, unmoved, unnamed } from '../data/actions';
import {
  type Account,
  applyChanges,
  type BalanceSnapshot,
  type Explained,
  type CardFacts,
  chain,
  type Change,
  drop,
  type Id,
  type ImportBatch,
  newId,
  put,
  type Recurring,
  type Rule,
  type Transaction,
  type VaultData,
} from '../data/model';
import { apart, bankKey, dayOf, DAYS_APART, type Origin, originsOf } from './lines';
import { type Choice, place, type Placed } from './place';
import type { Download, ParsedLine, ParsedStatement } from './types';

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

/** Its day and how sure it is, from the files that have it. A statement has the last word. */
function settled(tx: Transaction, origins: readonly Origin[]): Transaction {
  const final = origins.find(({ batch }) => !batch.download);
  return { ...tx, date: dayOf((final ?? origins[0]!).key), posted: final && tx.posted, source: final ? 'statement' : 'download' };
}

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

/** How unlikely it is that this line is what you typed. */
const distance = (tx: Transaction, line: ParsedLine, more: number): number => {
  const days = diffDays(tx.date, line.date) + more;
  // An account prints the day it was posted, rarely before you typed it. A card prints the day you bought it: you typed it a day late.
  const wait = days >= 0 ? days : line.posted ? 0.5 : POSTING_DAYS - days;
  return samePrice(tx, line) ? wait : wait + 2 + 50 * priceGap(tx, line);
};

/** Pairs bank lines with what you typed, as many as possible: whatever misses its line counts twice. */
function pairOff(typed: readonly Transaction[], lines: readonly ParsedLine[], fits: Fits, unlikely: Fits = () => false): Map<ParsedLine, Transaction> {
  const options = typed
    .flatMap((tx) => lines.filter((line) => fits(tx, line)).map((line) => ({ tx, line, far: distance(tx, line, unlikely(tx, line) ? 2 * POSTING_DAYS : 0) })))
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

/** The words of a line without its day, its amount and its numbers. */
const wordsOf = (key: string): string => key.split('|').slice(2).join('|').replace(/\d+/g, '#');
const plain = (text: string): string => ` ${fold(text).replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** The bank's website can name a shop in other words than its statement. This says which one it is, when that's certain. */
function shopFinder(account: Account, mine: readonly Transaction[], origins: ReadonlyMap<Id, Origin[]>, data: VaultData): (line: ParsedLine, identity: Identity) => Identity {
  // A line that a statement named since tells whose words those are, unless the bank uses them for several shops.
  const named = new Map<string, Transaction | null>();
  for (const tx of mine) {
    if (tx.source !== 'statement') continue;
    for (const { batch, key } of origins.get(tx.id) ?? []) {
      if (!batch.download) continue;
      const words = `${tx.cents > 0}${wordsOf(key)}`;
      const before = named.get(words);
      named.set(words, before === undefined || before?.merchant === tx.merchant ? tx : null);
    }
  }
  const bills = [...data.recurring.values()].filter(({ status, merchant, accountId }) => status === 'confirmed' && merchant && !isOperation(merchant) && (!accountId || accountId === account.id));
  return (line, identity) => {
    const tx = named.get(`${line.cents > 0}${wordsOf(bankKey(line))}`);
    if (tx) return { ...identity, name: tx.name, merchant: tx.merchant, ...(tx.categoryBy === 'auto' && { kind: tx.kind, category: tx.categoryId as Identity['category'] }) };
    const text = plain(`${line.type} ${line.text}`);
    const bill = bills.find(({ merchant, min, max }) => text.includes(` ${merchant} `) && -line.cents >= min * 0.97 && -line.cents <= max * 1.03);
    return bill ? { ...identity, merchant: bill.merchant!, kind: 'expense' } : identity;
  };
}

/** Which lines are already here, from another file. */
function knownLines({ lines, from, to, download, type }: ParsedStatement, mine: readonly Transaction[], batches: readonly ImportBatch[]): { known: Map<ParsedLine, Transaction>; origins: Map<Id, Origin[]> } {
  const origins = originsOf(mine, batches);
  const known = new Map<ParsedLine, Transaction>();
  const sameKind = ({ batch }: Origin) => !!batch.download === !!download;

  // What is already here, as a pile to take from: two identical coffees need two matches.
  // Only a file of the same kind for some of the same days can repeat a line word for word. The next card statement
  // can still start with a day from the last one, because it prints the day you bought something.
  const shared = new Map<Transaction, string[]>();
  for (const tx of mine) {
    const keys = origins.get(tx.id)?.filter((origin) => sameKind(origin) && origin.batch.from <= to && from <= origin.batch.to).map(({ key }) => key);
    if (keys?.length) shared.set(tx, keys);
  }
  for (const line of lines) {
    const has = (fits: (key: string) => boolean) => [...shared].find(([, keys]) => keys.some(fits))?.[0];
    // Same month imported in the other language: the words differ, the day and amount don't.
    const found = has((key) => key === bankKey(line)) ?? has((key) => key.startsWith(`${line.date}|${line.cents}|`));
    if (!found) continue;
    shared.delete(found);
    known.set(line, found);
  }

  // A download and a statement tell the same thing in other words, sometimes on another day. The price and the nearest days decide.
  const used = new Set(known.values());
  const other = mine.filter((tx) => !used.has(tx) && origins.has(tx.id) && !origins.get(tx.id)!.some(sameKind));
  const left = lines.filter((line) => !known.has(line));
  const statements = download ? batches.filter((batch) => !batch.download) : [{ from, to }];
  for (const cents of new Set(left.map((line) => line.cents))) {
    const txs = other.filter((tx) => tx.cents === cents).map((tx) => ({ tx, line: null, merchant: tx.merchant, days: [tx.date, tx.posted ?? tx.date], sure: type !== 'card' || !!tx.posted, files: origins.get(tx.id)!.map(({ batch }) => batch) }));
    if (!txs.length) continue;
    const ours = left.filter((line) => line.cents === cents).map((line) => ({ tx: null, line, merchant: identify({ ...line, card: type === 'card' }).merchant, days: [line.date, line.posted ?? line.date], sure: type !== 'card' || !!line.posted, files: [{ from, to }] }));
    const [inDownload, onStatement] = download ? [ours, txs] : [txs, ours];
    // A statement can't have what came after its last day, and a download can't have what was over before its first.
    const could = (a: (typeof inDownload)[number], b: (typeof onStatement)[number]) => b.files.every((file) => a.days[0]! <= file.to) && a.files.every((file) => b.days.some((day) => (b.sure ? day : addDays(day, DAYS_APART)) >= file.from));
    const costs = inDownload.map((a) => onStatement.map((b) => (could(a, b) ? apart(a.days[0]!, b.days, b.sure) + (a.merchant === b.merchant ? 0 : DAYS_APART) : Infinity)));
    // What you bought in a statement's last days can be missing from it. Then two others a day off are less likely than one that isn't there yet.
    const leave = inDownload.map(({ days: [day] }) => {
      const before = Math.max(0, ...statements.filter((s) => s.from <= day! && day! <= s.to).map((s) => diffDays(day!, s.to)));
      return before < DAYS_APART ? 2 * DAYS_APART + 1.5 * before : LAST_RESORT;
    });
    assign(costs, leave).forEach((column, row) => {
      if (column === null) return;
      const pair = [inDownload[row]!, onStatement[column]!];
      known.set(pair.find(({ line }) => line)!.line!, pair.find(({ tx }) => tx)!.tx!);
    });
  }
  return { known, origins };
}

/** `into` is the account it goes to, null for a new one. Left out, the statement itself says it. */
export function reviewStatement(statement: ParsedStatement, data: VaultData, { hash, at, into, newAccount = newId() }: { hash: string; at: number; into?: Account | null; newAccount?: Id }): StatementReview {
  const importId = newId();
  const existing = into === undefined ? findAccount(statement, data.account.values()) : (into ?? undefined);
  const isCard = statement.type === 'card';
  const account: Account = existing ?? {
    id: newAccount,
    name: '',
    bank: statement.bank,
    type: statement.type,
    spendable: !isCard,
    balance: statement.opening ?? 0,
    balanceDate: addDays(statement.from, -1),
    balanceAt: at,
    balanceFrom: 'statement',
    order: data.account.size,
    createdAt: at,
  };
  const mine = [...data.transaction.values()].filter((tx) => tx.accountId === account.id);
  const batches = [...data.import.values()].filter((batch) => batch.accountId === account.id);
  const rules = [...data.rule.values()];

  const { known, origins } = knownLines(statement, mine, batches);
  const confirmed = confirmedBy(statement.lines.filter((line) => !known.has(line)), account, data);
  const replaced: Transaction[] = [];
  const fresh: Transaction[] = [];
  const sameShop = statement.download && shopFinder(account, mine, origins, data);
  const lines = statement.lines.map((line): LineReview => {
    const printed = identify({ ...line, card: isCard });
    const identity = sameShop ? sameShop(line, printed) : printed;
    const rule = ruleFor(identity, line.cents, rules);
    const words = { name: identity.name, merchant: identity.merchant, raw: [line.type, line.text].filter(Boolean).join(' | ') };
    const here = known.get(line);
    if (here) {
      if (statement.download || here.source !== 'download') return { status: 'known', tx: here };
      // The first statement that has it: its day and its words are the ones to go by. What you chose stays.
      return { status: 'known', tx: { ...here, ...words, date: line.date, posted: line.posted, source: 'statement', ...(here.categoryBy === 'auto' && { unsure: undefined, ...applyRule(identity, rule) }) } };
    }

    const tx: Transaction = {
      id: newId(),
      accountId: account.id,
      date: line.date,
      // Also when it's the same day: without it, the day isn't known.
      ...(line.posted && { posted: line.posted }),
      cents: line.cents,
      ...words,
      ...applyRule(identity, rule),
      source: statement.download ? 'download' : 'statement',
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

  const changes: Change[] = lines.filter(({ tx }) => data.transaction.get(tx.id) !== tx).map(({ tx }) => put('transaction', tx));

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
    // A statement that covers it explains it all. A download can still miss the last days.
    const whole = !statement.download && statement.to >= until;
    if (!explained && !whole) continue;
    const left = whole ? null : shrinkGap(gap, explained);
    changes.push(left ? put('transaction', left) : drop('transaction', gap.id));
  }

  const oldBill = [...data.recurring.values()].find((bill) => bill.debtId === account.id);
  const after = applyChanges(data, changes);
  const gaps = [...new Map([...untracked(after), ...untracked(data)].map((gap) => [gap.id, gap])).values()]
    .map((gap): Explained => ({ gap, cents: (data.transaction.get(gap.id)?.cents ?? 0) - (after.transaction.get(gap.id)?.cents ?? 0) }))
    .filter(({ cents }) => cents);
  const updated = nextAccount(statement, account, existing ? after : null, at);
  changes.push(put('account', updated));
  for (const snapshot of snapshotsOf(statement, account.id)) {
    const there = data.snapshot.get(snapshot.id);
    if (!there || (there.from === 'statement' && !statement.download)) changes.push(put('snapshot', snapshot));
  }

  const count = (status: LineReview['status']) => lines.filter((line) => line.status === status).length;
  const also = statement.lines.flatMap((line) => {
    const tx = known.get(line);
    return tx && origins.has(tx.id) ? [{ id: tx.id, key: bankKey(line) }] : [];
  });
  const batch: ImportBatch = {
    id: importId,
    ...(statement.download && { download: true }),
    ...(statement.layout && { layout: statement.layout }),
    ...(statement.flipped && { flipped: true }),
    fileHash: hash,
    bank: statement.bank,
    accountId: account.id,
    from: statement.from,
    to: statement.to,
    opening: statement.opening,
    closing: statement.closing,
    ...(statement.asOf && { asOf: statement.asOf }),
    added: count('new'),
    duplicates: count('known'),
    matched: count('matched'),
    at,
    ...(also.length && { also }),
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
      batches.find(
        (other) => !!other.download === !!statement.download && other.from === statement.from && other.to === statement.to && (other.fileHash === hash || batch.added + batch.matched === 0),
      ) ?? null,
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

/** The day a file's closing balance is from. */
const closedOn = ({ to, asOf }: Pick<ImportBatch, 'to' | 'asOf'>): ISODate => asOf ?? to;

/** Moves the known balance to the end of the statement, unless you typed a newer one. */
function nextAccount(statement: ParsedStatement, account: Account, known: VaultData | null, at: number): Account {
  const { minPayment, dueDate, ...rest } = factsOf(statement);
  // An older statement doesn't take the place of what the newest one asks.
  const facts: CardFacts = { ...rest, ...(dueDate && dueDate > (account.dueDate ?? '') && { minPayment, dueDate }) };
  const { closing, download } = statement;
  const day = closedOn(statement);
  // You can type a balance on the day a statement ends, and it's newer. On the day of a download, the bank knows better.
  // A statement holds its whole last day, and a download only what was there by then.
  const wins = download ? account.balanceFrom !== 'statement' : account.balanceFrom === 'download';
  const older = day < account.balanceDate || (day === account.balanceDate && !wins);
  if (closing === null || (known && older)) return { ...account, ...facts };
  return {
    ...account,
    ...facts,
    balance: closing,
    balanceDate: day,
    balanceAt: at,
    balanceFrom: download ? 'download' : 'statement',
    ...(statement.type === 'card' && { carried: carriedAt({ closing, to: day }, known && account, known) }),
  };
}

/** The old debt in what a card statement ends on: the rest is purchases made since `before`. All of it when nothing is known from before. */
function carriedAt({ closing, to }: { closing: Cents; to: ISODate }, before: Account | null, data: VaultData | null): Cents {
  const owed = Math.max(0, -closing);
  if (!before || !data) return owed;
  const txs = [...data.transaction.values()];
  const { planned } = findPayments(openAccounts(data.account.values()), txs, [...data.recurring.values()].filter(hasDates));
  return Math.max(0, Math.min(owed, cardState(before, txs, { plannedPayments: planned, until: to }).carried));
}

/** The balances a file prints, each with its day. */
const printed = ({ from, to, asOf, opening, closing }: Pick<ImportBatch, 'from' | 'to' | 'asOf' | 'opening' | 'closing'>): [ISODate, Cents][] => [
  ...(opening === null ? [] : [[addDays(from, -1), opening] as [ISODate, Cents]]),
  ...(closing === null ? [] : [[closedOn({ to, asOf }), closing] as [ISODate, Cents]]),
];

function snapshotsOf(statement: ParsedStatement, accountId: string): BalanceSnapshot[] {
  const at = (date: ISODate, cents: Cents): BalanceSnapshot => ({ id: `${accountId}:${date}`, accountId, date, cents, from: 'statement' });
  return printed(statement).map(([date, cents]) => at(date, cents));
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

/** One account in a file you picked. */
export type BankFile = {
  key: string;
  hash: string;
  /** The id of the account it starts, if it does. It stays the same each time the file is looked at. */
  newAccount: Id;
} & ({ statement: ParsedStatement } | { download: Download });
/** What you said about files, by their key. */
export type Said = ReadonlyMap<string, Choice>;

export interface FileReview extends Pick<Placed, 'ask' | 'account' | 'choices' | 'canBeNew' | 'stranger' | 'sample'> {
  key: string;
  file: BankFile;
  /** Null while the app needs something from you. */
  review: StatementReview | null;
}

const newest = (file: BankFile): ISODate => ('statement' in file ? file.statement : file.download).to;

/** Reviews several files at once, oldest first, each one knowing what the ones before it would add. */
export function reviewFiles(files: readonly BankFile[], data: VaultData, { at, withBill = true, said }: { at: number; withBill?: boolean; said?: Said }): FileReview[] {
  let state = data;
  return [...files]
    .sort((a, b) => (newest(a) < newest(b) ? -1 : newest(a) > newest(b) ? 1 : 0))
    .map((file) => {
      const { key, hash, newAccount } = file;
      const placed: Placed = 'statement' in file ? { statement: file.statement, ask: null, choices: [], canBeNew: false, stranger: false } : place(file.download, state, said?.get(key));
      const { statement, ...rest } = placed;
      if (!statement) return { ...rest, key, file, review: null };
      const review = reviewStatement(statement, state, { hash, at, newAccount, ...('download' in file && { into: placed.account ?? null }) });
      state = applyChanges(state, saveReview(review, { withBill }));
      return { ...rest, key, file, review };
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

/** How much of some "not tracked" money a statement explained, the way an older version kept it: how it was before. */
function explainedBy(data: VaultData, gap: Transaction): Explained {
  const since = [...data.transaction.values()].flatMap(({ explains }) => (explains?.gap.id === gap.id ? explains.cents : []));
  const others = [...data.import.values()].map((batch) => inBatch(batch, gap));
  return { gap, cents: gap.cents - (data.transaction.get(gap.id)?.cents ?? 0) - sum(since) - sum(others) };
}

/** Money that lost its name with one file, for the files that are left: each explains what its own lines can. */
function stillExplained(data: VaultData, id: Id): Change[] {
  const open = data.transaction.get(id);
  const account = open && data.account.get(open.accountId);
  if (!open || !account) return [];
  const files = [...data.import.values()].filter(({ accountId, at }) => accountId === account.id && at > open.createdAt).sort((a, b) => a.at - b.at || (a.to < b.to ? -1 : 1));
  const mine = [...data.transaction.values()].filter(({ accountId }) => accountId === account.id);
  const bills = linkRepeats(mine, [...data.recurring.values()]);
  // What you had typed was never part of it.
  const typed = new Set(files.flatMap(({ replaced }) => replaced.map((tx) => tx.id)));
  const lines = mine.filter((tx) => tx.kind === open.kind && tx.date > (open.since ?? open.date) && tx.date <= gapEnd(open, account) && tx.createdAt > open.createdAt && !typed.has(tx.id) && !bills.has(tx.id));
  return chain(
    data,
    ...files.map((file) => (now: VaultData): Change[] => {
      const gap = now.transaction.get(id);
      const more = sum(lines.filter(({ importId }) => importId === file.id).map(({ cents }) => cents)) - inBatch(file, open);
      if (!gap || !more || more > 0 !== gap.cents > 0) return [];
      const left = shrinkGap(gap, more);
      const cents = inBatch(file, gap) + gap.cents - (left?.cents ?? 0);
      return [left ? put('transaction', left) : drop('transaction', id), put('import', { ...now.import.get(file.id)!, gaps: [...(file.gaps ?? []).filter((one) => one.gap.id !== id), { gap, cents }] })];
    }),
  );
}

function withoutImport({ id }: ImportBatch, data: VaultData): Change[] {
  const batch = data.import.get(id);
  if (!batch) return [];
  const changes: Change[] = [drop('import', id)];
  const others = [...data.import.values()].filter((other) => other.id !== id && other.accountId === batch.accountId);

  // A line stays as long as one of its files does. The next one that has it takes it over.
  const origins = originsOf([...data.transaction.values()], [batch, ...others]);
  const kept = new Map<Id, ImportBatch>();
  const gone: Transaction[] = [];
  for (const tx of data.transaction.values()) {
    const files = origins.get(tx.id) ?? [];
    const left = files.filter((origin) => origin.batch.id !== id);
    if (tx.importId === id && !left.length) gone.push(tx);
    if (left.length === files.length || !left.length) continue;
    const { batch: next, key } = left.find((origin) => origin.batch.id === tx.importId) ?? left[0]!;
    if (tx.importId === id) kept.set(tx.id, next);
    changes.push(put('transaction', { ...settled(tx, left), importId: next.id, bankKey: key }));
  }
  // Cash from a machine that stays here also stays in the wallet.
  const machine = [...kept].map(([txId, next]) => ({ tx: data.transaction.get(txId)!, next })).filter(({ tx }) => tx.merchant === 'cash-out');
  for (const tx of gone) {
    const at = machine.findIndex((out) => tx.accountId !== batch.accountId && tx.cents === -out.tx.cents);
    if (at < 0) changes.push(drop('transaction', tx.id));
    else changes.push(put('transaction', { ...tx, importId: machine.splice(at, 1)[0]!.next.id }));
  }
  const own = gone.filter((tx) => tx.accountId === batch.accountId && !batch.replaced.some((one) => one.id === tx.id));
  const itsOwn = [...own.map((tx) => drop('transaction', tx.id)), ...unmoved(data, own)];
  changes.push(...itsOwn);

  // Its card payment goes too, unless you or a newer statement changed it since.
  const { before: billBefore = null, after: billAfter } = batch.bill ?? {};
  const billNow = billAfter && data.recurring.get(billAfter.id);
  if (billNow && same(billNow, billAfter)) changes.push(billBefore ? put('recurring', { ...billBefore, settled: billNow.settled }) : drop('recurring', billNow.id));

  const newer = others.filter((other) => other.at > batch.at || (other.at === batch.at && other.to >= batch.to)).sort((a, b) => a.at - b.at || (a.to < b.to ? -1 : 1));
  const found = batch.accountBefore;
  const leftByThis = (account: Account | null) =>
    batch.closing !== null && account?.balanceFrom === (batch.download ? 'download' : 'statement') && account.balanceDate === closedOn(batch);
  /** The account without what this statement said. Its number and rate go too, unless a newer one repeated them. */
  const without = (account: Account | null, next: boolean, among: readonly ImportBatch[]): Account | null => {
    const left = leftByThis(account) ? found : account;
    if (left && batch.facts) return { ...left, ...factsWithout(batch, account!, among) };
    return left && found && next ? { ...left, last4: found.last4, apr: found.apr, creditLimit: found.creditLimit, minPayment: found.minPayment, dueDate: found.dueDate } : left;
  };

  // Newer ones remember how this one left things. From now on they remember how things were before it.
  const before = new Map(batch.replaced.map((tx) => [tx.id, tx]));
  for (const other of others) {
    const place = newer.indexOf(other);
    const taken = [...kept].filter(([, next]) => next === other).map(([txId]) => txId);
    if (place < 0 && !taken.length) continue;
    const first = (tx: Transaction): Transaction => {
      const was = before.get(tx.id) ?? tx;
      before.delete(tx.id);
      return was;
    };
    const replaced = place < 0 ? other.replaced : other.replaced.map(first);
    // What you typed for a line that stays only comes back once its last file goes.
    const waiting = taken.flatMap((txId) => before.get(txId) ?? []).map(first);
    const bill = billAfter && same(other.bill?.before, billAfter) ? { ...other.bill!, before: billBefore } : other.bill;
    changes.push(
      put('import', {
        ...other,
        replaced: [...replaced, ...waiting],
        ...(taken.length && { also: other.also?.filter((line) => !taken.includes(line.id)) }),
        ...(place >= 0 && { accountBefore: without(other.accountBefore, place === 0, others.filter(({ at }) => at < other.at)) }),
        ...(bill && { bill }),
      }),
    );
  }
  let priced = applyChanges(data, itsOwn);
  for (const tx of cheaperFirst([...before.values()].filter(({ source }) => source !== 'adjustment'), data)) {
    if (!data.account.has(tx.accountId)) continue;
    const back = put('transaction', stillFor(priced, tx));
    priced = applyChanges(priced, [back]);
    changes.push(back);
  }
  const unexplained = [...(batch.gaps ?? []), ...[...before.values()].filter(({ source }) => source === 'adjustment').map((gap) => explainedBy(data, gap))];
  changes.push(...chain(applyChanges(data, changes), ...unexplained.flatMap((one) => [(then: VaultData) => unnamed(then, one), (then: VaultData) => stillExplained(then, one.gap.id)])));

  // Statements last: they know better than a download of the same day.
  const stillPrinted = new Map([...others].sort((a, b) => Number(!!b.download) - Number(!!a.download)).flatMap(printed));
  for (const [date] of printed(batch)) {
    const snapshot = data.snapshot.get(`${batch.accountId}:${date}`);
    if (snapshot?.from !== 'statement') continue;
    const cents = stillPrinted.get(date);
    if (cents === undefined) changes.push(drop('snapshot', snapshot.id));
    else if (cents !== snapshot.cents) changes.push(put('snapshot', { ...snapshot, cents }));
  }

  const account = data.account.get(batch.accountId);
  if (!account) return changes;
  let back = without(account, !newer.length, others);
  // When its balance came from this statement, it goes back to the newest one that's left, one file after the other.
  const left = applyChanges(data, changes);
  const inOrder = [...others].sort((a, b) => (closedOn(a) < closedOn(b) ? -1 : closedOn(a) > closedOn(b) ? 1 : Number(!!b.download) - Number(!!a.download)));
  for (const other of leftByThis(account) ? inOrder : []) {
    const { closing, at, download } = other;
    const to = closedOn(other);
    if (closing === null) continue;
    if (back && (back.balanceDate > to || (back.balanceDate === to && (download || back.balanceFrom !== 'download')))) continue;
    const balanceFrom = download ? 'download' : 'statement';
    back = { ...account, ...factsWithout(batch, account, others), balance: closing, balanceDate: to, balanceAt: at, balanceFrom, ...(account.type === 'card' && { carried: carriedAt({ closing, to }, back, left) }) };
  }
  // An account that files started goes with the last of them, unless its balance is yours.
  if (!found && !others.length && account.balanceFrom !== 'you') back = null;
  if (back) return back === account ? changes : [...changes, put('account', { ...back, name: account.name, spendable: account.spendable })];
  const inUse = [...applyChanges(data, changes).transaction.values()].some((tx) => tx.accountId === account.id);
  return inUse ? changes : chain(data, () => changes, (rest) => deleteAccount(rest, account.id));
}
