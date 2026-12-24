import { test as base, expect, type FileChooser, type Locator, type Page } from '@playwright/test';
import { en } from '../../src/i18n/en';
import { fr } from '../../src/i18n/fr';
import type { Change } from '../../src/data/model';
import { backupFile, PASSWORD, TODAY } from './sample';

export { expect };
export const PIN = '274915';
export const words = { en, fr };

export interface Start {
  today?: string;
  lang?: 'en' | 'fr';
  theme?: 'dark' | 'light';
  /** Somewhere else than the usual test address. */
  url?: string;
}

/** Anything that went wrong in the page: a test should end with none. */
export const problemsOf = new WeakMap<Page, string[]>();

export const test = base.extend<{ clean: void }>({
  clean: [
    async ({ page }, use) => {
      await use();
      expect(problemsOf.get(page) ?? []).toEqual([]);
    },
    { auto: true },
  ],
});

export async function start(page: Page, { today = TODAY, lang = 'en', theme = 'dark', url = '/' }: Start = {}) {
  const problems: string[] = [];
  problemsOf.set(page, problems);
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  await page.clock.install({ time: new Date(`${today}T10:00:00`) });
  await page.addInitScript((prefs) => {
    if (!localStorage.getItem('vault-prefs')) localStorage.setItem('vault-prefs', prefs);
  }, JSON.stringify({ lang, theme }));
  await page.goto(url);
}

export const typePin = async (page: Page, pin = PIN) => {
  // The lock screen stays behind its own windows, so there can be two pads.
  await expect(page.locator('.pin').last()).toBeVisible();
  await page.keyboard.type(pin, { delay: 15 });
};

/** Types a new PIN twice, the way the app asks for it. */
export async function choosePin(page: Page, pin = PIN) {
  await typePin(page, pin);
  await expect(page.locator('.dots i.on')).toHaveCount(0);
  await page.keyboard.type(pin, { delay: 15 });
}

/** Picks files the way you do: the phone's own file window. */
export async function pick(page: Page, open: () => Promise<void>, files: Parameters<FileChooser['setFiles']>[0]) {
  // Getting there takes a few taps, each with its own time limit.
  const chooser = page.waitForEvent('filechooser', { timeout: 30_000 });
  await open();
  await (await chooser).setFiles(files);
}

/** Puts the app in the background, or brings it back, the way the phone does. */
export const background = (page: Page, hidden: boolean) =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden ? 'hidden' : 'visible');

/** Gets past the first start without typing anything. */
export async function openEmpty(page: Page, options: Start = {}) {
  const t = words[options.lang ?? 'en'];
  await start(page, options);
  await page.getByRole('button', { name: t.setup.begin }).click();
  await choosePin(page);
  await page.getByRole('button', { name: t.go.notNow }).click();
  await page.getByRole('button', { name: t.setup.skip }).click();
  await page.getByRole('button', { name: t.setup.finish }).click();
  await expect(page.locator('.tabs')).toBeVisible();
  return t;
}

/** Opens the app with three months of made-up money in it, through "I have a backup". */
export async function openSample(page: Page, options: Start & { records?: Change[] } = {}) {
  const t = words[options.lang ?? 'en'];
  await start(page, options);
  await page.getByRole('button', { name: t.setup.haveBackup }).click();
  await pick(page, () => page.getByRole('button', { name: t.restore.choose }).click(), await backupFile(options.records));
  await page.getByLabel(t.restore.password, { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: t.restore.open }).click();
  await page.getByRole('button', { name: t.go.next }).click();
  await choosePin(page);
  await expect(page.locator('.tabs')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('dialog')).toHaveCount(0);
  return t;
}

/** The moves you make all the time. */
export function hands(page: Page, t: typeof en) {
  const sheet = () => page.locator('dialog[open]').last();
  const tab = (name: 'home' | 'activity' | 'budgets' | 'bills') => page.getByRole('navigation').getByRole('button', { name: t.tabs[name], exact: true }).click();
  return {
    sheet,
    tab,
    /** The other ways to look at your bills. */
    async bills(view: 'calendar' | 'list' | 'debts') {
      await tab('bills');
      await page.getByRole('radio', { name: t.bills[view], exact: true }).click();
    },
    plus: () => page.getByRole('button', { name: t.tabs.add }).click(),
    row: (text: string | RegExp, inside: Locator = page.locator('main')) => inside.locator('.row').filter({ hasText: text }).first(),
    async settings(row?: string) {
      await tab('home');
      await page.getByRole('button', { name: t.home.settings }).click();
      if (row) await page.locator('main .row').filter({ hasText: row }).first().click();
    },
    button: (name: string | RegExp) => sheet().getByRole('button', { name, exact: typeof name === 'string' }),
    said: (text: string | RegExp) => expect(page.locator('.toast')).toContainText(text),
    undo: () => page.locator('.toast').getByRole('button', { name: t.go.undo }).click(),
    closed: () => expect(page.locator('dialog')).toHaveCount(0),
    async close() {
      await sheet().getByRole('button', { name: t.go.close }).click();
      await expect(page.locator('dialog')).toHaveCount(0);
    },
    /** The weekly number, without waiting for it to count up. */
    weekly: page.locator('.hero-number .sr'),
    async lockAndOpen(pin = PIN) {
      await this.settings(t.settings.lockNow);
      await typePin(page, pin);
      await expect(page.locator('.tabs')).toBeVisible({ timeout: 20_000 });
    },
  };
}
