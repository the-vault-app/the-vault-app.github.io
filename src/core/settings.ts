import type { Settings } from '../data/model';
import { addDays, FRIDAY, type ISODate, weekStartOf } from './dates';

/** Until you pick another date. The week you start in is the first one. */
const FIRST_WEEKS = 12;

export const freshSettings = (today: ISODate, createdAt = 0): Settings => ({
  id: 'settings',
  mode: 'savings',
  modeSince: today,
  target: addDays(weekStartOf(today), FIRST_WEEKS * 7 - 1),
  weeklySavings: 0,
  cushion: 0,
  weekStartsOn: FRIDAY,
  snoozed: {},
  createdAt,
});
