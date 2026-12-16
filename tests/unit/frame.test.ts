import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createAutoLock } from '../../src/app/autolock';
import { CATEGORIES } from '../../src/core/categories';
import { en } from '../../src/i18n/en';
import { dateText, nearDay } from '../../src/i18n/format';
import { fr } from '../../src/i18n/fr';

describe('auto-lock', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());
  const start = (minutes: number) => {
    const lock = vi.fn();
    return { lock, auto: createAutoLock({ lock, minutes: () => minutes }) };
  };

  test('"right away" locks as soon as you leave', () => {
    const { lock, auto } = start(0);
    auto.left();
    expect(lock).toHaveBeenCalledOnce();
  });

  test('otherwise it locks after that long, also while you are away', () => {
    const { lock, auto } = start(1);
    auto.left();
    vi.advanceTimersByTime(59_000);
    expect(lock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(lock).toHaveBeenCalledOnce();
  });

  test('coming back in time keeps it open', () => {
    const { lock, auto } = start(1);
    auto.left();
    vi.advanceTimersByTime(30_000);
    auto.back();
    vi.advanceTimersByTime(600_000);
    expect(lock).not.toHaveBeenCalled();
  });

  test('a phone that slept through the timer locks on return', () => {
    const { lock, auto } = start(1);
    auto.left();
    vi.setSystemTime(1_000_000 + 3_600_000);
    auto.back();
    expect(lock).toHaveBeenCalledOnce();
  });

  test('"right away" also locks an app that opened behind your back', () => {
    const { lock, auto } = start(0);
    // You typed your PIN and left while it was being checked: nothing to lock yet.
    auto.left();
    expect(lock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000);
    auto.back();
    expect(lock).toHaveBeenCalledTimes(2);
  });

  test('choosing a PDF or checking the bank app does not lock, for five minutes', () => {
    const { lock, auto } = start(0);
    const release = auto.hold();
    auto.left();
    vi.advanceTimersByTime(299_000);
    expect(lock).not.toHaveBeenCalled();
    auto.back();
    release();
    release();
    auto.left();
    expect(lock).toHaveBeenCalledOnce();
  });

  test('held or not, it does lock in the end', () => {
    const { lock, auto } = start(0);
    auto.hold();
    auto.left();
    vi.advanceTimersByTime(300_000);
    expect(lock).toHaveBeenCalledOnce();
  });
});

describe('dates in words', () => {
  const plain = (text: string) => text.replaceAll('\u00a0', ' ');

  test('both languages', () => {
    expect(dateText('2030-11-04', 'en', 'full')).toBe('Monday, November 4');
    expect(dateText('2030-11-04', 'fr', 'full')).toBe('Lundi 4 novembre');
    // A short date never breaks over two lines.
    expect(dateText('2030-11-04', 'en', 'short')).toBe('Nov\u00a04');
    expect(dateText('2030-11-04', 'fr', 'short')).toBe('4\u00a0nov.');
    expect(dateText('2030-12-01', 'en', 'month')).toBe('December');
    expect(dateText('2030-12-01', 'fr', 'month')).toBe('Décembre');
    expect(dateText('2031-03-08', 'en', 'year')).toBe('Mar\u00a08,\u00a02031');
  });

  test('close days get their own word', () => {
    const near = (date: string, lang: 'en' | 'fr' = 'en') => plain(nearDay(date, '2030-11-04', lang));
    expect(near('2030-11-04')).toBe('today');
    expect(near('2030-11-05')).toBe('tomorrow');
    expect(near('2030-11-03')).toBe('yesterday');
    expect(near('2030-11-08')).toBe('Friday');
    expect(near('2030-11-11')).toBe('Nov 11');
    expect(near('2030-10-30')).toBe('Oct 30');
    expect(near('2031-01-05')).toBe('Jan 5');
    expect(near('2028-01-05')).toBe('Jan 5, 2028');
    expect(near('2030-11-05', 'fr')).toBe('demain');
    expect(near('2030-11-08', 'fr')).toBe('vendredi');
    expect(near('2030-11-15', 'fr')).toBe('15 nov.');
  });

  test('inside a sentence they get the right little word', () => {
    const say = (date: string, lang: 'en' | 'fr', form: 'on' | 'after') => plain(nearDay(date, '2030-11-04', lang, form));
    expect(say('2030-11-08', 'en', 'on')).toBe('on Friday');
    expect(say('2030-11-15', 'en', 'on')).toBe('on Nov 15');
    expect(say('2030-11-05', 'en', 'on')).toBe('tomorrow');
    expect(say('2030-11-15', 'en', 'after')).toBe('Nov 15');
    expect(say('2030-11-15', 'fr', 'on')).toBe('le 15 nov.');
    expect(say('2030-11-15', 'fr', 'after')).toBe('le 15 nov.');
    expect(say('2030-11-08', 'fr', 'on')).toBe('vendredi');
    expect(say('2030-11-03', 'fr', 'after')).toBe('hier');
  });
});

test('a French sentence that ends with a short month has one period', () => {
  const day = nearDay('2030-11-15', '2030-12-04', 'fr', 'on');
  expect(fr.nudge.sort('150,00 $', day)).toContain('nov. C’était');
  expect(fr.nudge.paydayText('640,00 $', day)).toMatch(/[^.]\.$/);
  expect(fr.nudge.sort('150,00 $', 'hier')).toContain('hier. C’était');
});

describe('both languages are complete', () => {
  const walk = (value: unknown, path = ''): string[] => (typeof value === 'object' && value ? Object.entries(value).flatMap(([key, inner]) => walk(inner, `${path}.${key}`)) : [`${path}:${typeof value}`]);
  test('the same entries, in the same form', () => expect(walk(fr).sort()).toEqual(walk(en).sort()));
  test('nothing left empty', () => {
    const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : typeof value === 'object' && value ? Object.values(value).flatMap(texts) : []);
    expect([...texts(en), ...texts(fr)].filter((text) => !text.trim())).toEqual([]);
  });
  test('every category has a name', () => {
    for (const { id } of CATEGORIES) expect([en.categories[id], fr.categories[id]].every(Boolean)).toBe(true);
  });
  test('French typography: space before : ; ? ! never breaks the line', () => {
    const texts = (value: unknown): string[] => (typeof value === 'string' ? [value] : typeof value === 'object' && value ? Object.values(value).flatMap(texts) : []);
    expect(texts(fr).filter((text) => / [:;?!»]|« /.test(text))).toEqual([]);
  });
});
