import { describe, expect, test } from 'vitest';
import { type BankLine, identify } from '../../src/core/merchants';

const bought = (text: string): BankLine => ({ type: 'Achat point de vente', text, cents: -1000, card: false });
const onCard = (text: string, cents = -1000): BankLine => ({ type: '', text, cents, card: true });
const account = (type: string, text: string, cents: number): BankLine => ({ type, text, cents, card: false });

describe('names', () => {
  test.each([
    ['Xpos Winners 204 Magog QCCA', 'Winners', 'shopping'],
    ['Opos Amzn Mktp CA 800- 555-010ONCA', 'Amazon', 'shopping'],
    ['Opos Uber Canada/ Ubereatstoronto ONCA', 'Uber Eats', 'eating'],
    ['Opos Uber Canada/ Ubertriptoronto ONCA', 'Uber', 'transport'],
    ['Opos Google *Google*One 1g.co/ helppansca', 'Google One', 'subs'],
    ['Opos 12.00 Google Play 800-5550199CAUS', 'Google Play', 'fun'],
    ['Opos Spotify P0AA00000 Stockholm SE', 'Spotify', 'subs'],
    ['Opos Anthropic* Claude Su+1415000000CAUS', 'Claude', 'subs'],
    ['Xpos Couchetard #58', 'Couche-Tard', 'groceries'],
    ['Xpos Couche-Tard # 9', 'Couche-Tard', 'groceries'],
    ['Xpos SAQ20202 Magog Magog QCCA', 'SAQ', 'alcohol'],
    ['Xpos Ultramar #00417 Magog QCCA', 'Ultramar', 'transport'],
    ['Xpos Tim Hortons #31 Magog QCCA', 'Tim Hortons', 'eating'],
    ["Xpos Mcdonald'S #77 Magog QCCA", "McDonald's", 'eating'],
    ['Opos Mcdonalds 41100 Magog Pqca', "McDonald's", 'eating'],
  ])('%s', (raw, name, category) => {
    expect(identify(bought(raw))).toMatchObject({ name, category, kind: 'expense' });
  });

  test('an unknown shop loses its branch number, city and province', () => {
    expect(identify(bought('Xpos Quincaillerie Bidule 204 Magog QCCA'))).toMatchObject({ name: 'Quincaillerie Bidule', merchant: 'quincaillerie bidule' });
    expect(identify(bought('Opos aliexpress Toronto ONCA')).name).toBe('AliExpress');
    expect(identify(onCard('GYM BIDULE MAGOG MAGOG QC'))).toMatchObject({ name: 'Gym Bidule', category: 'health' });
    expect(identify(bought('Xpos Boutique Zed Saint-Jerome QCCA')).name).toBe('Boutique Zed');
    expect(identify(bought('Xpos Boutique Zed St Jerome QCCA')).name).toBe('Boutique Zed');
    expect(identify(bought('Xpos Depanneur de La Riviere-Aux-QCCA'))).toMatchObject({ category: 'groceries' });
  });

  test('two branches of the same shop are the same merchant', () => {
    const a = identify(bought('Xpos Librairie Zed #12 Magog QCCA'));
    const b = identify(bought('Xpos Librairie Zed #3407 Quebec QCCA'));
    expect(a.merchant).toBe(b.merchant);
  });

  test('payment companies in front of the shop name are ignored', () => {
    expect(identify(onCard('PAYPAL *STEAM GAMES 4029357733 ON'))).toMatchObject({ name: 'Steam', category: 'fun' });
    expect(identify(onCard('SQ *CAFE ZED MAGOG QC'))).toMatchObject({ name: 'Cafe Zed', category: 'eating' });
    expect(identify(onCard('CF - Bidule Shop bidule.com')).name).toBe('Bidule Shop');
  });

  test('a text with nothing useful keeps something to show', () => {
    expect(identify(bought('Xpos 12345 QCCA')).name.length).toBeGreaterThan(2);
    expect(identify(account('Retrait', '', -500)).name.length).toBeGreaterThan(2);
  });

  test('known subscriptions are marked, shops are not', () => {
    expect(identify(bought('Opos Spotify P0AA00000 Stockholm SE')).subscription).toBe(true);
    expect(identify(bought('Opos Amzn Mktp CA 800- 555-010ONCA')).subscription).toBe(false);
  });
});

describe('what kind of money it is', () => {
  test('paying the credit card is a transfer on both sides', () => {
    expect(identify(account('Pment Crt Cr./LDC', '', -7000))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
    expect(identify(onCard('SCOTIABANK TRANSIT 10001 MAGOG PQ', 9000))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
    expect(identify(onCard('PAYMENT RECEIVED - THANK YOU', 9000))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
  });

  test('money in from an e-transfer is income to sort, money out is spending', () => {
    expect(identify(account('Depot', '12345678 Virement Interac Grat.', 100000))).toMatchObject({ kind: 'income', merchant: 'interac-in', unsure: true });
    expect(identify(account('Retrait', '12345678 Virement Interac Grat.', -6000))).toMatchObject({ kind: 'expense', merchant: 'interac-out' });
    expect(identify(account('INTERAC e-Transfer Received', '', 100))).toMatchObject({ merchant: 'interac-in' });
  });

  test('pay, side jobs and benefits are told apart', () => {
    expect(identify(account('Depot direct', 'PAIE BIDULE INC', 90000))).toMatchObject({ kind: 'income', incomeType: 'pay' });
    expect(identify(account('Payroll dep.', 'BIDULE INC', 90000))).toMatchObject({ incomeType: 'pay' });
    expect(identify(account('Paiement div.', 'ebay Commerce CA', 3150))).toMatchObject({ kind: 'income', incomeType: 'side', name: 'eBay' });
    expect(identify(account('Depot direct', 'CNESST', 50000))).toMatchObject({ incomeType: 'benefits' });
    expect(identify(account('Paiement div.', 'SAAQ', 50000))).toMatchObject({ incomeType: 'benefits' });
  });

  test('a reversal gives the money back to the same shop and category', () => {
    const back = identify(account('Redressement', 'Opos Uber Canada/ Ubereatstoronto ONCA', 2140));
    expect(back).toMatchObject({ kind: 'expense', name: 'Uber Eats', category: 'eating', reversal: true });
    expect(identify(onCard('WINNERS 204 MAGOG QC', 2000))).toMatchObject({ kind: 'expense', name: 'Winners' });
  });

  test('card interest and bank fees are fees', () => {
    expect(identify(onCard('INTERETS SUR ACHATS'))).toMatchObject({ kind: 'expense', category: 'fees', merchant: 'interest' });
    expect(identify(account('Frais mensuels', '', -1095))).toMatchObject({ category: 'fees', merchant: 'fee' });
  });

  test('cash from a machine moves to the wallet, moves between own accounts are not spending', () => {
    expect(identify(account('Retrait GAB', 'MAGOG', -6000))).toMatchObject({ kind: 'transfer', merchant: 'cash-out' });
    expect(identify(account('ABM withdrawal', '', -6000))).toMatchObject({ kind: 'transfer', merchant: 'cash-out' });
    expect(identify(account('Paiement div.', 'Wealthsimple Investments', -10000))).toMatchObject({ kind: 'transfer' });
    expect(identify(account('Online Transfer', 'TF 0001#1234-567', -10000))).toMatchObject({ kind: 'transfer', merchant: 'transfer-out' });
  });

  test('bills are recognised', () => {
    expect(identify(account('BM-Paiement facture', 'SAAQ Permis', -9500))).toMatchObject({ name: 'SAAQ', category: 'car' });
    expect(identify(account('Pre-Authorized Payment', 'CAR LOAN', -20000))).toMatchObject({ category: 'debt' });
    expect(identify(account('Paiement div.', 'Intact Assurance', -12000))).toMatchObject({ category: 'car' });
  });

  test('the website has other words for the same things', () => {
    expect(identify(account('dt trnsfr cl', 'Bm-Pai. Carte Crd/Ldc', -6000))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
    expect(identify(account('paiement carte de cr.', '', -3500))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
    expect(identify(account('dt trnsfr cl', 'Bidule', -6000))).toMatchObject({ kind: 'transfer', merchant: 'transfer-out' });
    expect(identify(onCard('paiement du - *****00*000', 6000))).toMatchObject({ kind: 'transfer', merchant: 'card-payment' });
    expect(identify(account('retrait', 'Virement Interac Grat.', -6000))).toMatchObject({ kind: 'expense', merchant: 'interac-out' });
    expect(identify(account('depot', 'Virement Interac Grat.', 4500))).toMatchObject({ kind: 'income', merchant: 'interac-in' });
    for (const back of ['correction', 'retour pdv', 'Retour point de vente']) {
      expect(identify(account(back, 'Opos Uber Canada/Ubereats', 2140))).toMatchObject({ kind: 'expense', name: 'Uber Eats', reversal: true });
    }
    // A cheque that comes back isn't from a shop.
    expect(identify(account('retour cheque', 'Bidule', 2140)).reversal).toBeUndefined();
    expect(identify(account('achat pdv', 'Opos Librairie du Vieux M', -2410))).toMatchObject({ name: 'Librairie du Vieux M', merchant: 'librairie du vieux m' });
    expect(identify(account('achat pdv', 'Opos Uberdirectca_pass', -1000))).toMatchObject({ name: 'Uber One', category: 'subs', subscription: true });
  });

  test('a ready-to-wear shop is not a loan', () => {
    expect(identify(account('Achat', 'Pret-a-porter Bidule Magog QCCA', -5000)).category).not.toBe('debt');
    expect(identify(onCard('PRÊT À PORTER BIDULE MAGOG QC')).category).not.toBe('debt');
    expect(identify(account('Paiement div.', 'Pret auto Bidule', -15000)).category).toBe('debt');
  });
});
