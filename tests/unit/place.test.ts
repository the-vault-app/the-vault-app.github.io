import { describe, expect, test } from 'vitest';
import { type Account, applyChanges, type Change, emptyData, put, type VaultData } from '../../src/data/model';
import { type BankFile, reviewFiles, type Said, saveReview } from '../../src/sources/ingest';
import type { Download, ParsedLine, ParsedStatement } from '../../src/sources/types';

/** Whose account a download is, and which way its money went. Every name, number and amount is made up. */

const account = (more: Partial<Account>): Change =>
  put('account', {
    id: 'chq', name: 'Scotia', bank: 'scotia', type: 'chequing', spendable: true, last4: '2233',
    balance: 100000, balanceDate: '2030-10-31', balanceAt: 1, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
  });
const CHQ = account({});
const CARD = account({ id: 'card', type: 'card', spendable: false, last4: '1234', balance: -30000, order: 1 });
const BMO = account({ id: 'bmo', bank: 'bmo', last4: '7788', order: 2 });
const world = (...changes: Change[]): VaultData => applyChanges(emptyData(), changes);

const got = (date: string, cents: number, text = 'RESTO BIDULE'): ParsedLine => ({ date, type: '', text, cents });
const WEEK = [got('2030-11-10', -2410), got('2030-11-11', -8140, 'EPICERIE ZED'), got('2030-11-13', -1720, 'JEUX ZED')];
const turned = (lines: ParsedLine[]) => lines.map((line) => ({ ...line, cents: -line.cents }));
const table = (lines: ParsedLine[], more: Partial<Download> = {}): Download => ({ from: '2030-11-08', to: '2030-11-15', opening: null, closing: null, lines, signed: true, layout: 'csv date|description|amount', ...more });
const paper = (type: 'chequing' | 'card', last4: string, lines: ParsedLine[]): ParsedStatement => ({
  bank: 'scotia', type, last4, from: '2030-11-01', to: '2030-11-15', opening: 0, closing: lines.reduce((sum, { cents }) => sum + cents, 0), offBy: 0, lines,
});

let at = 1_930_000_000_000;
const look = (data: VaultData, files: (Download | ParsedStatement)[], said: Said = new Map()) => {
  const all: BankFile[] = files.map((file, i) => ('signed' in file ? { key: `f${i}`, hash: `h${at}${i}`, newAccount: `n${at}${i}`, download: file } : { key: `f${i}`, hash: `h${at}${i}`, newAccount: `n${at}${i}`, statement: file }));
  return reviewFiles(all, data, { at: ++at, said });
};
const add = (data: VaultData, file: Download | ParsedStatement, choice?: { accountId?: string; flip?: boolean }): VaultData => {
  const [found] = look(data, [file], new Map(choice ? [['f0', choice]] : []));
  if (!found!.review) throw new Error(`asks for ${found!.ask}`);
  return applyChanges(data, saveReview(found!.review));
};
const where = (data: VaultData, file: Download, said?: Said) => {
  const [found] = look(data, [file], said);
  return found!.review ? found!.review.account.id : found!.ask;
};

describe('which account', () => {
  test('its number says it', () => {
    expect(where(world(CHQ, CARD, BMO), table(WEEK, { bank: 'scotia', type: 'card', last4: '1234' }))).toBe('card');
    expect(where(world(CHQ, CARD, BMO), table(WEEK, { last4: '7788' }))).toBe('bmo');
  });

  test('without a number, the app asks, and offers the ones it can be', () => {
    const [found] = look(world(CHQ, CARD, BMO, account({ id: 'cash', type: 'cash' }), account({ id: 'tfsa', type: 'tfsa' }), account({ id: 'old', closed: true })), [table(WEEK)]);
    expect(found).toMatchObject({ ask: 'account', review: null, canBeNew: false });
    expect(found!.choices.map(({ id }) => id)).toEqual(['chq', 'card', 'bmo']);
    const [scotia] = look(world(CHQ, CARD, BMO), [table(WEEK, { bank: 'scotia' })]);
    expect(scotia!.choices.map(({ id }) => id)).toEqual(['chq', 'card']);
  });

  test('with only one it can be, there is nothing to ask', () => {
    expect(where(world(CHQ), table(WEEK))).toBe('chq');
    expect(where(world(CHQ, CARD), table(WEEK, { type: 'card' }))).toBe('card');
  });

  test('what you say goes, and is remembered for the next one like it', () => {
    const data = add(world(CHQ, CARD), table(WEEK), { accountId: 'card' });
    expect([...data.transaction.values()].map(({ accountId }) => accountId)).toEqual(['card', 'card', 'card']);
    expect(data.account.get('card')!.last4).toBe('1234');
    const next = table([WEEK[2]!, got('2030-11-20', -900)], { from: '2030-11-13', to: '2030-11-22' });
    expect(where(data, next)).toBe('card');
    expect(where(data, next, new Map([['f0', { accountId: 'chq' }]]))).toBe('chq');
    // Another kind of file says nothing about this one.
    expect(where(data, { ...next, layout: 'csv date|debit|credit' })).toBe('account');
  });

  test('lines that are already here say it, also from a statement', () => {
    const data = add(world(CHQ, CARD), paper('card', '1234', WEEK));
    expect(where(data, table(WEEK))).toBe('card');
    // One line can be a coincidence: a card payment is in both accounts.
    expect(where(data, table([WEEK[0]!, got('2030-11-12', -555)]))).toBe('account');
  });

  test('two files that look the same but share nothing are not the same account', () => {
    const data = add(world(CHQ, CARD), table(WEEK), { accountId: 'chq' });
    expect(where(data, table([got('2030-11-09', -500), got('2030-11-12', -600), got('2030-11-14', -700)]))).toBe('account');
    // The same, picked together.
    const files = [table(WEEK), table([got('2030-11-09', -500), got('2030-11-12', -600)])];
    expect(look(world(CHQ, CARD), files, new Map([['f0', { accountId: 'chq' }]])).map(({ ask }) => ask)).toEqual([null, 'account']);
  });

  test('when two of your accounts give files that look the same, it asks each time nothing else says it', () => {
    const data = add(add(world(CHQ, CARD), table(WEEK), { accountId: 'chq' }), table([got('2030-11-09', -500), got('2030-11-12', -600)]), { accountId: 'card' });
    expect(where(data, table([got('2030-11-20', -900)], { from: '2030-11-16', to: '2030-11-22' }))).toBe('account');
    expect(where(data, table([...WEEK, got('2030-11-20', -900)], { to: '2030-11-22' }))).toBe('chq');
  });

  test('a number it doesn\'t know is only remembered for that number', () => {
    const file = (last4: string, day: string) => table([got(day, -900)], { type: 'chequing', last4, from: day, to: day });
    const data = add(world(CHQ, CARD), file('9988', '2030-11-10'), { accountId: 'chq' });
    expect([where(data, file('9988', '2030-11-20')), where(data, file('5566', '2030-11-20'))]).toEqual(['chq', 'account']);
  });

  test('without a day in common there is no telling: it could be your other account', () => {
    const apart = table([got('2030-11-20', -900)], { from: '2030-11-20', to: '2030-11-20' });
    expect(where(add(world(CHQ, CARD), table(WEEK), { accountId: 'chq' }), apart)).toBe('account');
    expect(where(add(world(CHQ), table(WEEK)), apart)).toBe('chq');
  });

  test('the same prices just outside the days they share prove nothing', () => {
    const before = add(world(CHQ, CARD), paper('chequing', '2233', [got('2030-11-14', -2000), got('2030-11-15', -5000)]));
    const after = [got('2030-11-16', -2000), got('2030-11-17', -5000)];
    expect(where(before, table(after, { from: '2030-11-16', to: '2030-11-22' }))).toBe('account');
  });

  test('a file with another number is never put with yours without asking', () => {
    const other = { bank: 'scotia', type: 'chequing', last4: '9988', closing: 300000, asOf: '2030-11-15' } as const;
    const data = add(world(CHQ, CARD), paper('chequing', '2233', WEEK));
    const [found] = look(data, [table(WEEK, other)]);
    expect(found).toMatchObject({ ask: 'account', review: null, canBeNew: true });
  });

  test('the same coffee in two accounts proves nothing', () => {
    const coffee = [got('2030-11-10', -275), got('2030-11-12', -275), got('2030-11-14', -275)];
    const data = add(world(CHQ, CARD), paper('chequing', '2233', coffee));
    expect(where(data, table([...coffee, got('2030-11-13', -900), got('2030-11-14', -800)]))).toBe('account');
  });

  test('a few lines you know among many you don\'t prove nothing', () => {
    const data = add(world(CHQ, CARD), paper('chequing', '2233', WEEK));
    const others = [got('2030-11-09', -500), got('2030-11-12', -600), got('2030-11-14', -700)];
    expect(where(data, table([WEEK[0]!, WEEK[1]!, WEEK[2]!, others[0]!]))).toBe('chq');
    expect(where(data, table([WEEK[0]!, WEEK[1]!, ...others]))).toBe('account');
    // Also next to a file that looks the same: that one would have had the others too.
    const before = add(world(CHQ, CARD), table(WEEK), { accountId: 'chq' });
    expect(where(before, table([WEEK[0]!, ...others]))).toBe('account');
  });

  test('when two accounts have the same lines, it asks', () => {
    const coffee = table([got('2030-11-10', -275), got('2030-11-12', -275)]);
    const files = add(add(world(CHQ, CARD), coffee, { accountId: 'chq' }), coffee, { accountId: 'card' });
    expect(where(files, coffee)).toBe('account');
    const statements = add(add(world(CHQ, CARD), paper('chequing', '2233', WEEK)), paper('card', '1234', WEEK));
    expect(where(statements, table(WEEK))).toBe('account');
  });

  test('next to an earlier file that looks the same, a statement from another account isn\'t enough', () => {
    const others = table([got('2030-11-09', -500), got('2030-11-12', -600)]);
    const data = add(add(world(CHQ, CARD), others, { accountId: 'chq' }), paper('card', '1234', WEEK));
    expect(where(data, table(WEEK))).toBe('account');
    expect(where(data, table(WEEK, { layout: 'csv date|debit|credit' }))).toBe('card');
  });

  test('a file it had to turn around is recognized by the next one', () => {
    const upside = table(turned(WEEK), { signed: false });
    const data = add(world(CHQ, CARD), upside, { accountId: 'card', flip: true });
    expect(where(data, { ...upside, lines: [...upside.lines, got('2030-11-20', 900)], to: '2030-11-22' })).toBe('card');
  });

  test('one line on the edge of two files is no reason to warn', () => {
    const data = add(world(CHQ, CARD), table(WEEK), { accountId: 'chq' });
    const [found] = look(data, [table([got('2030-11-15', -900), got('2030-11-20', -100)], { from: '2030-11-15', to: '2030-11-22' })], new Map([['f0', { accountId: 'chq' }]]));
    expect(found).toMatchObject({ ask: null, account: { id: 'chq' }, stranger: false });
  });

  test('says when nothing matches the days it already knows', () => {
    const data = add(world(CHQ, CARD), paper('chequing', '2233', WEEK));
    const other = table([got('2030-11-09', -500), got('2030-11-12', -600)]);
    const said = (id: string) => new Map([['f0', { accountId: id }]]);
    expect(look(data, [other], said('chq'))[0]).toMatchObject({ stranger: true });
    expect(look(data, [other], said('card'))[0]).toMatchObject({ stranger: false });
    expect(look(data, [table(WEEK)], said('chq'))[0]).toMatchObject({ stranger: false });
  });

  test('a new account needs a balance to start from', () => {
    const known = { bank: 'scotia', type: 'card', last4: '9988' } as const;
    const [fresh] = look(world(CHQ), [table(WEEK, { ...known, closing: -5000, asOf: '2030-11-15' })]);
    expect(fresh!.review).toMatchObject({ accountIsNew: true, account: { type: 'card', last4: '9988', balance: -5000 } });
    expect(where(world(CHQ), table(WEEK, known))).toBe('nowhere');
    expect(where(world(), table(WEEK))).toBe('nowhere');
  });

  test('another number than yours: it asks if that is a new account', () => {
    const file = table(WEEK, { bank: 'scotia', type: 'chequing', last4: '9988', closing: 5000, asOf: '2030-11-15' });
    expect(look(world(CHQ), [file])[0]).toMatchObject({ ask: 'account', canBeNew: true });
    expect(look(world(CHQ), [file], new Map([['f0', { accountId: 'new' }]]))[0]!.review).toMatchObject({ accountIsNew: true });
    // The bank can number its files in its own way. Yours stays as it is, and the next file goes there too.
    const data = add(world(CHQ), file, { accountId: 'chq' });
    expect(data.account.get('chq')).toMatchObject({ last4: '2233', balance: 5000 });
    expect(where(data, { ...file, lines: [got('2030-11-20', -100)], from: '2030-11-16', to: '2030-11-22', asOf: '2030-11-22' })).toBe('chq');
  });
});

describe('files picked together', () => {
  test('an account one of them brings can be chosen for another', () => {
    const files = [
      { ...paper('card', '1234', WEEK), to: '2030-11-15' },
      table([got('2030-11-20', -4000)], { from: '2030-11-16', to: '2030-11-22' }),
    ];
    const savings = world(account({ id: 'sav', type: 'savings', last4: '5566' }));
    const all: BankFile[] = files.map((file, i) => ({ key: `f${i}`, hash: `h${i}`, newAccount: `new${i}`, ...('signed' in file ? { download: file } : { statement: file }) }));
    const first = reviewFiles(all, savings, { at: 1 });
    expect(first.map(({ ask }) => ask)).toEqual([null, 'account']);
    const chosen = first[1]!.choices.find(({ type }) => type === 'card')!.id;
    const again = reviewFiles(all, savings, { at: 1, said: new Map([['f1', { accountId: chosen }]]) });
    expect(again.map(({ ask, review }) => [ask, review?.account.id])).toEqual([[null, chosen], [null, chosen]]);
  });
});

describe('which way the money went', () => {
  const unsure = (lines: ParsedLine[], more: Partial<Download> = {}) => table(lines, { signed: false, ...more });
  const cents = (data: VaultData, file: Download, said?: Said) => {
    const [found] = look(data, [file], said);
    return found!.review ? found!.review.lines.map(({ tx }) => tx.cents) : found!.ask;
  };
  const plain = WEEK.map((line) => line.cents);

  test('is asked when nothing says it, about a line you will know', () => {
    const [found] = look(world(CHQ), [unsure(turned(WEEK))]);
    expect(found).toMatchObject({ ask: 'way', review: null, account: { id: 'chq' }, sample: { text: 'RESTO BIDULE', cents: 2410 } });
    expect(cents(world(CHQ), unsure(turned(WEEK)), new Map([['f0', { flip: true }]]))).toEqual(plain);
    expect(cents(world(CHQ), unsure(WEEK), new Map([['f0', { flip: false }]]))).toEqual(plain);
  });

  test('is remembered, but only for the same account', () => {
    const next = (lines: ParsedLine[]) => unsure(lines, { from: '2030-11-16', to: '2030-11-22' });
    const data = add(world(CHQ, CARD), unsure(turned(WEEK)), { accountId: 'chq', flip: true });
    expect(cents(data, next([got('2030-11-20', 900)]), new Map([['f0', { accountId: 'chq' }]]))).toEqual([-900]);
    expect(cents(data, next([got('2030-11-20', 900)]), new Map([['f0', { accountId: 'card' }]]))).toBe('way');
  });

  test('lines that are already here say it', () => {
    const data = add(world(CHQ, CARD), paper('chequing', '2233', WEEK));
    expect(cents(data, unsure(turned(WEEK)))).toEqual(plain);
    expect(cents(data, unsure(WEEK))).toEqual(plain);
    // One of them could be a refund of the same price.
    expect(cents(data, unsure([got('2030-11-10', 2410), got('2030-11-14', 100)]), new Map([['f0', { accountId: 'chq' }]]))).toBe('way');
  });

  test('a balance in the bank that follows the lines says it, and turns with them', () => {
    expect(cents(world(CHQ), unsure(WEEK, { opening: 20000, closing: 7730 }))).toEqual(plain);
    expect(cents(world(CHQ), unsure(turned(WEEK), { opening: -20000, closing: -7730 }))).toBe('way');
    const card = look(world(CARD), [unsure(turned(WEEK), { opening: 20000, closing: 32270 })])[0]!.review!;
    expect(card.lines.map(({ tx }) => tx.cents)).toEqual(plain);
    expect(card.account).toMatchObject({ balance: -32270 });
    // Mostly money coming in, on a card that would owe: that doesn't fit together.
    expect(cents(world(CARD), unsure(WEEK, { opening: 32270, closing: 20000 }))).toBe('way');
  });

  test('a balance printed on its own stays as it is', () => {
    const file = unsure(turned(WEEK), { bank: 'scotia', type: 'chequing', last4: '2233', closing: 5000, asOf: '2030-11-15' });
    const [found] = look(world(CHQ), [file], new Map([['f0', { flip: true }]]));
    expect(found!.review!.account.balance).toBe(5000);
  });
});

test('statements and downloads together go oldest first, each knowing the ones before', () => {
  const found = look(world(CHQ, CARD), [table([...WEEK, got('2030-11-18', -400)], { to: '2030-11-20' }), paper('card', '1234', WEEK)]);
  expect(found.map(({ key }) => key)).toEqual(['f1', 'f0']);
  expect(found[1]!.review).toMatchObject({ account: { id: 'card' }, known: 3, added: 1 });
});
