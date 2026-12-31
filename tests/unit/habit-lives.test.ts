import { describe, expect, test } from 'vitest';
import type { Alert } from '../../src/core/alerts';
import { addDays, diffDays, type ISODate, monthOf, weekStartOf } from '../../src/core/dates';
import { sum } from '../../src/core/money';
import { noSpendOf, START_WITH } from '../../src/core/nospend';
import { nudges } from '../../src/core/nudges';
import { summarize } from '../../src/core/summary';
import { deleteTransaction, quickAdd } from '../../src/data/actions';
import { billChanged, bothMine, quietDay, saidAlert, saidBest } from '../../src/data/habits';
import type { VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedStatement } from '../../src/sources/types';
import { account, and, FRIDAY, repeat, settings, world } from '../fixtures/world';

/**
 * Someone who shops, eats out and pays a bill that goes up, next to a bank with its own books: files taken any day, monthly statements,
 * the odd double charge. Home may only say what really happened, once, and never call a day free of spending when the bank knows better.
 */

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

interface Line { date: ISODate; cents: number; text: string; type: string; at: number; shop?: string; double?: boolean }

const SHOPS = [
  { name: 'Resto Bidule', from: 1200, to: 4500, picked: true },
  { name: 'Resto Pouet', from: 900, to: 2600, picked: true },
  { name: 'Epicerie Zazou', from: 1500, to: 14000, picked: false },
  { name: 'Boutique Truc', from: 1000, to: 9000, picked: false },
  { name: 'Pharmacie Machin', from: 600, to: 5000, picked: false },
  { name: 'Station Vroum', from: 2500, to: 7500, picked: false },
];
/** The same fare every time, often twice a day. */
const FARE = 'Autobus Tutut';

function live(seed: number, days = 200): { wrong: string[]; told: Record<string, number> } {
  const next = random(seed * 6151);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const cents = (from: number, to: number) => from + Math.floor(next() * (to - from));
  const wrong: string[] = [];
  const told: Record<string, number> = {};
  let clock = new Date(2030, 10, 1, 9).getTime();
  const opening = cents(600000, 2500000);
  let data: VaultData = world(
    settings({ target: addDays(FRIDAY, 7 * cents(20, 40) - 1), noSpend: { categories: START_WITH } }),
    account({ balance: opening, last4: '1111' }),
    repeat({ id: 'gym', name: 'Gym', merchant: 'gym zed', cadence: 'monthly', anchor: addDays(FRIDAY, cents(1, 25)), cents: 4000, categoryId: 'fun', setOn: FRIDAY }),
  );
  const lines: Line[] = [];
  let [readTo, printedTo] = [FRIDAY, FRIDAY];
  let known: { from: ISODate; to: ISODate; at: number }[] = [];
  let bill = 4000;
  const said = new Set<string>();
  const quietSaid = new Set<ISODate>();
  const book = (date: ISODate, amount: number, text: string, more: Partial<Line> = {}) => lines.push({ date, cents: amount, text: `${text} Magog QC`, type: '', at: ++clock, ...more });
  const say = (what: string) => wrong.push(`life ${seed}: ${what}`);

  const statement = (from: ISODate, to: ISODate, download: boolean): ParsedStatement => {
    const at = (day: ISODate) => opening + sum(lines.filter(({ date }) => date <= day).map((line) => line.cents));
    const mine = lines.filter(({ date }) => date >= from && date <= to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.at - b.at));
    return {
      bank: 'scotia', type: 'chequing', last4: '1111', from, to, opening: at(addDays(from, -1)), closing: at(to), offBy: 0, ...(download && { download: true }),
      lines: mine.map(({ date, cents: amount, type, text }) => ({ date, cents: amount, type, text })),
    };
  };
  const add = (from: ISODate, to: ISODate, download: boolean) => {
    data = and(data, ...saveReview(reviewStatement(statement(from, to, download), data, { hash: `${seed}-${++clock}`, at: clock })));
    known.push({ from, to, at: clock });
  };

  /** What the bank really has behind a card. */
  const check = (alert: Alert, today: ISODate) => {
    told[alert.kind] = (told[alert.kind] ?? 0) + 1;
    const id = alert.kind === 'fee' ? `${alert.key} ${alert.tx.date}` : alert.key;
    if (said.has(id)) say(`${today} ${id} was said before`);
    said.add(id);
    if (alert.kind === 'fast') return;
    if (diffDays(alert.tx.date, today) > 45) say(`${today} ${id} is about a line of ${alert.tx.date}`);
    const same = lines.filter((line) => line.cents === alert.tx.cents && Math.abs(diffDays(line.date, alert.tx.date)) <= 1);
    if (alert.kind === 'twice') {
      if (same.length < 2) say(`${today} ${id}: the bank only has ${same.length}`);
      const back = lines.filter((line) => line.cents === -alert.tx.cents && line.at < known.at(-1)!.at && line.date <= known.at(-1)!.to).length;
      if (same.length - back < 2 && same.every(({ double }) => double)) say(`${today} ${id}: one was given back already`);
      if (alert.tx.name.includes('Tutut') && said.has('fare')) say(`${today}: the bus fare again`);
      if (alert.tx.name.includes('Tutut')) said.add('fare');
    }
    if (alert.kind === 'raised' && !lines.some((line) => line.text.startsWith('Gym') && -line.cents === alert.cents)) say(`${today} ${id}: the bank never took ${alert.cents}`);
    if (alert.kind === 'big' && diffDays(alert.tx.date, today) > 7) say(`${today} ${id} is a week old`);
  };

  for (let i = 1; i < days && !wrong.length; i++) {
    const today = addDays(FRIDAY, i);
    clock += 86_400_000;
    for (const due of summarize(data, today).billsBetween(today, today)) {
      if (next() < 0.25) bill += cents(20, 900);
      book(due.due, -bill, 'Gym Zed');
    }
    for (let n = Math.floor(next() * 3); n > 0; n--) {
      const shop = pick(SHOPS);
      const price = -cents(shop.from, shop.to) * (next() < 0.01 ? 5 : 1);
      book(today, price, shop.name, { shop: shop.name });
      if (next() < 0.02) {
        book(today, price, shop.name, { shop: shop.name, double: true });
        if (next() < 0.5) book(today, -price, shop.name, { type: 'Remboursement', shop: shop.name, double: true });
      }
      // Now and then you type it yourself.
      if (next() < 0.2) data = and(data, ...quickAdd(data, { cents: -price, accountId: 'chq', date: today, categoryId: shop.picked ? 'eating' : 'groceries' }, ++clock));
    }
    if (next() < 0.2) for (let n = cents(1, 3); n > 0; n--) book(today, -375, FARE);
    if (monthOf(today) !== monthOf(addDays(today, 1))) book(today, -cents(310, 1650), 'Frais mensuels', { type: 'Frais de service' });

    // A file from the website, in the middle of the day.
    if (next() < 0.15) {
      add(addDays(readTo, 1 - cents(0, 5)), today, true);
      readTo = today;
    }
    // The monthly statement.
    if (diffDays(printedTo, today) > 33) {
      const to = addDays(printedTo, 30);
      add(addDays(printedTo, 1), to, false);
      printedTo = to;
      if (to > readTo) readTo = to;
    }
    // You take the last one out again, and the bank tells everything once more later.
    if (known.length > 2 && next() < 0.02) {
      const last = [...data.import.values()].sort((a, b) => b.at - a.at)[0]!;
      data = and(data, ...undoImport(last, data));
      known = known.filter(({ at }) => at !== last.at);
      readTo = known.map(({ to }) => to).sort().at(-1)!;
      if (!last.download) printedTo = addDays(last.from, -1);
    }

    const moment = { today, now: ++clock };
    const summary = summarize(data, today);
    const cards = nudges(data, summary, moment.now).filter(({ id }) => id === 'alert' || id === 'wish' || id === 'best');
    if (cards.length > 1) say(`${today}: ${cards.length} cards at once`);
    const [card] = cards;
    if (card?.id === 'alert' && next() < 0.7) {
      const { alert } = card;
      check(alert, today);
      data = and(data, ...(alert.kind === 'twice' && next() < 0.5 ? bothMine(data, alert.tx.merchant, today) : alert.kind === 'raised' ? billChanged(data, alert, next() < 0.5, moment) : saidAlert(data, alert, today)));
      const again = nudges(data, summarize(data, today), moment.now).find((one) => one.id === 'alert');
      if (again?.id === 'alert' && again.alert.key === alert.key && alert.kind !== 'fee') say(`${today} ${alert.key} stays after the answer`);
    }
    if (card?.id === 'best') {
      told.best = (told.best ?? 0) + 1;
      if (said.has(`best ${card.since}`)) say(`${today} the best since ${card.since} was said before`);
      said.add(`best ${card.since}`);
      data = and(data, ...saidBest(data, card.since, today));
    }

    const free = noSpendOf(data, summary)!;
    // Only what the bank had told by then. Days you answered for are yours.
    const heard = (line: Line) => known.some(({ from, to, at }) => from <= line.date && line.date <= to && line.at < at);
    const inOrder = free.week.filter(({ date }) => !quietSaid.has(date));
    for (const { date, state } of inOrder) {
      const bought = lines.filter((line) => line.date === date && line.shop && SHOPS.find(({ name }) => name === line.shop)!.picked && heard(line));
      const typed = [...data.transaction.values()].some((tx) => tx.date === date && tx.source === 'quick');
      if (state === 'quiet' && sum(bought.map((line) => line.cents)) < 0) say(`${today}: ${date} counts as free, but the bank has ${bought.length}`);
      if (state === 'spent' && !bought.length && !typed) say(`${today}: ${date} counts as spent, but nothing was bought`);
      if (state === 'quiet' && !known.some(({ from, to }) => from <= date && date <= to)) say(`${today}: nobody knows ${date} yet`);
    }
    if (free.run > free.best) say(`${today}: ${free.run} in a row, but the best is ${free.best}`);
    const open = free.week.find(({ state, date }) => state === 'open' && date < today);
    if (open && next() < 0.1) {
      quietSaid.add(open.date);
      data = and(data, ...quietDay(data, open.date, today));
    }
    // One you typed by mistake.
    const typed = [...data.transaction.values()].filter(({ source }) => source === 'quick').at(-1);
    if (typed && next() < 0.03) data = and(data, ...deleteTransaction(data, typed.id));
    if (weekStartOf(today, 5) === today && free.week[0]!.date !== today) say(`${today}: the week should start today`);
  }
  return { wrong, told };
}

const [FIRST, LAST] = (process.env.HABIT_LIVES ?? '1-6').split('-').map(Number) as [number, number];
describe('what Home says about your habits, next to a bank with its own books', () => {
  test('only what really happened, once', { timeout: 200_000 }, () => {
    const wrong: string[] = [];
    const told: Record<string, number> = {};
    for (let seed = FIRST; seed <= LAST; seed++) {
      const life = live(seed);
      wrong.push(...life.wrong);
      for (const [kind, n] of Object.entries(life.told)) told[kind] = (told[kind] ?? 0) + n;
    }
    if (process.env.SHOW) console.log(told, 'in', LAST - FIRST + 1, 'lives of 200 days');
    expect(wrong.slice(0, Number(process.env.SHOW ?? 6)), `${wrong.length} wrong`).toEqual([]);
    // Every kind came up, and "much bigger than usual" stays rare: less than once in two months.
    expect(Object.keys(told).sort()).toEqual(['best', 'big', 'fast', 'fee', 'raised', 'twice']);
    expect(told.big! / (LAST - FIRST + 1)).toBeLessThan(3.4);
  });
});
