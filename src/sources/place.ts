import { diffDays, type ISODate, maxDate, minDate } from '../core/dates';
import { identify, isOperation } from '../core/merchants';
import type { Account, Id, ImportBatch, Transaction, VaultData } from '../data/model';
import { bankKey, dayOf, DAYS_APART, originsOf } from './lines';
import type { Download, ParsedLine, ParsedStatement } from './types';

/** What you said about a file. */
export interface Choice {
  accountId?: Id | 'new' | undefined;
  /** The file has money out above zero. */
  flip?: boolean | undefined;
}

/** Where a download goes, or what only you can say. */
export interface Placed {
  statement: ParsedStatement | null;
  /** The account it goes to. Undefined when that's a new one, or not known yet. */
  account?: Account | undefined;
  /** nowhere: none of your accounts can have it, and it doesn't say enough to start one. */
  ask: 'account' | 'way' | 'nowhere' | null;
  choices: Account[];
  canBeNew: boolean;
  /** Nothing in it is among what the account already has for those days. */
  stranger: boolean;
  /** The line to ask about. */
  sample?: ParsedLine | undefined;
}

/** What a file looks like every time: its columns, and the number it goes by. */
export const layoutOf = ({ layout, last4 }: Download): string => (last4 ? `${layout} ${last4}` : layout);

interface Compared {
  /** Lines that are already here, as printed and turned around. */
  same: number;
  turned: number;
  /** Most of the days they share has the same lines, at more than one price. */
  proof: boolean;
  /** Both have lines for days they share, and not one of them is the same. */
  nothing: boolean;
}

/** Puts a file next to what other files brought for an account, whatever words and days those had. */
function compare({ lines, from, to, signed }: Download, account: Account, data: VaultData): Compared {
  const batches = [...data.import.values()].filter((batch) => batch.accountId === account.id && batch.from <= to && from <= batch.to);
  const inside = (date: ISODate) => batches.some((batch) => maxDate(batch.from, from) <= date && date <= minDate(batch.to, to));
  const here = [...data.transaction.values()].filter((tx) => tx.accountId === account.id && (tx.source === 'statement' || tx.source === 'download'));
  const found = (sign: 1 | -1): ParsedLine[] => {
    const left = new Map<number, Transaction[]>();
    for (const tx of here) left.set(tx.cents, [...(left.get(tx.cents) ?? []), tx]);
    return lines.filter((line) => {
      const same = left.get(sign * line.cents) ?? [];
      const twin = same.findIndex((tx) => [tx.date, tx.posted ?? tx.date].some((date) => Math.abs(diffDays(date, line.date)) <= DAYS_APART));
      return twin >= 0 && same.splice(twin, 1).length > 0;
    });
  };
  const [same, turned] = [found(1), found(-1)];
  const best = !signed && turned.length > same.length ? turned : same;
  const shared = lines.filter(({ date }) => inside(date)).length;
  const known = best.filter(({ date }) => inside(date));
  return {
    same: same.length,
    turned: turned.length,
    proof: new Set(known.map(({ cents }) => cents)).size > 1 && known.length * 2 > shared,
    // A single line can sit on the other side of the edge.
    nothing: !same.length && !turned.length && Math.max(shared, here.filter(({ date }) => inside(date)).length) > 1,
  };
}

/** Files that look the same repeat the days they share word for word. Gives how many lines are the same, and how many only one of them has. */
function repeated({ lines, from, to }: Download, batches: readonly ImportBatch[], data: VaultData): { same: number; other: number } {
  const ours = new Set(batches.map(({ id }) => id));
  const theirs = new Map<string, number>();
  for (const origins of originsOf([...data.transaction.values()], [...data.import.values()]).values()) {
    // Once for each purchase, however many of these files have it.
    const origin = origins.find(({ batch }) => ours.has(batch.id));
    if (!origin || dayOf(origin.key) < from || dayOf(origin.key) > to) continue;
    const [date, cents, ...words] = origin.key.split('|');
    const key = [date, (origin.batch.flipped ? -1 : 1) * Number(cents), ...words].join('|');
    theirs.set(key, (theirs.get(key) ?? 0) + 1);
  }
  let same = 0;
  let other = 0;
  for (const line of lines) {
    const left = theirs.get(bankKey(line)) ?? 0;
    if (left) {
      same++;
      theirs.set(bankKey(line), left - 1);
    } else if (batches.some((batch) => batch.from <= line.date && line.date <= batch.to)) other++;
  }
  for (const left of theirs.values()) other += left;
  return { same, other };
}

/** The line you will recognize best: something bought in a shop. */
const sampleOf = ({ lines }: Download): ParsedLine | undefined => lines.find((line) => !isOperation(identify({ ...line, cents: -Math.abs(line.cents), card: false }).merchant)) ?? lines[0];

/** Undefined when nothing says it for certain. */
function flipOf(file: Download, account: Account, { same, turned }: Compared, before: ImportBatch | undefined): boolean | undefined {
  if (file.signed) return false;
  if (before) return !!before.flipped;
  if (Math.abs(same - turned) > 1) return turned > same;
  // A balance that follows from the lines turns with them. Money in the bank is above zero, and what a card owes is below.
  const { opening, closing, lines } = file;
  if (opening === null || closing === null) return undefined;
  if (account.type !== 'card') return opening > 0 && closing > 0 ? false : undefined;
  // You buy with a card more often than you pay it.
  const out = lines.filter(({ cents }) => cents < 0).length;
  if (opening < 0 && closing < 0) return out * 2 > lines.length ? false : undefined;
  return opening > 0 && closing > 0 && out * 2 < lines.length ? true : undefined;
}

/** Finds the account a download belongs to and which way its money went. What nothing says for certain is asked. */
export function place(file: Download, data: VaultData, said: Choice = {}): Placed {
  const choices = [...data.account.values()]
    .filter(({ type, bank, closed }) => !closed && ['chequing', 'savings', 'card'].includes(type) && (!file.type || (type === 'card') === (file.type === 'card')) && (!file.bank || bank === file.bank))
    .sort((a, b) => a.order - b.order);
  const canBeNew = !!file.bank && !!file.type && file.closing !== null;
  const layout = layoutOf(file);
  const before = [...data.import.values()].filter((batch) => batch.layout === layout).sort((a, b) => b.at - a.at);

  const find = (): Account | 'new' | undefined => {
    if (said.accountId === 'new') return canBeNew ? 'new' : undefined;
    const chosen = choices.find(({ id }) => id === said.accountId);
    if (chosen) return chosen;
    const numbered = choices.filter(({ last4 }) => file.last4 && last4 === file.last4);
    if (numbered.length) return numbered.find(({ type }) => type === file.type) ?? numbered[0];

    // Files that look the same: the account whose days they repeat.
    const used = choices.flatMap((account) => {
      const batches = before.filter(({ accountId }) => accountId === account.id);
      return batches.length ? [{ account, ...repeated(file, batches, data) }] : [];
    });
    const fits = used.filter(({ same, other }) => same > other).sort((a, b) => b.same - b.other - (a.same - a.other));
    if (fits.length && (fits.length === 1 || fits[0]!.same - fits[0]!.other > fits[1]!.same - fits[1]!.other)) return fits[0]!.account;

    // The first of its kind: the account that has these lines from another file. A few could be a coincidence, like the same coffee.
    const compared = choices.map((account) => ({ account, ...compare(file, account, data) }));
    // Another number is another account, until you say it isn't.
    const proven = compared.filter(({ proof, account: { last4 } }) => proof && (!file.last4 || !last4 || last4 === file.last4));
    if (!used.length && proven.length === 1) return proven[0]!.account;

    // A number you gave an account to stays with it. Without one, the next file could be your other account.
    if (file.last4 && used.length === 1) return used[0]!.account;
    if (used.length && choices.length > 1) return undefined;

    const open = file.last4 ? choices.filter(({ last4, type }) => !last4 && type === file.type) : choices;
    if (open.length === 1 && !compared.find(({ account }) => account === open[0])!.nothing) return open[0];
    return !choices.length && canBeNew ? 'new' : undefined;
  };

  const found = find();
  const base = { choices, canBeNew, stranger: false };
  if (!found) return { ...base, statement: null, ask: choices.length || canBeNew ? 'account' : 'nowhere' };

  const account = found === 'new' ? undefined : found;
  const bank = account?.bank ?? file.bank!;
  const type = (account?.type ?? file.type!) as ParsedStatement['type'];
  const compared = account ? compare(file, account, data) : { same: 0, turned: 0, proof: false, nothing: false };
  const as = account ?? ({ type } as Account);
  const flip = said.flip ?? flipOf(file, as, compared, before.find(({ accountId }) => accountId === account?.id));
  if (flip === undefined) return { ...base, account, statement: null, ask: 'way', sample: sampleOf(file) };

  const way = flip ? -1 : 1;
  // Only a balance worked out from the lines turns with them. One printed on its own is what it is.
  const follows = file.opening === null ? 1 : way;
  const turn = (cents: number | null, by: number) => (cents === null ? null : by * cents || 0);
  const last4 = account?.last4 ?? file.last4;
  return {
    ...base,
    account,
    ask: null,
    stranger: compared.nothing,
    statement: {
      download: true,
      layout,
      ...(flip && { flipped: true }),
      bank,
      type,
      ...(last4 && { last4 }),
      from: file.from,
      to: file.to,
      opening: turn(file.opening, follows),
      closing: turn(file.closing, follows),
      ...(file.asOf && { asOf: file.asOf }),
      offBy: null,
      lines: flip ? file.lines.map((line) => ({ ...line, cents: -line.cents })) : file.lines,
    },
  };
}
