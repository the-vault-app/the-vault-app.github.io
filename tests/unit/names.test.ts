import { describe, expect, test } from 'vitest';
import { accountName, categoryName, repeatName, txName } from '../../src/app/names';
import { put } from '../../src/data/model';
import { en } from '../../src/i18n/en';
import { fr } from '../../src/i18n/fr';
import { account, FRIDAY, makeRepeat, makeTx, world } from '../fixtures/world';
import { OWN_ICONS } from '../../src/ui/icons';

const data = world(
  account(),
  account({ id: 'card', type: 'card' }),
  account({ id: 'cash', type: 'cash', bank: 'other' }),
  account({ id: 'tfsa', type: 'tfsa', bank: 'wealthsimple' }),
  account({ id: 'mine', name: 'Rainy day' }),
  account({ id: 'odd', type: 'savings', bank: 'other' }),
  put('category', { id: 'pets', name: 'Pets', icon: 'paw', order: 100 }),
);
const accounts = (words: typeof en) => ['chq', 'card', 'cash', 'tfsa', 'mine', 'odd'].map((id) => accountName(data.account.get(id)!, words));

describe('names on screen', () => {
  test('accounts', () => {
    expect(accounts(en)).toEqual(['Scotia chequing', 'Scotia credit card', 'Cash', 'Wealthsimple TFSA', 'Rainy day', 'Savings']);
    expect(accounts(fr)).toEqual(['Chèques Scotia', 'Carte Scotia', 'Comptant', 'CELI Wealthsimple', 'Rainy day', 'Épargne']);
  });

  test('categories, your own ones, and ones that are gone', () => {
    expect([categoryName(data, 'eating', en), categoryName(data, 'eating', fr), categoryName(data, 'pets', fr), categoryName(data, 'gone', en)]).toEqual(['Eating out', 'Restos', 'Pets', 'Other']);
  });

  test('a shop keeps its name, an operation is translated', () => {
    expect(txName(makeTx(FRIDAY, -100, { name: 'Zed' }), data, en)).toBe('Zed');
    expect(txName(makeTx(FRIDAY, 100, { name: '123 Virement', merchant: 'interac-in' }), data, fr)).toBe('Interac reçu');
  });

  test('a quick add is named after its note, or what it was', () => {
    const quick = { merchant: 'quick', name: '', categoryId: 'eating' };
    expect(txName(makeTx(FRIDAY, -100, { ...quick, note: 'Pizza' }), data, en)).toBe('Pizza');
    expect(txName(makeTx(FRIDAY, -100, quick), data, en)).toBe('Eating out');
    expect(txName(makeTx(FRIDAY, 100, { ...quick, incomeType: 'side' }), data, en)).toBe('Side job');
  });

  test('French sentences read well around a date and a count', () => {
    expect(fr.restore.found(103, '15 nov. 2030')).toBe('103 éléments, sauvegardés le 15 nov. 2030');
    expect(fr.restore.found(1, '15 nov. 2030')).toBe('1 élément, sauvegardé le 15 nov. 2030');
    expect(fr.import.planCardText('81,20 $', '26 nov.')).toBe('81,20 $ par mois, prochain le 26 nov.');
    expect([0, 1, 6].map(fr.pin.digits)).toEqual(['0 chiffre sur 6', '1 chiffre sur 6', '6 chiffres sur 6']);
  });

  test('bills', () => {
    expect(repeatName(makeRepeat(), data, en)).toBe('Piano');
    expect(repeatName(makeRepeat({ name: '', merchant: 'card-payment', debtId: 'card' }), data, en)).toBe('Payment for Scotia credit card');
    expect(repeatName(makeRepeat({ name: '', merchant: 'card-payment', debtId: 'card' }), data, fr)).toBe('Paiement de carte Scotia');
    expect(repeatName(makeRepeat({ name: '', merchant: 'interac-out' }), data, en)).toBe('Interac sent');
  });
});

test('every icon you can pick has its own name, in both languages', () => {
  for (const { category } of [en, fr]) expect(new Set(OWN_ICONS.map((icon) => category.icons[icon])).size).toBe(OWN_ICONS.length);
});
