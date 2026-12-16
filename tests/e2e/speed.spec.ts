import { addDays } from '../../src/core/dates';
import { type Change, put } from '../../src/data/model';
import { expect, hands, openSample, test, typePin } from './app';
import { sample, TODAY } from './sample';

const SHOPS = ['Epicerie Nord', 'Cafe du Coin', 'Essence Plus', 'Pharmacie Ouest', 'Resto Midi', 'Quincaillerie Est', 'Boutique Sud', 'Cinema Centre'];
const KINDS = ['groceries', 'eating', 'transport', 'health', 'eating', 'home', 'shopping', 'fun'];

/** Four years of purchases from before the sample starts, two a day. */
const years = (): Change[] =>
  Array.from({ length: 2920 }, (_, i) => {
    const name = `${SHOPS[i % 8]} ${i % 37}`;
    const date = addDays(TODAY, -90 - Math.floor(i / 2));
    return put('transaction', {
      id: `old-${i}`, accountId: 'chq', date, cents: -(500 + ((i * 7919) % 9000)), kind: 'expense', name, merchant: name.toLowerCase(), raw: `Achat ${name} Magog QC`,
      categoryId: KINDS[i % 8]!, categoryBy: 'auto', source: 'statement', importId: 'b1', bankKey: `old-${i}`, createdAt: i,
    });
  });

test('four years of purchases on a slow phone', async ({ page }) => {
  test.setTimeout(180_000);
  const t = await openSample(page, { records: [...sample(), ...years()] });
  // A processor four times slower than this PC's. The phone is faster than that.
  const phone = await page.context().newCDPSession(page);
  await phone.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const { tab, plus, closed, weekly } = hands(page, t);
  const times: string[] = [];
  const within = async (name: string, most: number, action: () => Promise<unknown>) => {
    const from = performance.now();
    await action();
    const took = Math.round(performance.now() - from);
    times.push(`${name} ${took} ms`);
    expect.soft(took, name).toBeLessThan(most);
  };
  await page.reload();
  await within('open after the PIN', 6000, async () => {
    await typePin(page);
    await expect(weekly).toBeVisible();
  });
  await within('activity', 1500, async () => {
    await tab('activity');
    await expect(page.locator('main .row').first()).toBeVisible();
  });
  await within('search', 1500, async () => {
    await page.getByRole('searchbox').fill('cinema centre 7');
    await expect(page.locator('main .row').first()).toContainText(/cinema centre 7/i);
  });
  await within('budgets', 1500, async () => {
    await tab('budgets');
    await expect(page.getByRole('meter').first()).toBeVisible();
  });
  await within('home', 1500, async () => {
    await tab('home');
    await expect(weekly).toBeVisible();
  });
  await within('quick add', 4000, async () => {
    await plus();
    await page.keyboard.type('5');
    await page.locator('.cats').getByRole('button', { name: t.categories.eating }).click();
    await closed();
  });
  console.log(times.join(', '));
});
