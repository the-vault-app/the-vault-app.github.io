import type { Page } from '@playwright/test';
import { choosePin, expect, hands, openSample, start, test, typePin, words } from './app';

const t = words.en;

/** A made-up phone sensor that says yes to every finger. */
async function sensor(page: Page, { prf = true } = {}) {
  const phone = await page.context().newCDPSession(page);
  await phone.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await phone.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: prf, automaticPresenceSimulation: true, isUserVerified: true },
  });
  /** How many passkeys the phone keeps. */
  return async () => (await phone.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length;
}

test('the first start offers it, then it opens the app by itself', async ({ page }) => {
  await sensor(page);
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.fingerprint.on }).click();
  const { said, settings } = hands(page, t);
  await said(t.fingerprint.added);
  await page.getByRole('button', { name: t.setup.skip }).click();
  await page.getByRole('button', { name: t.setup.finish }).click();
  await expect(page.locator('.tabs')).toBeVisible();

  // Opened again later: it asks right away.
  await page.reload();
  await expect(page.locator('.tabs')).toBeVisible();

  // Locked on purpose: it waits for you.
  await settings(t.settings.lockNow);
  await expect(page.getByRole('heading', { name: t.pin.enter })).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator('.tabs')).toHaveCount(0);

  // You close the phone's fingerprint window, then try again.
  await page.evaluate(() => {
    const real = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = () => {
      navigator.credentials.get = real;
      return Promise.reject(new DOMException('closed', 'NotAllowedError'));
    };
  });
  await page.getByRole('button', { name: t.pin.fingerprint }).click();
  await expect(page.locator('.pin-text')).toHaveText(t.pin.fingerprintFailed);
  await page.getByRole('button', { name: t.pin.fingerprint }).click();
  await expect(page.locator('.tabs')).toBeVisible();
});

test('turned on and off in Settings', async ({ page }) => {
  const kept = await sensor(page);
  await openSample(page);
  const { settings, said, closed, weekly, tab } = hands(page, t);
  const toggle = page.getByRole('switch', { name: t.settings.fingerprint });
  await settings();
  await toggle.click();
  await typePin(page, '111222');
  await expect(page.locator('dialog .pin-text')).toHaveText(t.pin.wrongPlain);
  await typePin(page);
  await said(t.fingerprint.added);
  await closed();
  await expect(toggle).toBeChecked();
  expect(await kept()).toBe(1);
  await page.reload();
  await expect(page.locator('.tabs')).toBeVisible();
  await tab('home');
  await expect(weekly).toHaveText('$72');

  await settings();
  await page.evaluate(() => {
    const store = IDBObjectStore.prototype;
    const real = store.delete;
    store.delete = () => {
      store.delete = real;
      throw new DOMException('Disk trouble', 'UnknownError');
    };
  });
  await toggle.click();
  await said(t.go.failed);
  await expect(toggle).toBeChecked();
  await toggle.click();
  await said(t.fingerprint.removed);
  await expect(toggle).not.toBeChecked();
  await expect.poll(kept).toBe(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: t.pin.enter })).toBeVisible();
  await expect(page.getByRole('button', { name: t.pin.fingerprint })).toHaveCount(0);
  await typePin(page);
  await expect(page.locator('.tabs')).toBeVisible();
});

test('a phone whose sensor can’t keep a secret says so, and the PIN still works', async ({ page }) => {
  await sensor(page, { prf: false });
  await start(page);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.fingerprint.on }).click();
  await hands(page, t).said(t.fingerprint.notSupported);
  await page.getByRole('button', { name: t.setup.skip }).click();
  await page.getByRole('button', { name: t.setup.finish }).click();
  await page.reload();
  await typePin(page);
  await expect(page.locator('.tabs')).toBeVisible();
});
