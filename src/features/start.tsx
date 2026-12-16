import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName } from '../app/names';
import { useHoldLock } from '../app/vault';
import { addMonths, type ISODate } from '../core/dates';
import { type Cents, sum } from '../core/money';
import type { StartRow } from '../data/actions';
import { startWith } from '../data/actions';
import type { AccountType, BankId } from '../data/model';
import { Button, Disc } from '../ui/bits';
import { DateField, Fields, MoneyField } from '../ui/fields';
import { ACCOUNT_ICONS } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';

const USUAL: readonly { bank: BankId; type: AccountType }[] = [
  { bank: 'scotia', type: 'chequing' },
  { bank: 'scotia', type: 'card' },
  { bank: 'bmo', type: 'chequing' },
  { bank: 'bmo', type: 'card' },
  { bank: 'wealthsimple', type: 'tfsa' },
  { bank: 'other', type: 'cash' },
];

/** What you have right now, typed by hand. Empty lines are left out. */
export function useMoneyForm(today: ISODate) {
  const [cents, setCents] = useState<Record<number, Cents | null>>({});
  const [payments, setPayments] = useState<Record<number, { cents: Cents | null; next: ISODate }>>({});
  const firstOfNext = `${addMonths(today, 1).slice(0, 7)}-01`;
  const paymentOf = (i: number) => payments[i] ?? { cents: null, next: firstOfNext };

  const rows = USUAL.flatMap((usual, i): StartRow[] => {
    const typed = cents[i];
    if (typed === null || typed === undefined) return [];
    const { cents: payment, next } = paymentOf(i);
    return [{ ...usual, cents: usual.type === 'card' ? -Math.abs(typed) : typed, ...(payment && { payment, next }) }];
  });
  return {
    rows,
    total: sum(rows.map((row) => row.cents)),
    fields: <MoneyFields {...{ today, cents, paymentOf }} onCents={(i, value) => setCents({ ...cents, [i]: value })} onPayment={(i, patch) => setPayments({ ...payments, [i]: { ...paymentOf(i), ...patch } })} />,
  };
}

interface FieldsProps {
  today: ISODate;
  cents: Record<number, Cents | null>;
  paymentOf: (i: number) => { cents: Cents | null; next: ISODate };
  onCents: (i: number, value: Cents | null) => void;
  onPayment: (i: number, patch: { cents?: Cents | null; next?: ISODate }) => void;
}

function MoneyFields({ today, cents, paymentOf, onCents, onPayment }: FieldsProps) {
  const { t } = useLang();
  return (
    <Fields>
      {USUAL.map(({ bank, type }, i) => {
        const Icon = ACCOUNT_ICONS[type];
        const card = type === 'card';
        return (
          <div key={i} className="money-row">
            <MoneyField
              icon={<Disc icon={Icon} />}
              label={accountName({ name: '', bank, type }, t)}
              hint={card && t.setup.owedHint}
              value={cents[i] ?? null}
              onChange={(value) => onCents(i, value)}
              signed={!card && type !== 'cash' && type !== 'tfsa' && !!cents[i] && t.balances.overdrawn}
            />
            {card && !!cents[i] && (
              <div className="nested">
                <MoneyField label={t.setup.cardPay} value={paymentOf(i).cents} onChange={(value) => onPayment(i, { cents: value })} />
                <DateField label={t.setup.cardPayDay} value={paymentOf(i).next} min={today} onChange={(next) => onPayment(i, { next })} />
              </div>
            )}
          </div>
        );
      })}
    </Fields>
  );
}

/** The same form, for when you skipped it during setup. */
export function StartSheet({ onClose }: { onClose: () => void }) {
  const { today } = useApp();
  const { t } = useLang();
  useHoldLock();
  const { rows, fields } = useMoneyForm(today);
  return (
    <Sheet title={t.setup.moneyTitle} onClose={onClose} tall footer={<SaveStart rows={rows} />}>
      <p className="mute">{t.setup.moneyText}</p>
      {fields}
    </Sheet>
  );
}

function SaveStart({ rows }: { rows: StartRow[] }) {
  const { act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button disabled={!rows.length} onClick={() => void act((data) => startWith(data, rows, now())).then((saved) => saved && close())}>
      {t.setup.finish}
    </Button>
  );
}
