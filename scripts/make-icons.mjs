// Draws the app icons. Run with `npm run icons` after changing the drawing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const root = join(import.meta.dirname, '..', 'public');
const C = 256;

const bolts = (from, to, width) =>
  [45, 135, 225, 315]
    .map((degrees) => {
      const a = (degrees * Math.PI) / 180;
      const at = (r) => `${(C + r * Math.sin(a)).toFixed(1)} ${(C - r * Math.cos(a)).toFixed(1)}`;
      return `<path d="M${at(from)}L${at(to)}" stroke-width="${width}"/>`;
    })
    .join('');

/** A vault door: a wheel with four bolts around a V. `scale` shrinks the drawing, for icons the phone crops. */
const drawing = ({ color, scale = 1 }) => `
  <g transform="translate(${C} ${C}) scale(${scale}) translate(${-C} ${-C})" fill="none" stroke="${color}" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="${C}" cy="${C}" r="134" stroke-width="25"/>
    ${bolts(146, 182, 34)}
    <path d="M207 203 256 309 305 203" stroke-width="37"/>
  </g>`;

const defs = `
  <defs>
    <radialGradient id="night" cx="26%" cy="12%" r="112%">
      <stop offset="0" stop-color="#5a35a8"/><stop offset=".42" stop-color="#2a1660"/><stop offset="1" stop-color="#0d0720"/>
    </radialGradient>
    <linearGradient id="gold" x1="112" y1="80" x2="400" y2="440" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#fdebb8"/><stop offset=".5" stop-color="#e9bf63"/><stop offset="1" stop-color="#c88d22"/>
    </linearGradient>
  </defs>`;
const svg = (inside) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}${inside}</svg>`;

const rounded = svg(`<rect width="512" height="512" rx="118" fill="url(#night)"/>${drawing({ color: 'url(#gold)' })}`);
const square = (scale) => svg(`<rect width="512" height="512" fill="url(#night)"/>${drawing({ color: 'url(#gold)', scale })}`);
const mono = svg(drawing({ color: '#fff', scale: 0.86 }));

mkdirSync(join(root, 'icons'), { recursive: true });
writeFileSync(join(root, 'favicon.svg'), rounded.replace(/\n\s*/g, ''));

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage({ deviceScaleFactor: 1 });
const shoot = async (source, size, path) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`);
  await page.screenshot({ path: join(root, path), omitBackground: true });
};
await shoot(rounded, 192, 'icons/icon-192.png');
await shoot(rounded, 512, 'icons/icon-512.png');
// Android crops these to its own shape: the drawing stays inside the middle 80%.
await shoot(square(0.9), 512, 'icons/maskable-512.png');
await shoot(mono, 512, 'icons/mono-512.png');
await shoot(square(0.94), 180, 'icons/apple-touch-icon.png');
await browser.close();
