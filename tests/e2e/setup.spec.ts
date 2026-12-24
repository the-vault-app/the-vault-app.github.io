import type { Page } from '@playwright/test';
import { choosePin, expect, hands, openEmpty, openSample, PIN, start, test, typePin, words } from './app';

const t = words.en;

/** A phone that only promises to keep the data once the app is installed, as Chrome does. Counts how often it was asked. */
async function pickyPhone(page: Page) {
  await page.addInitScript(() => {
    navigator.storage.persisted = async () => !!localStorage.getItem('test-kept');
    navigator.storage.persist = async () => {
      localStorage.setItem('test-asked', String(Number(localStorage.getItem('test-asked')) + 1));
      if (localStorage.getItem('test-installed')) localStorage.setItem('test-kept', 'yes');
      return navigator.storage.persisted();
    };
  });
  return {
    asked: () => page.evaluate(() => Number(localStorage.getItem('test-asked'))),
    install: () => page.evaluate(() => localStorage.setItem('test-installed', 'yes')),
  };
}

test('the first start ends on the weekly number', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.go.notNow }).click();

  await expect(page.getByRole('heading', { name: t.setup.moneyTitle })).toBeVisible();
  await page.getByLabel('Scotia chequing').fill('1840.25');
  await page.getByLabel('Scotia credit card').fill('1,250');
  await page.getByLabel(t.setup.cardPay).fill('90');
  await page.getByLabel('Wealthsimple TFSA').fill('2500');
  await page.getByRole('button', { name: t.go.next }).click();

  await expect(page.getByRole('heading', { name: t.setup.planTitle })).toBeVisible();
  // From Friday the 15th to February 6: 12 weeks. 1840.25 minus three card payments of 90.
  await expect(page.locator('.stepper b')).toHaveText('12 weeks');
  await expect(page.locator('.result .sr')).toHaveText('$130 a week');
  // To January 30: 11 weeks, and two payments.
  await page.getByRole('button', { name: t.plan.less }).click();
  await expect(page.locator('.result .sr')).toHaveText('$150 a week');
  await page.getByRole('button', { name: t.setup.finish }).click();

  const { weekly, settings, row, bills } = hands(page, t);
  await expect(weekly).toHaveText('$150');
  await expect(page.locator('.stat').nth(1)).toContainText('$90');
  await settings();
  await expect(row('Scotia chequing')).toContainText('$1,840.25');
  await expect(row('Scotia credit card')).toContainText('$1,250.00');
  await expect(row('Wealthsimple TFSA')).toContainText('$2,500.00');
  await bills('list');
  await expect(row('Payment for Scotia credit card')).toContainText('$90.00');
});

test('with pay coming in, the number comes from the pay', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.go.notNow }).click();
  await page.getByLabel('Scotia chequing').fill('2000');
  await page.getByRole('button', { name: t.go.next }).click();
  await page.getByRole('radio', { name: t.plan.yes }).click();
  await expect(page.getByRole('button', { name: t.setup.finish })).toBeDisabled();
  await page.getByLabel(t.plan.pay).fill('640');
  await page.getByLabel(t.plan.savings).fill('100');
  await expect(page.locator('.result .sr')).toHaveText('$540 a week');
  await page.getByRole('button', { name: t.setup.finish }).click();
  await expect(hands(page, t).weekly).toHaveText('$540');
});

test('everything can be skipped and done later', async ({ page }) => {
  const { closed, weekly } = hands(page, t);
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.go.notNow }).click();
  await page.getByRole('button', { name: t.setup.skip }).click();
  await page.getByRole('button', { name: t.setup.finish }).click();
  await page.getByRole('button', { name: t.home.startButton }).click();
  await page.getByLabel('Scotia chequing').fill('1200');
  await page.locator('dialog').getByRole('button', { name: t.setup.finish }).click();
  await closed();
  await expect(weekly).toHaveText('$100');
});

test('an easy PIN is refused, and the two have to match', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  for (const easy of ['111111', '123456']) {
    await typePin(page, easy);
    await expect(page.locator('.pin-text')).toHaveText(t.pin.easy);
  }
  await typePin(page);
  await expect(page.getByRole('heading', { name: t.pin.again })).toBeVisible();
  await page.keyboard.type('274916', { delay: 15 });
  await expect(page.locator('.pin-text')).toHaveText(t.pin.mismatch);
  // The pad on the screen works too.
  for (const key of PIN) await page.locator('.pad').getByRole('button', { name: key, exact: true }).click();
  await expect(page.getByRole('heading', { name: t.pin.again })).toBeVisible();
});

test('a phone with no room left says so, and the pad still works', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  const noRoomOnce = () =>
    page.evaluate(() => {
      const store = IDBObjectStore.prototype;
      const real = store.put;
      store.put = () => {
        store.put = real;
        throw new DOMException('No room left', 'QuotaExceededError');
      };
    });
  await noRoomOnce();
  await choosePin(page);
  await expect(page.locator('.pin-text')).toHaveText(t.go.saveFailed);
  await typePin(page);
  await expect(page.getByRole('heading', { name: t.fingerprint.title })).toBeVisible();
  // The fingerprint step doesn't get stuck either.
  await noRoomOnce();
  await page.getByRole('button', { name: t.fingerprint.on }).click();
  await expect(page.locator('.toast')).toContainText(t.fingerprint.cancelled);
  await expect(page.getByRole('heading', { name: t.setup.moneyTitle })).toBeVisible();
});

test('the phone is asked to keep the data until it says yes', async ({ page }) => {
  const phone = await pickyPhone(page);
  const reopen = async () => {
    await page.reload();
    await typePin(page);
    await expect(page.locator('.tabs')).toBeVisible();
  };
  await openEmpty(page);
  await expect.poll(phone.asked).toBe(1);
  // It said no in the browser. Installed after that, it gets asked again.
  await phone.install();
  await reopen();
  await expect.poll(phone.asked).toBe(2);
  // It said yes: no need to insist.
  await reopen();
  expect(await phone.asked()).toBe(2);
});

test('the phone is asked to keep a restored backup too', async ({ page }) => {
  const phone = await pickyPhone(page);
  await openSample(page);
  await expect.poll(phone.asked).toBe(1);
});

test('no digit is lost, however fast you type', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  // Presses the first digit of the second PIN in the very instant the pad asks for it.
  await page.evaluate((again) => {
    const pad = document.querySelector('main')!;
    const watch = new MutationObserver(() => {
      if (pad.querySelector('h1')?.textContent !== again) return;
      watch.disconnect();
      dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
    });
    watch.observe(pad, { childList: true, subtree: true, characterData: true });
  }, t.pin.again);
  await typePin(page);
  await expect(page.getByRole('heading', { name: t.pin.again })).toBeVisible();
  await expect(page.locator('.dots i.on')).toHaveCount(1);
});

test('French from the first screen', async ({ page }) => {
  await start(page);
  await page.getByRole('radio', { name: 'Français' }).click();
  await expect(page.getByRole('button', { name: words.fr.setup.begin })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr-CA');
  await page.reload();
  await expect(page.getByRole('button', { name: words.fr.setup.begin })).toBeVisible();
});
