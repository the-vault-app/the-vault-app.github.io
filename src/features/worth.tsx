import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import type { Cents } from '../core/money';
import { perWeek } from '../core/schedule';
import { type Worth, worthOf } from '../core/worth';
import { changeSettings } from '../data/actions';
import { Button, SwitchRow, Tile } from '../ui/bits';
import { Fields, MoneyField, NumberField } from '../ui/fields';
import { Sheet, useClose } from '../ui/Sheet';

/** "4 h 15 min of work", or "45% of this week". */
export function useWorthText() {
  const { t } = useLang();
  return (worth: Worth | null): string | null => worth && ('minutes' in worth ? t.worth.work(t.worth.time(worth.minutes)) : t.worth.share(Math.round(worth.share * 100)));
}

/** The same, right from a price. */
export function useWorth() {
  const { summary } = useApp();
  const say = useWorthText();
  return (cents: Cents): string | null => say(worthOf(cents, summary));
}

const EXAMPLE = 5000;

export function WorthSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.worth.title} onClose={onClose}>
      <WorthForm />
    </Sheet>
  );
}

function WorthForm() {
  const { summary, today, act } = useApp();
  const { t, dollars } = useLang();
  const say = useWorthText();
  const close = useClose();
  const { settings } = summary;
  const planned = settings.pay && Math.round(perWeek(settings.pay.cents, settings.pay.cadence));
  const paid = settings.mode === 'pay' && planned;
  const [on, setOn] = useState(!settings.worthOff);
  const [hours, setHours] = useState<number | null>(settings.hoursAWeek ?? null);
  const [pay, setPay] = useState<Cents | null>(settings.workPay ?? planned ?? null);
  const patch = { hoursAWeek: hours && hours > 0 ? Math.min(hours, 168) : undefined, workPay: paid ? settings.workPay : pay || undefined, worthOff: on ? undefined : (true as const) };
  const example = say(worthOf(EXAMPLE, { settings: { ...settings, ...patch, worthOff: undefined }, week: summary.week }));
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void act((data) => changeSettings(data, patch, today), t.tx.saved).then((saved) => saved && close());
      }}
    >
      <Tile className="rows">
        <SwitchRow title={t.worth.show} sub={t.worth.showText} on={on} onChange={setOn} />
      </Tile>
      {on && (
        <>
          <Fields>
            <NumberField label={t.worth.hours} unit={t.worth.unit} value={hours} onChange={setHours} />
            {!paid && <MoneyField label={t.worth.pay} hint={t.worth.payHint} value={pay} onChange={setPay} />}
          </Fields>
          {paid ? <p className="note">{t.worth.fromPlan(dollars(paid))}</p> : !(patch.hoursAWeek && patch.workPay) && <p className="note">{t.worth.without}</p>}
          {example && <p className="center">{t.worth.example(dollars(EXAMPLE), example)}</p>}
        </>
      )}
      <Button type="submit">{t.go.save}</Button>
    </form>
  );
}
