import type { Settings } from '../data/model';
import { addDays, FRIDAY, type ISODate } from './dates';

/** Twelve weeks, until you pick another date. */
export const FIRST_TARGET_WEEKS = 12;

export const freshSettings = (today: ISODate, createdAt = 0): Settings => ({
  id: 'settings',
  mode: 'savings',
  modeSince: today,
  target: addDays(today, FIRST_TARGET_WEEKS * 7 - 1),
  weeklySavings: 0,
  cushion: 0,
  weekStartsOn: FRIDAY,
  snoozed: {},
  createdAt,
});
