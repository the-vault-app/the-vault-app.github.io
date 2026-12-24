import { describe, expect, test } from 'vitest';
import { freshSettings } from '../../src/core/settings';
import { deleteAccount } from '../../src/data/actions';
import { type Account, applyChanges, type Change, emptyData, put, type Rule, type Transaction, type VaultData } from '../../src/data/model';
import { reviewStatement, saveReview, undoImport } from '../../src/sources/ingest';
import type { ParsedLine, ParsedStatement } from '../../src/sources/types';
import { makeRepeat } from '../fixtures/world';

const AT = 1_930_000_000_000;
const buy = (date: string, cents: number, text = 'Xpos Winners 204 Magog QCCA'): ParsedLine => ({ date, type: 'Achat point de vente', text, cents });
const statement = (lines: ParsedLine[], more: Partial<ParsedStatement> = {}): ParsedStatement => {
  const opening = more.opening ?? 100000;
  return {
    bank: 'scotia', type: 'chequing', last4: '2233', from: '2030-11-01', to: '2030-11-30',
    opening, closing: opening + lines.reduce((a, l) => a + l.cents, 0), offBy: 0, lines, ...more,
  };
};
const coffee = (date: string, posted: string): ParsedLine => ({ date, posted, type: '', text: 'CAFE TRUC MAGOG QC', cents: -275 });
const cardStatement = (from: string, to: string, lines: ParsedLine[]) => statement(lines, { type: 'card', last4: '1234', opening: -10000, from, to });
const account = (more: Partial<Account> = {}): Account => ({
  id: 'chq', name: 'Scotia', bank: 'scotia', type: 'chequing', spendable: true,
  balance: 50000, balanceDate: '2030-10-31', balanceAt: 1, balanceFrom: 'you', order: 0, createdAt: 1, ...more,
});
const quick = (more: Partial<Transaction> = {}): Transaction => ({
  id: 'q1', accountId: 'chq', date: '2030-11-04', cents: -1250, kind: 'expense', name: '', merchant: 'quick',
  categoryId: 'gifts', categoryBy: 'you', note: 'for Sam', source: 'quick', createdAt: 5, ...more,
});
const world = (...changes: Parameters<typeof applyChanges>[1]): VaultData => applyChanges(emptyData(), changes);
const importInto = (data: VaultData, s: ParsedStatement, hash = 'h1') => {
  const review = reviewStatement(s, data, { hash, at: AT + data.import.size });
  return { review, data: applyChanges(data, saveReview(review)) };
};
const txs = (data: VaultData) => [...data.transaction.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.cents - b.cents));

describe('accounts', () => {
  test('the first statement creates the account with its real balance', () => {
    const { review, data } = importInto(world(), statement([buy('2030-11-02', -2000)]));
    expect(review.accountIsNew).toBe(true);
    const [created] = [...data.account.values()];
    expect(created).toMatchObject({ bank: 'scotia', type: 'chequing', last4: '2233', spendable: true, balance: 98000, balanceDate: '2030-11-30', balanceFrom: 'statement' });
  });

  test('an account typed in by hand is adopted, not doubled', () => {
    const { review, data } = importInto(world(put('account', account())), statement([buy('2030-11-02', -2000)]));
    expect(review.accountIsNew).toBe(false);
    expect([...data.account.values()]).toHaveLength(1);
    expect(data.account.get('chq')).toMatchObject({ last4: '2233', balance: 98000, balanceDate: '2030-11-30' });
  });

  test('a balance typed in after the statement stays', () => {
    const { data } = importInto(world(put('account', account({ balance: 70000, balanceDate: '2030-12-10' }))), statement([buy('2030-11-02', -2000)]));
    expect(data.account.get('chq')).toMatchObject({ balance: 70000, balanceDate: '2030-12-10', balanceFrom: 'you', last4: '2233' });
  });

  test('the account number decides, even when the kind of account was read differently before', () => {
    const { data } = importInto(world(put('account', account({ last4: '2233' }))), statement([], { type: 'savings' }));
    expect([...data.account.values()]).toMatchObject([{ id: 'chq', type: 'chequing' }]);
  });

  test('two account numbers that end the same are told apart by the kind of account', () => {
    const both = world(put('account', account({ last4: '2233' })), put('account', account({ id: 'sav', type: 'savings', last4: '2233', order: 1 })));
    expect(importInto(both, statement([], { type: 'savings' })).review.account.id).toBe('sav');
    expect(importInto(both, statement([])).review.account.id).toBe('chq');
  });

  test('a savings statement never takes over your chequing account', () => {
    const { data } = importInto(world(put('account', account())), statement([], { type: 'savings' }));
    expect([...data.account.values()].map(({ type }) => type)).toEqual(['chequing', 'savings']);
  });

  test('another account number is another account', () => {
    const { data } = importInto(world(put('account', account({ last4: '9999' }))), statement([]));
    expect(data.account.size).toBe(2);
  });

  test('a card never counts as spendable, and what is owed at first is old debt', () => {
    const card = statement([{ date: '2030-11-13', type: '', text: 'BIDULE.COM 123', cents: -5000 }], {
      type: 'card', last4: '1234', opening: -150000, apr: 19.99, creditLimit: 500000, minPayment: 8000, dueDate: '2030-12-20',
    });
    const { review, data } = importInto(world(), card);
    expect([...data.account.values()][0]).toMatchObject({ type: 'card', spendable: false, balance: -155000, carried: 155000, apr: 19.99, creditLimit: 500000 });
    expect(review.bill).toMatchObject({ cents: 8000, cadence: 'monthly', anchor: '2030-12-20', status: 'confirmed', from: 'statement' });
  });

  test('the next card statement keeps old debt and new purchases apart', () => {
    const first = importInto(world(), statement([], { type: 'card', last4: '1234', opening: -150000, minPayment: 8000, dueDate: '2030-12-20' }));
    const [card] = [...first.data.account.values()];
    const second = importInto(first.data, statement(
      [
        { date: '2030-12-03', type: '', text: 'BIDULE.COM 123', cents: -5000 },
        { date: '2030-12-20', type: '', text: 'SCOTIABANK TRANSIT 10001 MAGOG PQ', cents: 8000 },
        { date: '2030-12-30', type: '', text: 'INTERETS SUR ACHATS', cents: -2700 },
      ],
      { type: 'card', last4: '1234', opening: -150000, from: '2030-12-01', to: '2030-12-31', minPayment: 8100, dueDate: '2031-01-20' },
    ), 'h2');
    // 150000 - 8000 paid + 2700 interest
    expect(second.data.account.get(card!.id)).toMatchObject({ balance: -149700, carried: 144700 });
    expect(second.review.bill).toMatchObject({ cents: 8100, anchor: '2031-01-20' });
    expect(second.data.recurring.size).toBe(1);
  });

  test('what the card asks for comes from the newest statement, and goes away with it', () => {
    const asks = (data: VaultData) => [...data.account.values()].map(({ minPayment, dueDate }) => [minPayment, dueDate]);
    const from = (month: string, minPayment: number, dueDate: string) =>
      statement([], { type: 'card', last4: '1234', opening: -150000, from: `${month}-01`, to: `${month}-28`, minPayment, dueDate });
    const first = importInto(world(), from('2030-11', 8000, '2030-12-20'));
    const second = importInto(first.data, from('2030-12', 7600, '2031-01-20'), 'h2');
    expect(asks(second.data)).toEqual([[7600, '2031-01-20']]);
    // An older one added later changes nothing.
    expect(asks(importInto(second.data, from('2030-10', 9000, '2030-11-20'), 'h3').data)).toEqual([[7600, '2031-01-20']]);
    expect(asks(applyChanges(second.data, undoImport(second.review.batch, second.data)))).toEqual([[8000, '2030-12-20']]);
  });
});

describe('duplicates', () => {
  test('two identical coffees stay two, and importing again adds nothing', () => {
    const s = statement([buy('2030-11-02', -450), buy('2030-11-02', -450), buy('2030-11-03', -900)]);
    const once = importInto(world(), s);
    expect(once.review).toMatchObject({ added: 3, known: 0 });
    const twice = importInto(once.data, s, 'other-file');
    expect(twice.review).toMatchObject({ added: 0, known: 3 });
    expect(twice.data.transaction.size).toBe(3);
  });

  test('overlapping statements only add what is missing', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -450)]));
    const twice = importInto(once.data, statement([buy('2030-11-02', -450), buy('2030-11-02', -450), buy('2030-12-03', -700)], { to: '2030-12-31' }), 'h2');
    expect(twice.review).toMatchObject({ added: 2, known: 1 });
  });

  test('the same month in the other language adds nothing', () => {
    const once = importInto(world(), statement([{ date: '2030-11-03', type: 'Pment Crt Cr./LDC', text: '', cents: -7000 }]));
    const twice = importInto(once.data, statement([{ date: '2030-11-03', type: 'Credit card payment', text: '', cents: -7000 }]), 'h2');
    expect(twice.review).toMatchObject({ added: 0, known: 1 });
  });

  test('the same price on the same day, on the next card statement, is another purchase', () => {
    // Both bought on the closing day. The second one was posted two days later, so the next statement has it.
    const once = importInto(world(), cardStatement('2030-10-13', '2030-11-12', [coffee('2030-11-12', '2030-11-12')]));
    const next = cardStatement('2030-11-13', '2030-12-12', [coffee('2030-11-12', '2030-11-14')]);
    const twice = importInto(once.data, next, 'h2');
    expect(twice.review).toMatchObject({ added: 1, known: 0 });
    expect(twice.data.transaction.size).toBe(2);
    expect(importInto(twice.data, next, 'h3').review).toMatchObject({ added: 0, known: 1 });
  });

  test('the same file is recognised', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -450)]));
    expect(reviewStatement(statement([]), once.data, { hash: 'h1', at: AT }).alreadyImported).toMatchObject({ fileHash: 'h1' });
    expect(once.review.alreadyImported).toBeNull();
  });
});

describe('quick adds', () => {
  test('a quick add becomes the bank line and keeps your category and note', () => {
    const { review, data } = importInto(world(put('account', account()), put('transaction', quick())), statement([buy('2030-11-06', -1250)]));
    expect(review).toMatchObject({ added: 0, matched: 1 });
    expect(txs(data)).toHaveLength(1);
    expect(data.transaction.get('q1')).toMatchObject({ date: '2030-11-06', name: 'Winners', categoryId: 'gifts', categoryBy: 'you', note: 'for Sam', source: 'statement' });
  });

  test('one quick add matches only one bank line', () => {
    const { review, data } = importInto(world(put('account', account()), put('transaction', quick())), statement([buy('2030-11-05', -1250), buy('2030-11-05', -1250)]));
    expect(review).toMatchObject({ added: 1, matched: 1 });
    expect(data.transaction.size).toBe(2);
  });

  test('the same coffee every day, posted days later, is never counted twice', () => {
    const typed = ['04', '05', '06', '07', '08'].map((day) => put('transaction', quick({ id: day, date: `2030-11-${day}`, cents: -275 })));
    const posted = ['2030-11-06', '2030-11-07', '2030-11-08', '2030-11-11', '2030-11-12'];
    const { review, data } = importInto(world(put('account', account()), ...typed), statement(posted.map((date) => buy(date, -275))));
    expect(review).toMatchObject({ added: 0, matched: 5 });
    expect(txs(data).map((tx) => tx.date)).toEqual(posted);
  });

  describe('two purchases at the same price', () => {
    const resto = 'Xpos Resto Bidule Magog QCCA';

    test('one you forgot to type leaves the next one alone', () => {
      const start = world(put('account', account()), put('transaction', quick({ date: '2030-11-05' })));
      const { data } = importInto(start, statement([buy('2030-11-04', -1250, resto), buy('2030-11-05', -1250)]));
      expect(txs(data)).toMatchObject([{ name: 'Resto Bidule', categoryBy: 'auto' }, { id: 'q1', name: 'Winners', categoryId: 'gifts' }]);
    });

    test('each one keeps its day, even when the bank posts the second one first', () => {
      const start = world(put('account', account()), put('transaction', quick()), put('transaction', quick({ id: 'q2', date: '2030-11-06' })));
      const { data } = importInto(start, statement([buy('2030-11-06', -1250, resto), buy('2030-11-07', -1250)]));
      expect(data.transaction.get('q1')!.name).toBe('Winners');
      expect(data.transaction.get('q2')!.name).toBe('Resto Bidule');
    });

    test('the account you typed it on comes first, even when you typed it a day late', () => {
      const card = account({ id: 'card', type: 'card', spendable: false });
      const start = world(put('account', account()), put('account', card), put('transaction', quick({ id: 'on-card', accountId: 'card' })), put('transaction', quick({ date: '2030-11-05' })));
      const { data } = importInto(start, statement([buy('2030-11-04', -1250)]));
      expect(data.transaction.get('q1')!.source).toBe('statement');
      expect(data.transaction.get('on-card')!.source).toBe('quick');
    });
  });

  test('a card prints the day you bought something, so one typed a day late is found before one from the day before', () => {
    const card = account({ type: 'card', spendable: false });
    const start = world(put('account', card), put('transaction', quick({ date: '2030-11-11', cents: -275 })), put('transaction', quick({ id: 'late', date: '2030-11-13', cents: -275 })));
    const once = importInto(start, cardStatement('2030-10-13', '2030-11-12', [coffee('2030-11-12', '2030-11-12')]));
    expect(once.data.transaction.get('late')!.source).toBe('statement');
    // The bank was slow with the first one, so it is on the next statement.
    const twice = importInto(once.data, cardStatement('2030-11-13', '2030-12-12', [coffee('2030-11-11', '2030-11-14')]), 'h2');
    expect(twice.review).toMatchObject({ added: 0, matched: 1 });
  });

  test('too far apart in time, another amount, or paid in cash is not a match', () => {
    const start = (tx: Transaction) => world(put('account', account()), put('account', account({ id: 'cash', type: 'cash', bank: 'other' })), put('transaction', tx));
    expect(importInto(start(quick()), statement([buy('2030-11-12', -1250)])).review.matched).toBe(0);
    expect(importInto(start(quick()), statement([buy('2030-11-02', -1250)])).review.matched).toBe(0);
    expect(importInto(start(quick()), statement([buy('2030-11-05', -1500)])).review.matched).toBe(0);
    expect(importInto(start(quick({ accountId: 'cash' })), statement([buy('2030-11-05', -1250)])).review.matched).toBe(0);
  });

  describe('a price typed in a hurry', () => {
    const typed = (cents: number, ...more: Change[]) => world(put('account', account()), put('transaction', quick({ cents })), ...more);

    test('becomes the price the bank charged, and the check shows what you had typed', () => {
      const { review, data } = importInto(typed(-700), statement([buy('2030-11-05', -689)]));
      expect(review).toMatchObject({ added: 0, matched: 1, lines: [{ status: 'matched', typed: -700 }] });
      expect(txs(data)).toMatchObject([{ id: 'q1', cents: -689, categoryId: 'gifts', note: 'for Sam' }]);
    });

    test('comes before the exact price on another account', () => {
      const card = put('account', account({ id: 'card', type: 'card', spendable: false }));
      const { data } = importInto(typed(-300, card, put('transaction', quick({ id: 'on-card', accountId: 'card', cents: -275 }))), statement([buy('2030-11-04', -275)]));
      expect(data.transaction.get('q1')!.source).toBe('statement');
      expect(data.transaction.get('on-card')!.source).toBe('quick');
    });

    test('gives way to the exact price', () => {
      const { review } = importInto(typed(-700), statement([buy('2030-11-04', -689), buy('2030-11-05', -700)]));
      expect(review.lines.map(({ status }) => status)).toEqual(['new', 'matched']);
      expect(review.lines[1]).not.toHaveProperty('typed');
    });

    test.each([
      [-300, -400, 1], // rounded: a dollar is always close
      [-300, -401, 0],
      [-2000, -2300, 1], // without the tax or a small tip
      [-2000, -2301, 0],
      [-2000, -1699, 0],
    ])('%i typed, %i charged: %i match', (cents, charged, matched) => {
      expect(importInto(typed(cents), statement([buy('2030-11-04', charged)])).review.matched).toBe(matched);
    });

    test('is never money you moved: that isn\'t a purchase', () => {
      const moved = world(put('account', account()), put('transaction', quick({ cents: -10000, kind: 'transfer' })));
      expect(importInto(moved, statement([buy('2030-11-04', -9500)])).review.matched).toBe(0);
    });

    test('is never mistaken for a bill, a withdrawal, or something on another account', () => {
      const bill = put('recurring', makeRepeat({ merchant: 'winners', cents: 1264, anchor: '2030-11-04' }));
      expect(importInto(typed(-1250, bill), statement([buy('2030-11-04', -1264)])).review.matched).toBe(0);
      expect(importInto(typed(-2100), statement([{ date: '2030-11-04', type: 'Retrait GAB', text: '', cents: -2000 }])).review.matched).toBe(0);
      const onCard = world(put('account', account()), put('account', account({ id: 'card', type: 'card', spendable: false })), put('transaction', quick({ accountId: 'card' })));
      expect(importInto(onCard, statement([buy('2030-11-04', -1264)])).review.matched).toBe(0);
    });
  });

  test('a quick add put on the wrong card is still the same purchase', () => {
    const data = world(put('account', account()), put('account', account({ id: 'card', type: 'card', spendable: false })), put('transaction', quick({ accountId: 'card' })));
    const after = importInto(data, statement([buy('2030-11-05', -1250)]));
    expect(after.review.matched).toBe(1);
    expect(after.data.transaction.get('q1')!.accountId).toBe('chq');
  });

  test('pay you confirmed by hand takes the real amount from the bank', () => {
    const pay = quick({ id: 'p1', cents: 90000, kind: 'income', incomeType: 'pay', merchant: 'quick', source: 'pay', date: '2030-11-15' });
    const { data } = importInto(world(put('account', account()), put('transaction', pay)), statement([{ date: '2030-11-15', type: 'Depot direct', text: 'PAIE BIDULE INC', cents: 91234 }]));
    expect(txs(data)).toHaveLength(1);
    expect(data.transaction.get('p1')).toMatchObject({ cents: 91234, incomeType: 'pay' });
  });

  test('"not tracked" money shrinks by what the statement explains', () => {
    const gap = quick({ id: 'a1', cents: -10000, merchant: 'adjustment', source: 'adjustment', since: '2030-11-01', date: '2030-12-04', categoryId: 'other' });
    const start = world(put('account', account({ balance: 60000, balanceDate: '2030-12-04' })), put('transaction', gap));
    const partly = importInto(start, statement([buy('2030-11-10', -7000)]));
    expect(partly.data.transaction.get('a1')!.cents).toBe(-3000);
    const fully = importInto(partly.data, statement([buy('2030-12-02', -2500)], { from: '2030-12-01', to: '2030-12-31' }), 'h2');
    expect(fully.data.transaction.has('a1')).toBe(false);
  });
});

describe('categories', () => {
  test('your own rule wins over the built-in list', () => {
    const rule = put('rule', { id: 'r1', merchant: 'winners', categoryId: 'gifts', createdAt: 1 });
    const { data } = importInto(world(rule), statement([buy('2030-11-02', -2000)]));
    expect(txs(data)[0]).toMatchObject({ categoryId: 'gifts', categoryBy: 'rule' });
  });

  describe('money coming in and purchases at the same place are learned apart', () => {
    const deposit = { date: '2030-11-03', type: 'Depot', text: 'Xpos Winners 204 Magog QCCA', cents: 4000 };
    const refund = { date: '2030-11-04', type: 'Redressement', text: 'Xpos Winners 204 Magog QCCA', cents: 1500 };
    const three = statement([buy('2030-11-02', -2000), deposit, refund]);
    const learned = (...rules: Partial<Rule>[]) => txs(importInto(world(...rules.map((rule, i) => put('rule', { id: `r${i}`, merchant: 'winners', createdAt: 1, ...rule }))), three).data);

    test('what you said about money in changes no purchase', () => {
      const [bought, came] = learned({ into: true, kind: 'income', incomeType: 'side' });
      expect(bought).toMatchObject({ kind: 'expense', categoryId: 'shopping', categoryBy: 'auto' });
      expect(came).toMatchObject({ kind: 'income', incomeType: 'side', categoryBy: 'rule' });
      expect(came!.unsure).toBeUndefined();
    });

    test('a category for the purchases covers the refunds, but not money you never sorted', () => {
      const [bought, came, back] = learned({ categoryId: 'gifts' });
      expect(bought).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
      expect(came).toMatchObject({ kind: 'income', unsure: true, categoryBy: 'auto' });
      expect(back).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
    });

    test('money in that you call a refund goes where the purchases go', () => {
      const [, came] = learned({ categoryId: 'gifts' }, { into: true, kind: 'expense' });
      expect(came).toMatchObject({ kind: 'expense', categoryId: 'gifts', categoryBy: 'rule' });
    });
  });

  test('a reversal follows the purchase it cancels', () => {
    const once = importInto(world(), statement([buy('2030-11-02', -2000)]));
    const [bought] = txs(once.data);
    const fixed = applyChanges(once.data, [put('transaction', { ...bought!, categoryId: 'gifts', categoryBy: 'you' })]);
    const { data } = importInto(fixed, statement([{ date: '2030-12-02', type: 'Redressement', text: 'Xpos Winners 204 Magog QCCA', cents: 2000 }], { from: '2030-12-01', to: '2030-12-31' }), 'h2');
    expect(txs(data)[1]).toMatchObject({ kind: 'expense', cents: 2000, categoryId: 'gifts' });
  });

  test('cash from a machine lands in the wallet', () => {
    const wallet = put('account', account({ id: 'cash', type: 'cash', bank: 'other', balance: 1000, balanceDate: '2030-11-01' }));
    const { data } = importInto(world(wallet), statement([{ date: '2030-11-02', type: 'Retrait GAB', text: '', cents: -6000 }]));
    expect(txs(data).map((t) => [t.accountId === 'cash', t.cents, t.kind])).toEqual([[false, -6000, 'transfer'], [true, 6000, 'transfer']]);
  });
});

describe('undo', () => {
  test('undoing an import puts everything back', () => {
    const before = world(put('account', account()), put('transaction', quick()));
    const { data } = importInto(before, statement([buy('2030-11-02', -450), buy('2030-11-06', -1250)]));
    const [batch] = [...data.import.values()];
    const after = applyChanges(data, undoImport(batch!, data));
    expect(txs(after)).toEqual(txs(before));
    expect(after.account.get('chq')).toEqual(before.account.get('chq'));
    expect(after.import.size + after.snapshot.size).toBe(0);
  });

  test('undoing the import that created an account removes the account too', () => {
    const { data } = importInto(world(), statement([buy('2030-11-02', -450)]));
    const after = applyChanges(data, undoImport([...data.import.values()][0]!, data));
    expect(after.account.size).toBe(0);
  });

  describe('more than one statement', () => {
    const november = statement([buy('2030-11-02', -2000)]);
    const december = statement([buy('2030-12-02', -3000)], { opening: 98000, from: '2030-12-01', to: '2030-12-31' });
    const importAll = (data: VaultData, ...statements: ParsedStatement[]) => statements.reduce((before, s, i) => importInto(before, s, `h${i}`).data, data);
    const remove = (data: VaultData, { to }: ParsedStatement) => applyChanges(data, undoImport([...data.import.values()].find((batch) => batch.to === to)!, data));
    const only = (data: VaultData) => [...data.account.values()][0];

    test('removed oldest first, they leave nothing behind', () => {
      const left = remove(importAll(world(), november, december), november);
      expect(only(left)).toMatchObject({ balance: 95000, balanceDate: '2030-12-31' });
      const empty = remove(left, december);
      expect([empty.account.size, empty.transaction.size, empty.snapshot.size, empty.import.size]).toEqual([0, 0, 0, 0]);
    });

    test('removed oldest first, your account goes back to what you typed', () => {
      const typed = world(put('account', account()));
      const back = remove(remove(importAll(typed, november, december), november), december);
      expect(back.account.get('chq')).toEqual(typed.account.get('chq'));
    });

    test('a balance you typed in between comes back', () => {
      const first = importInto(world(), november).data;
      const typed = applyChanges(first, [put('account', { ...only(first)!, balance: 70000, balanceDate: '2030-12-01', balanceFrom: 'you' })]);
      const back = remove(remove(importAll(typed, december), november), december);
      expect(only(back)).toMatchObject({ balance: 70000, balanceDate: '2030-12-01', balanceFrom: 'you' });
    });

    test('removing the newest goes back to the one before, whatever the order you added them in', () => {
      const back = remove(importAll(world(), december, november), december);
      expect(only(back)).toMatchObject({ balance: 98000, balanceDate: '2030-11-30', balanceFrom: 'statement' });
      expect(remove(back, november).account.size).toBe(0);
    });

    test('on a card, what you owed back then counts as old debt', () => {
      const card = (from: string, to: string, opening: number) => statement([{ date: from, type: '', text: 'BIDULE.COM 123', cents: -5000 }], { type: 'card', last4: '1234', opening, from, to });
      const [first, second] = [card('2030-11-01', '2030-11-30', -10000), card('2030-12-01', '2030-12-31', -15000)];
      expect(only(remove(importAll(world(), second, first), second))).toMatchObject({ balance: -15000, carried: 15000, balanceDate: '2030-11-30' });
    });

    test('a purchase you typed keeps its account', () => {
      const first = importInto(world(), november).data;
      const typed = applyChanges(first, [put('transaction', quick({ accountId: only(first)!.id, date: '2030-12-02', cents: -3000 }))]);
      const back = remove(remove(importAll(typed, december), november), december);
      expect(txs(back)).toMatchObject([{ id: 'q1', source: 'quick' }]);
      expect(back.account.has(txs(back)[0]!.accountId)).toBe(true);
    });
  });

  test('what you changed on the account since stays', () => {
    const { data } = importInto(world(put('account', account())), statement([buy('2030-11-02', -2000)]));
    const changed = applyChanges(data, [put('account', { ...data.account.get('chq')!, name: 'Rent', spendable: false })]);
    const after = applyChanges(changed, undoImport([...changed.import.values()][0]!, changed));
    expect(after.account.get('chq')).toMatchObject({ name: 'Rent', spendable: false, balance: 50000, balanceFrom: 'you' });
  });

  test('a balance you typed yourself stays in the history', () => {
    const typed = { id: 'chq:2030-11-30', accountId: 'chq', date: '2030-11-30', cents: 98000, from: 'you' as const };
    const { data } = importInto(world(put('account', account()), put('snapshot', typed)), statement([buy('2030-11-02', -2000)]));
    const after = applyChanges(data, undoImport([...data.import.values()][0]!, data));
    expect([...after.snapshot.values()]).toEqual([typed]);
  });

  test('whatever the order you add and remove them in, nothing is lost and nothing is left', () => {
    const months = [
      statement([buy('2030-10-05', -1250), buy('2030-10-20', -4000)], { from: '2030-10-01', to: '2030-10-31' }),
      statement([buy('2030-11-04', -1250), buy('2030-11-20', -7000)], { opening: 94750 }),
      statement([buy('2030-12-04', -2500), buy('2030-12-20', -1500)], { opening: 86500, from: '2030-12-01', to: '2030-12-31' }),
    ];
    const gap: Transaction = {
      id: 'gap', accountId: 'chq', date: '2030-12-06', since: '2030-11-10', cents: -30000, kind: 'expense', name: '', merchant: 'adjustment',
      categoryId: 'other', categoryBy: 'auto', source: 'adjustment', createdAt: 6,
    };
    const typed = world(
      put('account', account({ balance: 70000, balanceDate: '2030-12-06' })),
      put('snapshot', { id: 'chq:2030-12-06', accountId: 'chq', date: '2030-12-06', cents: 70000, from: 'you' }),
      put('snapshot', { id: 'chq:2030-11-30', accountId: 'chq', date: '2030-11-30', cents: 90000, from: 'you' }),
      put('transaction', quick()), put('transaction', quick({ id: 'q2', date: '2030-12-02', cents: -2500 })), put('transaction', gap),
    );
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (const before of [world(), typed]) {
      for (const added of orders) {
        for (const removed of orders) {
          let data = added.reduce((now, i) => importInto(now, months[i]!, `h${i}`).data, before);
          expect(data.import.size).toBe(3);
          for (const i of removed) data = applyChanges(data, undoImport([...data.import.values()].find((batch) => batch.to === months[i]!.to)!, data));
          expect(data, `added ${added}, removed ${removed}`).toEqual(before);
        }
      }
    }
  });

  test('"not tracked" money stays away while a newer statement still explains it', () => {
    const gap: Transaction = {
      id: 'gap', accountId: 'chq', date: '2030-12-06', since: '2030-11-10', cents: -30000, kind: 'expense', name: '', merchant: 'adjustment',
      categoryId: 'other', categoryBy: 'auto', source: 'adjustment', createdAt: 6,
    };
    const typed = world(put('account', account({ balance: 70000, balanceDate: '2030-12-06' })), put('transaction', gap));
    const november = importInto(typed, statement([buy('2030-11-20', -7000)]), 'h1').data;
    expect(november.transaction.get('gap')).toMatchObject({ cents: -23000 });
    const both = importInto(november, statement([buy('2030-12-04', -2500)], { from: '2030-12-01', to: '2030-12-31' }), 'h2').data;
    expect(both.transaction.has('gap')).toBe(false);
    const [first, second] = [...both.import.values()];
    const left = applyChanges(both, undoImport(first!, both));
    expect(left.transaction.has('gap')).toBe(false);
    expect(applyChanges(left, undoImport(second!, left)).transaction.get('gap')).toEqual(gap);
  });

  test('tapping Remove twice changes nothing more', () => {
    const { data } = importInto(world(put('account', account())), statement([buy('2030-11-02', -2000)]));
    const [batch] = [...data.import.values()];
    const after = applyChanges(data, undoImport(batch!, data));
    expect(undoImport(batch!, after)).toEqual([]);
  });

  test('something you typed on an account you deleted since doesn’t come back', () => {
    const before = world(put('account', account()), put('account', account({ id: 'other', bank: 'bmo', last4: '7777' })), put('transaction', quick({ accountId: 'other' })));
    const { data } = importInto(before, statement([buy('2030-11-04', -1250)]));
    expect(txs(data)).toMatchObject([{ id: 'q1', accountId: 'chq' }]);
    const without = applyChanges(data, deleteAccount(data, 'other'));
    const after = applyChanges(without, undoImport([...without.import.values()][0]!, without));
    expect(after.transaction.size).toBe(0);
  });

  test('when the account goes too, nothing keeps pointing to it', () => {
    const { data } = importInto(world(put('settings', { ...freshSettings('2030-11-01'), pay: { cents: 64000, cadence: 'weekly', anchor: '2030-11-01' } })), statement([buy('2030-11-02', -2000)]));
    const [made] = [...data.account.values()];
    const settings = data.settings.get('settings')!;
    const used = applyChanges(data, [
      put('settings', { ...settings, quickAccountId: made!.id, pay: { ...settings.pay!, accountId: made!.id } }),
      put('recurring', makeRepeat({ accountId: made!.id })),
    ]);
    const after = applyChanges(used, undoImport([...used.import.values()][0]!, used));
    expect(after.account.size).toBe(0);
    expect(after.settings.get('settings')).toMatchObject({ quickAccountId: undefined, pay: { cents: 64000, accountId: undefined } });
    expect(after.recurring.get('piano')).toMatchObject({ accountId: undefined });
  });

  test('a balance you typed since keeps the account', () => {
    const { data } = importInto(world(), statement([buy('2030-11-02', -2000)]));
    const [made] = [...data.account.values()];
    const typed = applyChanges(data, [put('account', { ...made!, balance: 98000, balanceDate: '2030-12-10', balanceFrom: 'you' })]);
    const after = applyChanges(typed, undoImport([...typed.import.values()][0]!, typed));
    expect([...after.account.values()]).toMatchObject([{ balance: 98000, balanceFrom: 'you' }]);
  });

  test('after removing a wrong statement, the right one still finds your account', () => {
    const typed = world(put('account', account({ balanceDate: '2030-12-10' })));
    const wrong = importInto(typed, statement([buy('2030-11-02', -2000)], { last4: '9999' })).data;
    expect(wrong.account.get('chq')).toMatchObject({ last4: '9999' });
    const cleaned = applyChanges(wrong, undoImport([...wrong.import.values()][0]!, wrong));
    expect(cleaned.account.get('chq')).toEqual(typed.account.get('chq'));
    expect([...importInto(cleaned, statement([buy('2030-11-03', -1000)])).data.account.keys()]).toEqual(['chq']);
  });
});
