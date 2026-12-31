import { addDays, daysInMonth, diffDays, type ISODate, maxDate, minDate, toISO } from '../../core/dates';
import { type Cents, parseAmount } from '../../core/money';
import { fold } from '../../core/text';
import type { BankId } from '../../data/model';
import { fullDates } from '../pdf/words';
import type { Download, ParsedLine } from '../types';
import { DownloadProblem } from './problem';

/** Cuts a table into cells. Quotes can hold commas and line breaks. */
export function cells(text: string, comma: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const end = () => {
    rows.at(-1)!.push(cell.replace(/\s+/g, ' ').trim());
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const letter = text[i]!;
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (letter === '"' && !cell.trim()) quoted = true;
    else if (letter === comma) end();
    else if (letter === '\n') {
      end();
      rows.push([]);
    } else if (letter !== '\r') cell += letter;
  }
  end();
  return rows.filter((row) => row.some(Boolean));
}

const NAMES = {
  posted: /^(date )?(posted|posting|poste|d'inscription|de comptabilisation|de report)|^(posting|posted) date/,
  date: /^date|date$/,
  out: /^(debits?|withdrawals?|retraits?|money out|paid out|sorties?)\b/,
  in: /^(credits?|deposits?|depots?|money in|paid in|entrees?)\b/,
  balance: /^(running )?(balance|solde)/,
  status: /^(status|statut|etat)$/,
  amount: /amount|montant/,
  kind: /type/,
  sub: /^(sous|sub)[- ]?description/,
  text: /description|detail|merchant|commercant|libelle|payee|beneficiaire|memo|^(name|nom)$/,
} as const;
type Column = keyof typeof NAMES;

/** Says what each column is, from the names on top. The first pattern that fits decides. */
function named(row: readonly string[]): Partial<Record<Column, number[]>> | null {
  const found: Partial<Record<Column, number[]>> = {};
  row.forEach((cell, i) => {
    const name = fold(cell);
    if (!name || /\d/.test(name)) return;
    const column = (Object.keys(NAMES) as Column[]).find((key) => NAMES[key].test(name));
    if (column) (found[column] ??= []).push(i);
  });
  const money = found.amount ?? found.out ?? found.in;
  return (found.date ?? found.posted) && money ? found : null;
}

type ReadDay = (cell: string) => ISODate | null;
const real = (year: number, month: number, day: number): ISODate | null => (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month) ? toISO(year, month, day) : null);
const digits = (pattern: RegExp, [y, m, d]: readonly [number, number, number]): ReadDay => (cell) => {
  const found = pattern.exec(cell);
  if (!found) return null;
  const year = Number(found[y]);
  return real(year < 100 ? 2000 + year : year, Number(found[m]), Number(found[d]));
};
const LATER = '(?:[ T]\\d{1,2}:\\d{2}.*)?$';
const SHORT = new RegExp(`^(\\d{1,2})[/.-](\\d{1,2})[/.-](\\d{4}|\\d{2})${LATER}`);
const DAYS: readonly ReadDay[] = [
  digits(new RegExp(`^(\\d{4})[/.-](\\d{1,2})[/.-](\\d{1,2})${LATER}`), [1, 2, 3]),
  digits(/^(\d{4})(\d{2})(\d{2})$/, [1, 2, 3]),
  digits(SHORT, [3, 1, 2]),
  digits(SHORT, [3, 2, 1]),
  (cell) => fullDates(fold(cell))[0] ?? null,
];

/** Reads a whole column of days the same way. 03/04 can be two days: the one that makes no sense for a download falls off. */
function daysIn(column: readonly string[], today: ISODate): ISODate[] | null {
  const ways = DAYS.map((read) => column.map(read)).filter((days): days is ISODate[] => days.every((day) => day !== null && day <= addDays(today, 1)));
  const inOrder = (days: ISODate[]) => days.every((day, i) => !i || day <= days[i - 1]!) || days.every((day, i) => !i || day >= days[i - 1]!);
  const different = ways.filter((days, i) => ways.findIndex((other) => other.join() === days.join()) === i);
  if (different.length < 2) return different[0] ?? null;
  const sorted = different.filter(inOrder);
  const left = sorted.length ? sorted : different;
  if (left.length === 1) return left[0]!;
  // A download is a few weeks without holes, not the same day of every month.
  const span = (days: ISODate[]) => diffDays(days.reduce((a, b) => (a < b ? a : b)), days.reduce((a, b) => (a > b ? a : b)));
  const [short, long] = [...left].sort((a, b) => span(a) - span(b)) as [ISODate[], ISODate[]];
  if (span(long) > 4 * Math.max(7, span(short))) return short;
  throw new DownloadProblem('days');
}

const amountIn = (cell: string): Cents | null => {
  const text = cell.replace(/^[+']|'$|(cad|\$)$/gi, '').trim();
  // Whole numbers without cents are references, unless the column says otherwise.
  return /\d/.test(text) ? parseAmount(text) : null;
};
const isAmount = (cell: string) => /^[-+(−]?\s*\$?\s*[\d\s.,]+[.,]\d{2}\s*[-$)]?$/.test(cell);

const WAITING = /pending|attente|en cours|autoris|authoriz|processing/;
const SAYS_OUT = /^(debit|dr|withdrawal|retrait)$/;
const SAYS_IN = /^(credit|cr|deposit|depot)$/;
const CHARGED = /^(fees?|frais|service charge|frais de service)$/;

/** Which way each amount went, from the words next to some of them. Null when no line has such a word. */
function waysOf(kinds: readonly string[], amounts: readonly Cents[]): Cents[] | null {
  const said = kinds.map((kind) => (SAYS_OUT.test(kind) ? -1 : SAYS_IN.test(kind) ? 1 : 0));
  if (!said.some(Boolean)) return null;
  if (said.every(Boolean)) return amounts.map((cents, i) => said[i]! * Math.abs(cents));
  // With amounts below zero, the lines that say it show what the sign means for the others.
  const signs = new Set(said.flatMap((way, i) => (way && amounts[i] ? [way * Math.sign(amounts[i])] : [])));
  if (amounts.some((cents) => cents < 0) && signs.size === 1) return amounts.map((cents) => [...signs][0]! * cents);
  return amounts.map((cents, i) => {
    const way = said[i] || (CHARGED.test(kinds[i]!) ? -1 : 0);
    if (!way) throw new DownloadProblem('unknown');
    return way * Math.abs(cents);
  });
}

/** Scotia puts the first five letters of the town right behind the twenty it has for the shop. */
const withoutTown = (text: string): string => text.replace(/"([OX]pos .{20})[^"]{1,5} ?"/gi, '"$1"');

interface Known {
  bank?: BankId;
  type?: Download['type'];
  last4?: string;
  /** The day the file was made. */
  taken?: ISODate;
}

/** What the bank's own table and the name of the file say about the account. Only for a table that is known to be Scotia's. */
function knownFrom(top: readonly string[], columns: Partial<Record<Column, number[]>>, rows: readonly string[][], name: string): Known {
  if (!/^(filtre|filter)$/.test(fold(top[0] ?? '')) || !columns.sub) return {};
  const numbers = top.map((_, i) => new Set(rows.map((row) => /^[*x]{4,} ?(\d{4})$/i.exec(row[i] ?? '')?.[1]))).find((found) => !found.has(undefined));
  const [, digits, month, day, year] = /(?:^|\D)(\d{4})_(\d{2})(\d{2})(\d{2})(?!\d)/.exec(name) ?? [];
  const [inside] = numbers?.size === 1 ? numbers : [];
  const last4 = inside ?? digits;
  const taken = real(2000 + Number(year), Number(month), Number(day));
  return {
    bank: 'scotia',
    type: numbers || !columns.balance ? 'card' : /pargne|saving/.test(fold(name)) ? 'savings' : 'chequing',
    ...(last4 && { last4 }),
    ...(taken && { taken }),
  };
}

/** Without names on top, the cells themselves say what a column is. */
function guessed(rows: readonly string[][], today: ISODate): Partial<Record<Column, number[]>> | null {
  const width = Math.max(...rows.map((row) => row.length));
  const columns = Array.from({ length: width }, (_, i) => rows.map((row) => row[i] ?? ''));
  const found: Partial<Record<Column, number[]>> = {};
  const add = (column: Column, i: number) => (found[column] ??= []).push(i);
  columns.forEach((column, i) => {
    const full = column.filter(Boolean);
    if (full.length === rows.length && !found.date && DAYS.some((read) => column.every((cell) => read(cell) && read(cell)! <= addDays(today, 1)))) add('date', i);
    else if (full.length && full.every(isAmount)) add('amount', i);
    else if (full.some((cell) => /[a-z]{2}/i.test(cell))) add(full.every((cell) => SAYS_OUT.test(fold(cell)) || SAYS_IN.test(fold(cell))) ? 'kind' : 'text', i);
  });
  // More than one column of numbers could be a balance, or money out and money in. Nothing says which.
  return found.date && found.amount?.length === 1 && found.text ? found : null;
}

/** Follows the balances from line to line. They count too when they say what is owed, and not at all when they don't add up. */
function balances(lines: readonly ParsedLine[], printed: readonly (Cents | null)[]): Pick<Download, 'opening' | 'closing'> {
  const none = { opening: null, closing: null };
  if (lines.length < 2 || printed.some((balance) => balance === null)) return none;
  const all = printed as readonly Cents[];
  const days = lines.map(({ date, posted }) => posted ?? date);
  const found: Pick<Download, 'opening' | 'closing'>[] = [];
  for (const way of [1, -1]) {
    if (days[0]! <= days.at(-1)! && lines.every(({ cents }, i) => !i || all[i]! - all[i - 1]! === way * cents)) found.push({ opening: way * all[0]! - lines[0]!.cents, closing: way * all.at(-1)! });
    if (days[0]! >= days.at(-1)! && lines.every(({ cents }, i) => i === lines.length - 1 || all[i]! - all[i + 1]! === way * cents)) found.push({ opening: way * all.at(-1)! - lines.at(-1)!.cents, closing: way * all[0]! });
  }
  // Money in and out that cancel each other can add up in both directions.
  return found.length && found.every(({ closing }) => closing === found[0]!.closing) ? found[0]! : none;
}

/** Reads the table a bank's website gives, whatever its columns are called. What it can't be sure of is left open, never guessed. */
export function readCsv(text: string, today: ISODate, name = ''): Download[] {
  if (/^\s*</.test(text)) throw new DownloadProblem('unknown');
  const tables = [',', ';', '\t'].map((comma) => cells(withoutTown(text), comma));
  const best = tables.map((rows) => {
    const top = rows.slice(0, 15).findIndex((row) => named(row));
    return { rows, top, columns: top < 0 ? null : named(rows[top]!) };
  });
  let found = best.find(({ columns }) => columns);
  if (!found) {
    const rows = tables.reduce((a, b) => (Math.max(...a.map((row) => row.length)) >= Math.max(...b.map((row) => row.length)) ? a : b));
    const columns = rows.length ? guessed(rows, today) : null;
    if (!columns) throw new DownloadProblem('unknown');
    found = { rows, top: -1, columns };
  }
  const columns = found.columns!;
  const first = (column: Column) => columns[column]?.[0];
  const at = (row: readonly string[], column: Column) => (first(column) === undefined ? '' : (row[first(column)!] ?? ''));

  const amounts = (row: readonly string[]) => [at(row, 'amount'), at(row, 'out'), at(row, 'in')].map(amountIn);
  const dayColumn: Column = columns.date ? 'date' : 'posted';
  const rows = found.rows.slice(found.top + 1).filter((row) => /\d/.test(at(row, dayColumn)) && amounts(row).some(Boolean) && !WAITING.test(fold(at(row, 'status'))));
  if (!rows.length) throw new DownloadProblem('empty');

  const days = daysIn(rows.map((row) => at(row, dayColumn)), today);
  if (!days) throw new DownloadProblem('unknown');
  const posted = dayColumn === 'date' && columns.posted ? daysIn(rows.map((row) => at(row, 'posted') || at(row, 'date')), today) : null;

  const kinds = rows.map((row) => fold(at(row, 'kind')));
  const ways = columns.amount ? waysOf(kinds, rows.map((row) => amounts(row)[0] ?? 0)) : null;
  const known = found.top < 0 ? {} : knownFrom(found.rows[found.top]!, columns, rows, name);
  // For an account it says what was done, and then where. For a card, where and in which town.
  const isDone = !!known.type && known.type !== 'card';
  const lines = rows.map((row, i): ParsedLine => {
    const [amount, out, into] = amounts(row);
    const cents = !columns.amount ? Math.abs(into ?? 0) - Math.abs(out ?? 0) : ways ? ways[i]! : (amount ?? 0);
    const [text, sub] = [(columns.text ?? []).map((column) => row[column] ?? ''), at(row, 'sub').replace(/ ?\((samsung|apple|google) pay\)$/i, '')];
    const words = (isDone ? [sub] : [...text, sub]).filter((word) => /\p{L}/u.test(word));
    return {
      date: days[i]!,
      ...(posted && posted[i] !== days[i] && { posted: posted[i]! }),
      type: isDone ? text.join(' ') : SAYS_OUT.test(kinds[i]!) || SAYS_IN.test(kinds[i]!) ? '' : at(row, 'kind'),
      text: [...new Set(words)].join(' '),
      cents,
    };
  });

  const all = lines.map(({ date, posted: later }) => later ?? date).sort();
  const oldest = lines.reduce((day, { date }) => (date < day ? date : day), all[0]!);
  const top = found.top < 0 ? '' : found.rows[found.top]!.map(fold).join('|');
  const { taken, ...account } = known;
  return [
    {
      ...account,
      from: oldest,
      // Nothing happened between the last line and the day you took the file.
      to: maxDate(all.at(-1)!, taken && taken <= addDays(today, 1) ? minDate(taken, today) : all.at(-1)!),
      ...balances(lines, rows.map((row) => (columns.balance ? amountIn(at(row, 'balance')) : null))),
      lines,
      signed: !columns.amount || !!ways,
      layout: `csv ${top || `${rows[0]!.length} columns`}`,
    },
  ];
}
