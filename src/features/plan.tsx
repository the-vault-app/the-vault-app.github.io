import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { addDays, diffDays, type ISODate, maxDate, weekStartOf } from '../core/dates';
import type { Cents } from '../core/money';
import type { Cadence } from '../core/schedule';
import { nextOccurrence } from '../core/schedule';
import { freshSettings } from '../core/settings';
import { summarize } from '../core/summary';
import { changeSettings, planPay } from '../data/actions';
import { applyChanges, type Settings, type VaultData } from '../data/model';
import { Button, CountUp, Segmented, Tile } from '../ui/bits';
import { DateField, Fields, MoneyField, SelectField, Stepper } from '../ui/fields';
import { Sheet, useClose } from '../ui/Sheet';

const LEAST = 4;
const MOST = 52;
const PAY_CADENCES: readonly Cadence[] = ['weekly', 'biweekly', 'fourweekly', 'monthly'];

/** The form behind the weekly number, with the result right there as you change things. */
export function usePlanForm(data: VaultData, today: ISODate, wanted?: Settings['mode']) {
  const { t, dollars, date } = useLang();
  const settings = data.settings.get('settings') ?? freshSettings(today);
  const weekStart = weekStartOf(today, settings.weekStartsOn);
  const lastPay = useMemo(() => [...data.transaction.values()].filter((tx) => tx.incomeType === 'pay' && tx.kind === 'income').sort((a, b) => (a.date < b.date ? 1 : -1))[0], [data]);

  const [mode, setMode] = useState(wanted ?? settings.mode);
  const [weeks, setWeeks] = useState(() => Math.min(MOST, Math.max(LEAST, Math.ceil((diffDays(weekStart, settings.target) + 1) / 7))));
  const [pay, setPay] = useState<Cents | null>(settings.pay?.cents ?? lastPay?.cents ?? null);
  const [cadence, setCadence] = useState<Cadence>(settings.pay?.cadence ?? 'weekly');
  const [anchor, setAnchor] = useState(() => nextOccurrence(settings.pay ?? { cadence: 'weekly', anchor: lastPay?.date ?? weekStart }, addDays(today, 1)));
  const [savings, setSavings] = useState<Cents | null>(settings.weeklySavings || null);
  const [cushion, setCushion] = useState<Cents | null>(settings.cushion || null);

  const target = addDays(weekStart, weeks * 7 - 1);
  const missing = mode === 'pay' && !(pay && pay > 0);
  const patch: Partial<Settings> = {
    mode,
    cushion: Math.max(0, cushion ?? 0),
    ...(mode === 'savings' ? { target } : { weeklySavings: Math.max(0, savings ?? 0), ...(pay && { pay: planPay(settings.pay, { cents: pay, cadence, next: anchor }, today) }) }),
  };
  const changes = (current: VaultData) => changeSettings(current, patch, today);
  const result = useMemo(() => (missing ? null : summarize(applyChanges(data, changes(data)), today).week.allowance), [data, today, missing, JSON.stringify(patch)]);

  const fields = (
    <>
      <Segmented
        label={t.plan.question}
        value={mode}
        options={[
          { value: 'savings', label: t.plan.no },
          { value: 'pay', label: t.plan.yes },
        ]}
        onChange={setMode}
      />
      <Fields>
        {mode === 'savings' ? (
          <Stepper label={t.plan.last} hint={t.home.until(date(target, 'year'))} value={weeks} min={LEAST} max={MOST} format={t.plan.weeks} less={t.plan.less} more={t.plan.more} onChange={setWeeks} />
        ) : (
          <>
            <MoneyField label={t.plan.pay} value={pay} onChange={setPay} />
            <SelectField label={t.plan.often} value={cadence} options={PAY_CADENCES.map((value) => ({ value, label: t.cadence[value] }))} onChange={setCadence} />
            <DateField label={t.plan.nextPay} value={anchor} min={today} onChange={(next) => setAnchor(maxDate(next, today))} />
            <MoneyField label={t.plan.savings} value={savings} onChange={setSavings} />
          </>
        )}
        <MoneyField label={t.plan.cushion} hint={t.plan.cushionText} value={cushion} onChange={setCushion} />
      </Fields>
      <Tile className="result" aria-live="polite">
        {result === null ? (
          <p className="mute">{t.plan.missing}</p>
        ) : (
          <>
            <p className="mid gold">
              <CountUp value={result} format={(value) => t.plan.result(dollars(value))} />
            </p>
            <p className="mute small">{t.plan.resultText}</p>
          </>
        )}
      </Tile>
    </>
  );
  return { fields, missing, changes };
}

export function PlanSheet({ mode, onClose }: { mode?: Settings['mode'] | undefined; onClose: () => void }) {
  const { data, today } = useApp();
  const { t } = useLang();
  const { fields, missing, changes } = usePlanForm(data, today, mode);
  return (
    <Sheet title={t.plan.title} onClose={onClose} footer={<SavePlan disabled={missing} changes={changes} />}>
      <p className="mute">{t.plan.question}</p>
      {fields}
    </Sheet>
  );
}

function SavePlan({ disabled, changes }: { disabled: boolean; changes: ReturnType<typeof usePlanForm>['changes'] }) {
  const { act } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button disabled={disabled} onClick={() => void act(changes, t.plan.saved).then((saved) => saved && close())}>
      {t.go.save}
    </Button>
  );
}
