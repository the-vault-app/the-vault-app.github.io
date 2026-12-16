import { addDays, addMonths, type ISODate } from '../../core/dates';
import { type Cents, sum } from '../../core/money';
import { fold } from '../../core/text';
import type { ParsedLine, ParsedStatement } from '../types';
import { type Line, type Page, phrases, type Piece, textOf, toLines } from './extract';
import { amountAfter, amountIn, dateOf, dateRange, type DayMonth, fullDates, leadingDates } from './words';

/** A row as found on the page, before its year is known. */
interface RawRow {
  date: DayMonth;
  posted?: DayMonth | undefined;
  words: string[];
  cents: Cents;
}

const NEAR = 12;
/** A wrapped description sits at most this far under its row. */
const WRAP = 14;

const find = (pieces: readonly Piece[], pattern: RegExp) => pieces.find((piece) => pattern.test(fold(piece.text)));
const last4Of = (digits: string) => digits.replace(/\D/g, '').slice(-4);
const joined = (...texts: string[]) => texts.filter(Boolean).join(' ');

/** Cuts a row where a column starts. "28 mars" ends so close to the next column that the space between them says nothing. */
const cut = ({ y, pieces }: Line, x: number): [left: Piece[], right: Piece[]] => [
  pieces.filter((piece) => piece.x < x),
  phrases({ y, pieces: pieces.filter((piece) => piece.x >= x) }),
];

// ---------------------------------------------------------------------------
// Bank accounts: date, description, money out, money in, balance.

interface LedgerTable {
  top: number;
  description: Piece;
  out: Piece;
  in: Piece;
  balance: Piece;
  bmo: boolean;
}

const OUT = /retraits|withdrawn|from your account|de votre compte/;
const IN = /depots|deposited|to your account|a votre compte/;

function ledgerTable(page: Page): LedgerTable | null {
  for (const line of toLines(page)) {
    const parts = phrases(line);
    const description = find(parts, /^(operations|transactions|description)/);
    const out = find(parts, OUT);
    const into = find(parts, IN);
    const balance = find(parts, /^(solde|balance)/);
    if (description && out && into && balance) {
      return { top: line.y, description, out, in: into, balance, bmo: /votre compte|your account/.test(fold(out.text)) };
    }
  }
  return null;
}

const OPENING = /^(solde d'ouverture|opening balance|solde reporte|balance forward)/;
const CLOSING = /^(solde de cloture|closing balance|closing totals|totaux de cloture|solde final)/;

interface Section {
  bmo: boolean;
  account: string;
  savings: boolean;
  opening: Cents | null;
  closing: Cents | null;
  start?: DayMonth | undefined;
  last: Cents | null;
  rows: RawRow[];
}

const ACCOUNT_NUMBER = /(?<!\d)(\d{5} \d{5} \d{2}|\d{5} \d{7}|\d{4} \d{4}-\d{3})(?!\d)/;
const SAVINGS = /epargne|saving|saver/;
/** Scotia puts the account's name in this heading, BMO next to its number. Anywhere else, the word can be an ad. */
const NAMED = /^sommaire de votre /;

export function readLedger(pages: readonly Page[]): ParsedStatement[] {
  const sections: Section[] = [];
  let section: Section | null = null;
  let account = '';
  let savings = false;
  for (const page of pages) {
    const table = ledgerTable(page);
    for (const line of toLines(page)) {
      if (table && line.y <= table.top) break;
      const title = fold(textOf(line.pieces));
      const number = ACCOUNT_NUMBER.exec(title)?.[1];
      if (number && number !== account) [account, savings] = [number, false];
      if ((number || NAMED.test(title)) && SAVINGS.test(title)) savings = true;
    }
    if (!table) continue;
    let row: RawRow | null = null;
    let lastY = 0;
    const inside = page.filter((piece) => piece.y < table.top - 2 && piece.x < table.balance.end + 4);
    for (const line of toLines(inside)) {
      const [left, parts] = cut(line, table.description.x - 3);
      const { dates: [date], rest } = leadingDates(textOf(left), 1);
      const at = (column: Piece) => parts.find((part) => part.x > table.description.x + 3 && Math.abs(part.end - column.end) <= NEAR && amountIn(part.text) !== null);
      const cells = { out: at(table.out), in: at(table.in), balance: at(table.balance) };
      const used = new Set(Object.values(cells));
      const words = parts.filter((part) => !used.has(part));
      const text = joined(rest, textOf(words));
      const label = fold(text);
      const balance = cells.balance ? amountIn(cells.balance.text) : null;

      if (OPENING.test(label)) {
        section = { bmo: table.bmo, account, savings, opening: balance, closing: null, start: date, last: balance, rows: [] };
        sections.push(section);
        row = null;
        continue;
      }
      if (CLOSING.test(label)) {
        if (section) section.closing = balance;
        section = null;
        row = null;
        continue;
      }
      const cell = cells.out ?? cells.in;
      if (cell) {
        section ??= sections[sections.push({ bmo: table.bmo, account, savings, opening: null, closing: null, last: null, rows: [] }) - 1]!;
        const size = Math.abs(amountIn(cell.text)!);
        const cents = cells.out ? -size : size;
        section.last = balance ?? (section.last === null ? null : section.last + cents);
        const when: DayMonth | undefined = date ?? section.rows.at(-1)?.date;
        if (!when) continue;
        row = { date: when, words: text ? [text] : [], cents };
        section.rows.push(row);
        lastY = line.y;
      } else if (row && words[0] && lastY - line.y <= WRAP && Math.abs(words[0].x - table.description.x) <= 4) {
        row.words.push(text);
        lastY = line.y;
      }
    }
  }
  if (!sections.length) return [];

  const all = pages.flatMap((page) => toLines(page, 2.2)).map((line) => fold(textOf(line.pieces)));
  const period = ledgerPeriod(all, sections[0]!);
  return sections.map(({ bmo, account: number, savings: saved, rows, ...printed }) => {
    const lines = rows.map((row): ParsedLine => {
      const [first = '', ...rest] = row.words;
      // Scotia prints the operation above the merchant, BMO before a comma.
      const [type, text] = bmo ? splitOnce([first, ...rest].join(' ')) : [first, rest.join(' ')];
      return { date: dateOf(row.date, period.to), type, text, cents: row.cents };
    });
    const moved = sum(lines.map((line) => line.cents));
    const [opening, closing] = signed(printed.opening, moved, printed.closing ?? printed.last);
    return {
      // The layout alone decides: the bank's name may only be in its logo, or in someone's purchase.
      bank: bmo ? 'bmo' : 'scotia',
      type: saved ? 'savings' : 'chequing',
      ...(number && { last4: last4Of(number) }),
      ...period,
      opening: opening ?? (closing ?? 0) - moved,
      closing: closing ?? (opening ?? 0) + moved,
      lines,
      offBy: opening === null || closing === null ? null : closing - (opening + moved),
    };
  });
}

/** An overdrawn balance may be printed without its minus. What went in and out then says which sign it has. */
function signed(opening: Cents | null, moved: Cents, closing: Cents | null): readonly [Cents | null, Cents | null] {
  if (opening === null || closing === null) return [opening, closing];
  const signs = [[opening, closing], [opening, -closing], [-opening, closing], [-opening, -closing]] as const;
  return signs.find(([from, to]) => from + moved === to) ?? signs[0];
}

const splitOnce = (text: string): [string, string] => {
  const comma = text.indexOf(', ');
  return comma < 0 ? [text, ''] : [text.slice(0, comma), text.slice(comma + 2)];
};

function ledgerPeriod(lines: readonly string[], section: Section): { from: ISODate; to: ISODate } {
  for (const line of lines) {
    const range = dateRange(line);
    if (range) return range;
  }
  const dated = (label: RegExp) => lines.filter((line) => label.test(line)).flatMap(fullDates)[0];
  const to = dated(/solde de cloture|closing balance/) ?? dated(/periode terminee|period ending/) ?? lines.flatMap(fullDates)[0];
  if (!to) throw new Error('No statement date');
  const opened = dated(/solde d'ouverture|opening balance/) ?? (section.start && dateOf(section.start, to));
  return { from: opened ?? addDays(addMonths(to, -1), 1), to };
}

// ---------------------------------------------------------------------------
// Credit cards: dates, description, amount. Purchases are printed above zero.

interface CardTable {
  top: number;
  description: Piece;
  amount: Piece;
  scotia: boolean;
}

function cardTable(page: Page): CardTable | null {
  const lines = toLines(page);
  for (const line of lines) {
    const parts = phrases(line);
    const description = find(parts, /^(donnees|details|description)/);
    const amount = find(parts, /^(montant|amount)/);
    if (!description || !amount || amount.x < description.x) continue;
    const heading = lines.filter((other) => Math.abs(other.y - line.y) < 12).map((other) => fold(textOf(other.pieces)));
    if (!heading.some((text) => /\bdate\b/.test(text))) continue;
    return { top: line.y, description, amount, scotia: heading.some((text) => /\bref\b/.test(text)) };
  }
  return null;
}

export function readCard(pages: readonly Page[]): ParsedStatement[] {
  const rows: RawRow[] = [];
  let scotia: boolean | null = null;
  for (const page of pages) {
    const table = cardTable(page);
    if (!table) continue;
    scotia ??= table.scotia;
    let row: RawRow | null = null;
    let lastY = 0;
    const inside = page.filter((piece) => piece.y < table.top - 2 && piece.end < table.amount.end + 8);
    for (const line of toLines(inside)) {
      const [left, parts] = cut(line, table.description.x - 3);
      const { dates: [date, posted], rest } = leadingDates(textOf(left), 2);
      const amount = parts.find((part) => part.x > table.description.x + 3 && Math.abs(part.end - table.amount.end) <= NEAR && amountIn(part.text) !== null);
      const words = parts.filter((part) => part !== amount);
      const text = joined(rest, textOf(words));
      if (date && amount) {
        row = { date, posted, words: [text], cents: 0 - amountIn(amount.text)! };
        rows.push(row);
        lastY = line.y;
      } else if (row && words[0] && !amount && !left.length && lastY - line.y <= WRAP && Math.abs(words[0].x - table.description.x) <= 4) {
        row.words.push(text);
        lastY = line.y;
      } else row = null;
    }
  }
  if (scotia === null) return [];

  const all = pages.flatMap((page) => toLines(page, 2.2));
  const text = all.map((line) => fold(textOf(line.pieces)));
  const amount = (label: RegExp) => firstOf(text, (line) => amountAfter(line, label)) ?? amountBelow(all, label);
  const dateAfter = (label: RegExp) => firstOf(text, (line) => (label.test(line) ? (fullDates(line.slice(label.exec(line)!.index))[0] ?? null) : null));

  const period = firstOf(text, (line) => (/periode|period/.test(line) ? dateRange(line) : null)) ?? firstOf(text, dateRange);
  const to = period?.to ?? dateAfter(/date du releve|statement date/);
  const owed = amount(/(?<!previous )total balance|new balance|nouveau solde|nouveau total/);
  const before = amount(/solde (total )?precedent|previous (total )?balance/);
  if (!to || (owed === null && before === null)) return [];

  const lines = rows.map(
    (row): ParsedLine => ({
      date: dateOf(row.date, to),
      ...(row.posted && { posted: dateOf(row.posted, to) }),
      type: '',
      text: row.words.join(' '),
      cents: row.cents,
    }),
  );
  const moved = sum(lines.map((line) => line.cents));
  const opening = before === null ? 0 - owed! - moved : 0 - before;
  const closing = owed === null ? opening + moved : 0 - owed;
  const minPayment = amount(/paiement minimum|minimum payment/);
  const dueDate = dateAfter(/echeance du paiement|date d'echeance|payment due date/);
  const limit = amount(/limite de credit|credit limit/);
  const rate = firstOf(text, (line) => /(?:achats|purchases)\D{0,24}(\d{1,2}[.,]\d{2}) ?%/.exec(line)?.[1] ?? null);
  const digits = firstOf(text, (line) => /(?:x{4}|\*{4}) ?(\d{4})(?!\d)/.exec(line)?.[1] ?? null);
  return [
    {
      bank: scotia ? 'scotia' : 'bmo',
      type: 'card',
      ...(digits && { last4: digits }),
      from: period?.from ?? addDays(addMonths(to, -1), 1),
      to,
      opening,
      closing,
      lines,
      offBy: owed === null || before === null ? null : closing - (opening + moved),
      ...(minPayment !== null && { minPayment }),
      ...(dueDate && { dueDate }),
      ...(rate && { apr: Number(rate.replace(',', '.')) }),
      ...(limit !== null && { creditLimit: limit }),
    },
  ];
}

function firstOf<T>(lines: readonly string[], read: (line: string) => T | null): T | null {
  for (const line of lines) {
    const found = read(line);
    if (found !== null) return found;
  }
  return null;
}

/** Some labels wrap: the amount is then on one of the next two lines, to the right. */
function amountBelow(lines: readonly Line[], label: RegExp): Cents | null {
  for (const [i, line] of lines.entries()) {
    const start = phrases(line).find((part) => label.test(fold(part.text)));
    if (!start) continue;
    for (const next of lines.slice(i + 1, i + 3)) {
      if (line.y - next.y > 30 || next.y > line.y) break;
      const found = phrases(next).find((part) => part.x >= start.x && amountIn(part.text) !== null);
      if (found) return amountIn(found.text);
    }
  }
  return null;
}
