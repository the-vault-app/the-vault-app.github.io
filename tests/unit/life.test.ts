import { describe, expect, test } from 'vitest';
import { addDays, type ISODate, weekday, weekStartOf } from '../../src/core/dates';
import { nextOccurrence, type Schedule } from '../../src/core/schedule';
import { summarize } from '../../src/core/summary';
import { quickAdd, setBalances } from '../../src/data/actions';
import { applyChanges, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { account, FRIDAY, makeRepeat, repeat, settings, world } from '../fixtures/world';

/** A pretend bank that knows the truth, and a person who uses the app next to it. */

const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

type Place = 'chq' | 'card' | 'cash';
interface Line extends ParsedLine {
  place: Place;
  posted: ISODate;
}

/** A bank account posts on working days: what you buy on Saturday shows on Monday. */
const workday = (date: ISODate): ISODate => addDays(date, weekday(date) === 6 ? 2 : weekday(date) === 0 ? 1 : 0);

const PIANO = makeRepeat({ anchor: '2030-11-08' });
const MUSIC = makeRepeat({ id: 'music', name: 'Music', merchant: 'spotify', accountId: 'card', categoryId: 'subs', cadence: 'monthly', anchor: '2030-11-12', cents: 1264 });
const CARD = makeRepeat({ id: 'pay-card', name: '', merchant: 'card-payment', accountId: 'chq', debtId: 'card', cadence: 'monthly', anchor: '2030-11-27', cents: 5000, from: 'statement' });
const START = { chq: 420000, card: -75000, cash: 6000 };

const begin = (): VaultData =>
  world(
    settings({ target: addDays(FRIDAY, 20 * 7 - 1) }),
    account({ balance: START.chq }),
    account({ id: 'card', type: 'card', balance: START.card, carried: -START.card, spendable: false, order: 1 }),
    account({ id: 'cash', type: 'cash', bank: 'other', balance: START.cash, order: 2 }),
    repeat(PIANO), repeat(MUSIC), repeat(CARD),
  );

/** Everything the bank will show, day by day. With delays, the bank posts a few days late, and you sometimes type a day late or round the price. */
function live(seed: number, days: number, { delays = false } = {}) {
  const next = random(seed);
  const lines: Line[] = [];
  const bought: { date: ISODate; typed: ISODate; posted: ISODate; place: Place; cents: number; guess: number }[] = [];
  const due = (schedule: Schedule & { anchor: ISODate }, date: ISODate) => date >= schedule.anchor && nextOccurrence(schedule, date) === date;
  let wallet = START.cash;
  for (let i = 1; i < days; i++) {
    const date = addDays(FRIDAY, i);
    if (due(PIANO, date)) lines.push({ place: 'chq', date, posted: date, type: 'Paiement div.', text: 'Pret Zed', cents: -PIANO.cents });
    if (due(MUSIC, date)) lines.push({ place: 'card', date, posted: date, type: '', text: 'SPOTIFY STOCKHOLM SE', cents: -MUSIC.cents });
    if (due(CARD, date)) {
      lines.push({ place: 'chq', date, posted: date, type: 'Pment Crt Cr./LDC', text: '', cents: -CARD.cents });
      lines.push({ place: 'card', date, posted: date, type: '', text: 'SCOTIABANK TRANSIT 10001 MAGOG PQ', cents: CARD.cents });
    }
    for (let k = Math.floor(next() * 3); k > 0; k--) {
      // Often the same coffee at the same price: only the day tells two of them apart.
      const coffee = next() < 0.4;
      const cents = coffee ? 275 : 300 + Math.floor(next() * 4000);
      const roll = next();
      const place: Place = roll < 0.45 ? 'chq' : roll < 0.85 || wallet < cents ? 'card' : 'cash';
      if (place === 'cash') wallet -= cents;
      const slow = delays && place !== 'cash';
      const posted = !slow ? date : place === 'card' ? addDays(date, Math.floor(next() * 4)) : workday(addDays(date, Math.floor(next() * 2)));
      const typed = addDays(date, slow && next() < 0.2 ? 1 : 0);
      const guess = slow && next() < 0.2 ? Math.round(cents / 100) * 100 : cents;
      const text = coffee ? 'Xpos Cafe Truc Magog QCCA' : `Xpos Boutique ${'ABCDEFG'[Math.floor(next() * 7)]} Magog QCCA`;
      bought.push({ date, typed, posted, place, cents, guess });
      // A card statement prints the day you bought it, but holds what was posted by its last day.
      lines.push({ place, date: place === 'card' ? date : posted, posted, type: place === 'chq' ? 'Achat point de vente' : '', text, cents: -cents });
    }
  }
  const truth = (place: Place, date: ISODate) => START[place] + lines.filter((l) => l.place === place && l.posted <= date).reduce((a, l) => a + l.cents, 0);
  const statement = (place: 'chq' | 'card', from: ISODate, to: ISODate): ParsedStatement => ({
    bank: 'scotia', type: place === 'chq' ? 'chequing' : 'card', last4: place === 'chq' ? '1111' : '2222', from, to,
    opening: truth(place, addDays(from, -1)), closing: truth(place, to), offBy: 0,
    lines: lines.filter((l) => l.place === place && l.posted >= from && l.posted <= to).sort((a, b) => (a.date < b.date ? -1 : 1)).map(({ place: _, posted, ...line }) => (place === 'card' ? { ...line, posted } : line)),
  });
  return { lines, bought, truth, statement };
}

const seen = (data: VaultData, today: ISODate) => {
  const { accounts } = summarize(data, today);
  return Object.fromEntries(accounts.map(({ account: { id }, balance }) => [id, balance]));
};
const load = (data: VaultData, statement: ParsedStatement, hash: string, at: number) => {
  const review = reviewStatement(statement, data, { hash, at });
  return { review, data: applyChanges(data, saveReview(review)) };
};

// The last six once had a purchase counted twice.
describe.each([1, 2, 3, 4, 5, 6, 7, 8, 28, 54, 87, 94, 135, 151])('life number %i', (seed) => {
  test('adding every purchase keeps every balance exact, and the weekly amount never moves mid-week', () => {
    const { bought, truth } = live(seed, 90);
    let data = begin();
    let amount = { week: '', allowance: 0 };
    for (let i = 0; i < 90; i++) {
      const today = addDays(FRIDAY, i);
      for (const [k, b] of bought.filter((x) => x.date === today).entries()) data = applyChanges(data, quickAdd(data, { cents: b.cents, accountId: b.place, date: today, categoryId: 'fun' }, 1e6 + i * 100 + k));
      expect(seen(data, today)).toEqual({ chq: truth('chq', today), card: truth('card', today), cash: truth('cash', today) });
      const { week } = summarize(data, today);
      const start = weekStartOf(today);
      if (amount.week === start) expect(week.allowance).toBe(amount.allowance);
      amount = { week: start, allowance: week.allowance };
    }
  });

  test('forgetting purchases is put right by the Friday check', () => {
    const { bought, truth } = live(seed, 90);
    const forget = random(seed + 100);
    let data = begin();
    for (let i = 1; i < 90; i++) {
      const today = addDays(FRIDAY, i);
      for (const [k, b] of bought.filter((x) => x.date === today).entries()) {
        if (forget() < 0.6) data = applyChanges(data, quickAdd(data, { cents: b.cents, accountId: b.place, date: today, categoryId: 'fun' }, 1e6 + i * 100 + k));
      }
      if (weekday(today) !== 5) continue;
      const places: Place[] = ['chq', 'card', 'cash'];
      data = applyChanges(data, setBalances(data, places.map((id) => ({ accountId: id, cents: truth(id, today) })), { today, now: 1e6 + i * 100 + 50 }));
      expect(seen(data, today)).toEqual({ chq: truth('chq', today), card: truth('card', today), cash: truth('cash', today) });
    }
    // All the spending is in your history, tracked or not.
    const last = addDays(FRIDAY, 84);
    const spent = bought.filter((b) => b.date <= last).reduce((a, b) => a + b.cents, 0);
    const noted = summarize(data, last).txs.filter((tx) => tx.kind === 'expense' && tx.date <= last).reduce((a, tx) => a - tx.cents, 0);
    const bills = MUSIC.cents * 3; // hidden in the typed card balance, so counted as paid bills, not as spending
    expect(Math.abs(noted - spent)).toBeLessThan(bills + 100 * 12);
  });

  test('statements agree with quick adds, nothing is counted twice', () => {
    const { bought, lines, truth, statement } = live(seed, 100, { delays: true });
    const to = '2031-01-31';
    let data = begin();
    for (const [k, b] of bought.filter((x) => x.date <= to).entries()) data = applyChanges(data, quickAdd(data, { cents: b.guess, accountId: b.place, date: b.typed < to ? b.typed : to, categoryId: 'fun' }, 1e6 + k));
    data = load(data, statement('chq', '2030-11-02', '2030-11-30'), 'a', 2e6).data;
    data = load(data, statement('card', '2030-11-02', '2030-12-12'), 'b', 2e6).data;
    data = load(data, statement('chq', '2030-12-01', '2030-12-31'), 'c', 2e6).data;
    data = load(data, statement('card', '2030-12-13', '2031-01-12'), 'd', 2e6).data;
    data = load(data, statement('chq', '2031-01-01', to), 'e', 2e6).data;
    const end = load(data, statement('card', '2031-01-13', to), 'f', 2e6);
    data = end.data;
    // Purchases posted after the last statement are still waiting as quick adds. Everything else is the bank's.
    const bank = lines.filter((l) => l.place !== 'cash' && l.posted <= to);
    const mine = [...data.transaction.values()].filter((tx) => tx.accountId !== 'cash' && tx.date <= to);
    const waiting = mine.filter((tx) => tx.source === 'quick');
    expect(mine.length - waiting.length).toBe(bank.length);
    expect(waiting.length).toBe(bought.filter((b) => b.place !== 'cash' && b.date <= to && b.posted > to).length);
    const late = (place: Place) => waiting.filter((tx) => tx.accountId === place).reduce((a, tx) => a + tx.cents, 0);
    expect(seen(data, to)).toMatchObject({ chq: truth('chq', to) + late('chq'), card: truth('card', to) + late('card') });
    // Importing the same days again adds nothing.
    expect(load(data, statement('chq', '2030-11-02', '2030-12-31'), 'again', 3e6).review).toMatchObject({ added: 0, matched: 0 });
  });
});
