import { type Alert, type AlertKind, forgotten, saidOn } from '../core/alerts';
import { addDays, type ISODate } from '../core/dates';
import { freshSettings } from '../core/settings';
import { summarize } from '../core/summary';
import { changeSettings, editRepeat, type Moment } from './actions';
import { chain, type Change, type Id, put, type VaultData } from './model';

/** What you answer to the cards about your habits. */

/** Days you said had nothing are kept as long as a run can be. */
const QUIET_DAYS = 400;

/** The categories to go without, or nothing to stop following them. */
export function setNoSpend(data: VaultData, categories: readonly Id[] | null, today: ISODate): Change[] {
  const { noSpend } = data.settings.get('settings') ?? freshSettings(today);
  return changeSettings(data, { noSpend: categories?.length ? { ...noSpend, categories } : undefined }, today);
}

/** "Nothing that day", for one the bank hasn't told about yet. */
export function quietDay(data: VaultData, day: ISODate, today: ISODate): Change[] {
  const { noSpend } = data.settings.get('settings') ?? freshSettings(today);
  if (!noSpend || day >= today) return [];
  const quiet = [...new Set([...(noSpend.quiet ?? []), day])].filter((date) => date >= addDays(today, -QUIET_DAYS)).sort();
  return changeSettings(data, { noSpend: { ...noSpend, quiet } }, today);
}

function remember(data: VaultData, key: string, day: ISODate, today: ISODate): Change[] {
  const { said = {} } = data.settings.get('settings') ?? freshSettings(today);
  const kept = Object.entries(said).filter(([old, when]) => !forgotten(old, when, today));
  return changeSettings(data, { said: { ...Object.fromEntries(kept), [key]: day } }, today);
}

export const saidAlert = (data: VaultData, alert: Alert, today: ISODate): Change[] => remember(data, alert.key, saidOn(alert, today), today);

export function switchAlert(data: VaultData, kind: AlertKind, on: boolean, today: ISODate): Change[] {
  const { alertsOff = [] } = data.settings.get('settings') ?? freshSettings(today);
  const others = alertsOff.filter((one) => one !== kind);
  return changeSettings(data, { alertsOff: on ? others : [...others, kind] }, today);
}

/** Two at the same price in this shop are fine from now on. */
export const bothMine = (data: VaultData, merchant: string, today: ISODate): Change[] => remember(data, `mine|${merchant}`, today, today);

/** A new best without spending, told once. */
export const saidBest = (data: VaultData, since: ISODate, today: ISODate): Change[] => remember(data, 'best', since, today);

/** The bill stays at its new amount, or goes back to the usual one. */
export function billChanged(data: VaultData, alert: Extract<Alert, { kind: 'raised' }>, stays: boolean, moment: Moment): Change[] {
  const cents = stays ? alert.cents : alert.was;
  const next = summarize(data, moment.today).repeats.find(({ repeat }) => repeat.id === alert.repeat.id)?.cents;
  return chain(
    data,
    (d) => saidAlert(d, alert, moment.today),
    (d) => {
      const bill = d.recurring.get(alert.repeat.id);
      if (!bill || next === undefined || next === cents) return [];
      // Payments seen after `setOn` change the amount by themselves. This one shouldn't.
      return bill.cents === cents ? [put('recurring', { ...bill, setOn: moment.today })] : editRepeat(d, bill.id, { cents }, moment);
    },
  );
}
