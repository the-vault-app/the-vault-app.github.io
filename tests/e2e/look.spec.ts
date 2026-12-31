import type { Page } from '@playwright/test';
import { expect, hands, openSample, pick, test } from './app';
import { put } from '../../src/data/model';
import { goal, sample } from './sample';

interface Words {
  text: string;
  color: [number, number, number, number];
  needed: number;
  box: [x: number, y: number, w: number, h: number];
}

/** Every piece of text that can be seen right now, with its colour and how strong its contrast must be. */
const wordsOn = (page: Page) =>
  page.evaluate((): Words[] => {
    const found: Words[] = [];
    const root = document.querySelector('dialog[open]:last-of-type') ?? document.body;
    // Lists slide under the floating bar and its shadow. What's under there isn't being read.
    const floating = [...document.querySelectorAll('.tabs, .plus, .toast')].map((element) => ({ element, box: element.getBoundingClientRect() }));
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent!.trim();
      const element = node.parentElement!;
      if (!text || element.closest('.sr, [aria-hidden=true], :disabled, option, script, style')) continue;
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden') continue;
      const parts = /rgba?\(([^)]+)\)/.exec(style.color)?.[1]?.split(/[ ,/]+/).map(Number) ?? (/color\(srgb ([^)]+)\)/.exec(style.color)?.[1]?.split(/[ /]+/).map((part, i) => (i < 3 ? Number(part) * 255 : Number(part))) ?? [255, 0, 255]);
      let opacity = parts[3] ?? 1;
      for (let up: Element | null = element; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      let [left, top, right, bottom] = [0, 0, innerWidth, innerHeight];
      for (let up: Element | null = element; up; up = up.parentElement) {
        if (getComputedStyle(up).overflow === 'visible') continue;
        const clip = up.getBoundingClientRect();
        [left, top, right, bottom] = [Math.max(left, clip.left), Math.max(top, clip.top), Math.min(right, clip.right), Math.min(bottom, clip.bottom)];
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width < 2 || rect.height < 2 || rect.left < left || rect.right > right || rect.top < top || rect.bottom > bottom) continue;
        if (root === document.body && floating.some(({ element: bar, box }) => !bar.contains(element) && rect.bottom > box.top - 44 && rect.top < box.bottom + 60)) continue;
        found.push({ text: text.slice(0, 40), color: [parts[0]!, parts[1]!, parts[2]!, opacity], needed: large ? 3 : 4.5, box: [rect.left, rect.top, rect.width, rect.height] });
      }
    }
    return found;
  });

/** Compares each word with the real pixels behind it, gradients and glass included. */
async function hardToRead(page: Page, lab: Page): Promise<string[]> {
  const words = await wordsOn(page);
  expect(words.length).toBeGreaterThan(2);
  await page.evaluate(() => {
    const hide = new CSSStyleSheet();
    hide.replaceSync('* { color: transparent !important; caret-color: transparent !important; transition: none !important } svg, input::placeholder { opacity: 0 !important }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, hide];
  });
  const picture = (await page.screenshot({ animations: 'disabled' })).toString('base64');
  await page.evaluate(() => void (document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)));
  return lab.evaluate(
    async ([base64, list]) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const pen = canvas.getContext('2d', { willReadFrequently: true })!;
      pen.drawImage(image, 0, 0);
      const light = (rgb: number[]) => {
        const [r, g, b] = rgb.map((value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const weak: string[] = [];
      for (const { text, color, needed, box } of list) {
        const [x, y, w, h] = box.map(Math.round) as [number, number, number, number];
        const pixels = pen.getImageData(x, y, Math.max(1, w), Math.max(1, h)).data;
        let worst = 21;
        for (let i = 0; i < pixels.length; i += 4 * 7) {
          const behind = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
          const shown = behind.map((value, channel) => value + (color[channel]! - value) * color[3]);
          const [a, b] = [light(shown), light(behind)];
          worst = Math.min(worst, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
        }
        if (worst < needed) weak.push(`${worst.toFixed(2)} of ${needed}: ${text}`);
      }
      return [...new Set(weak)];
    },
    [picture, words] as const,
  );
}

/** Buttons and fields a thumb could miss. */
const tooSmall = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('dialog[open]:last-of-type') ?? document.body;
    return [...root.querySelectorAll<HTMLElement>('button, select, input, [role=switch], [role=radio]')].flatMap((element) => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height || element.closest('[hidden]')) return [];
      // A field's whole row answers to a tap.
      const row = element.closest('label')?.getBoundingClientRect();
      const after = getComputedStyle(element, '::after');
      const grown = after.content !== 'none' && after.position === 'absolute' ? { width: parseFloat(after.width), height: parseFloat(after.height) } : { width: 0, height: 0 };
      const wide = Math.max(width, row?.width ?? 0, grown.width);
      const high = Math.max(height, row?.height ?? 0, grown.height);
      return wide < 43.5 || high < 43.5 ? [`${Math.round(wide)}x${Math.round(high)} ${element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 30)}`] : [];
    });
  });

type Stops = (page: Page, t: Awaited<ReturnType<typeof openSample>>, look: (name: string) => Promise<void>) => Promise<void>;

/** In parts, so they can run side by side. */
const parts: Record<string, Stops> = {
  'every screen': async (page, t, look) => {
    const { tab, bills, settings } = hands(page, t);
    await look('home');
    for (const name of ['activity', 'budgets', 'bills'] as const) {
      await tab(name);
      await look(name);
    }
    await bills('list');
    await look('list of bills');
    await bills('debts');
    await look('debts');
    await settings();
    await look('settings');
    await settings(t.settings.lockNow);
    await look('lock');
  },
  'every sheet about a payment': async (page, t, look) => {
    const { tab, plus, close, button } = hands(page, t);
    await plus();
    await look('quick add');
    await close();
    await page.locator('.hero').click();
    await page.locator('button.step').click();
    await look('why');
    await close();
    await tab('bills');
    await page.locator('main .row').first().click();
    await look('bill');
    await button(t.bills.already).click();
    await look('bill paid');
    await close();
    await tab('activity');
    await page.locator('main .row').filter({ hasText: 'Épicerie Zed' }).first().click();
    await look('purchase');
  },
  'the debt planner': async (page, t, look) => {
    const { bills, row, close } = hands(page, t);
    await bills('debts');
    await row('Scotia credit card').click();
    await look('card');
    // Everything at once is too much for the week: the warning has to be readable too.
    await page.getByRole('slider').press('End');
    await look('all of it');
    await page.getByLabel(t.planner.amount).fill('20');
    await look('below the minimum');
    await close();
    await row('Piano loan').click();
    await page.getByLabel(t.cadence.monthly).fill('12');
    await look('loan');
  },
  'what the bank gives': async (page, t, look) => {
    const { settings, sheet, button, close, tab } = hands(page, t);
    await page.locator('.fresh-line').click();
    await look('how');
    await close();
    const add = (text: string) => pick(page, () => settings(t.settings.addStatement), { name: 'a-long-name-the-bank-made-up-2030-11-19.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
    await add('Date,Description,Debit,Credit,Balance\n2030-11-12,BOUTIQUE SUD,33.10,,900.00\n2030-11-08,DEPOT BIDULE,,14.05,933.10\n2030-11-06,FLEURS OUEST,21.15,,919.05\n');
    await look('which account');
    await button('Scotia chequing').click();
    await button(t.import.move).click();
    await look('nothing matches');
    await close();
    await add('Date,Description,Amount\n2030-11-19,RESTO SUD,24.10\n2030-11-18,CASSE-CROUTE ROND,7.00\n');
    await button('Scotia credit card').click();
    await look('which way');
    await button(t.import.paid).click();
    await expect(sheet()).toContainText('1 new');
    await look('new');
    await close();
    await tab('home');
  },
  'savings goals': async (page, t, look) => {
    const { tab, sheet, button } = hands(page, t);
    /** The one on top. The goal stays open under it. */
    const back = async () => {
      const open = await page.locator('dialog[open]').count();
      await button(t.go.close).click();
      await expect(page.locator('dialog[open]')).toHaveCount(open - 1);
    };
    await look('home with goals');
    await tab('budgets');
    await page.getByRole('radio', { name: t.goals.goals, exact: true }).click();
    await look('goals');
    await page.locator('.where').click();
    await sheet().locator('button.step').click();
    await look('where a week goes');
    await back();
    await page.locator('.goal').filter({ hasText: 'New PC' }).click();
    await button(t.goals.details).click();
    await look('goal');
    await button(t.goals.put).click();
    await sheet().getByLabel(t.goals.howMuch).fill('99999');
    await look('put money in');
    await back();
    await button(t.goals.bought).click();
    await look('bought');
    await back();
    await button(t.goals.remove).click();
    await look('delete');
    await back();
    await page.locator('.goal').filter({ hasText: 'Old bike' }).click();
    await look('goal that was bought');
  },
  'habits': async (page, t, look) => {
    const { tab, plus, close, button, row, settings } = hands(page, t);
    await look('home with a wish');
    await page.locator('.free').click();
    await look('no-spend days');
    await close();
    await plus();
    await page.keyboard.type('123.45');
    await look('quick add with an amount');
    await button(t.wishes.notNow).click();
    await look('a new wish');
    await close();
    await tab('budgets');
    await page.getByRole('radio', { name: t.wishes.wishes, exact: true }).click();
    await look('wishes');
    await row('Headphones').click();
    await look('a wish');
    await close();
    await row('Desk chair').click();
    await look('a wish that costs too much');
    await close();
    for (const name of [t.worth.title, t.alerts.title]) {
      await settings(name);
      await look(name);
      await close();
    }
  },
  'every sheet in the settings': async (page, t, look) => {
    const { settings, close } = hands(page, t);
    for (const row of [t.settings.plan, t.settings.checkBalances, 'Scotia credit card', t.settings.addLoan, t.settings.makeBackup, t.settings.history]) {
      await settings(row);
      await look(row);
      await close();
    }
  },
};

for (const theme of ['dark', 'light'] as const) for (const [part, stops] of Object.entries(parts)) {
  test(`${part} is easy to read and to tap, ${theme}`, async ({ page, context }) => {
    const goals = [
      goal(),
      goal({ id: 'tires', name: 'Winter tires', icon: 'snow', by: '2030-11-10', weekly: undefined }),
      goal({ id: 'bike', name: 'Old bike', target: 5000, saved: 6000, bought: '2030-11-16' }),
      put('transaction', { id: 'bike-line', accountId: 'chq', date: '2030-11-16', cents: -5000, kind: 'expense', name: 'Vélo Zed', merchant: 'velo zed', categoryId: 'fun', categoryBy: 'you', source: 'quick', goal: { parts: [{ id: 'bike', cents: 5000 }] }, createdAt: Date.parse('2030-11-16T12:00:00') }),
    ];
    const day = (date: string) => Date.parse(`${date}T12:00:00`);
    const habits = [
      ...sample().map((change) => (change.kind === 'settings' && change.value ? put('settings', { ...change.value, noSpend: { categories: ['eating', 'fun', 'shopping', 'alcohol'] } }) : change)),
      put('wish', { id: 'w1', name: 'Headphones', cents: 4000, decideAt: day('2030-11-18'), createdAt: day('2030-11-16') }),
      put('wish', { id: 'w2', name: 'Desk chair', cents: 14000, decideAt: day('2030-11-20'), createdAt: day('2030-11-18') }),
      put('wish', { id: 'w3', name: 'Lamp', cents: 6100, decideAt: 1, createdAt: 0, outcome: 'skipped', decidedAt: day('2030-10-10') }),
    ];
    const t = await openSample(page, { theme, records: part === 'savings goals' ? [...sample(), ...goals] : part === 'habits' ? habits : undefined });
    const { sheet } = hands(page, t);
    // Colours that are still fading in can't be measured.
    await page.evaluate(() => {
      const still = new CSSStyleSheet();
      still.replaceSync('*, *::before, *::after, *::backdrop { transition: none !important }');
      document.adoptedStyleSheets = [still];
    });
    const lab = await context.newPage();
    // A page behind another one doesn't move: its sheets would never slide in.
    await page.bringToFront();
    const weak: Record<string, string[]> = {};
    const small: Record<string, string[]> = {};
    const look = async (name: string) => {
      await page.waitForTimeout(700);
      const body = sheet().locator('.sheet-body');
      const inSheet = (await page.locator('dialog[open]').count()) > 0;
      for (let step = 0; step < 6; step++) {
        const found = await hardToRead(page, lab);
        if (found.length) {
          weak[`${name} ${step}`] = found;
          await page.screenshot({ path: test.info().outputPath(`${name} ${step}.png`) });
        }
        const more = inSheet
          ? await body.evaluate((el) => { const before = el.scrollTop; el.scrollTop += el.clientHeight * 0.8; return el.scrollTop > before + 1; })
          : await page.evaluate(() => { const before = scrollY; scrollTo({ top: before + innerHeight * 0.75, behavior: 'instant' }); return scrollY > before + 1; });
        if (!more) break;
      }
      const missed = await tooSmall(page);
      if (missed.length) small[name] = [...new Set(missed)];
    };
    await stops(page, t, look);
    expect.soft(weak).toEqual({});
    expect.soft(small).toEqual({});
  });
}
