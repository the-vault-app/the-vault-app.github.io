import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, repeatName } from '../app/names';
import { useHoldLock } from '../app/vault';
import { diffDays } from '../core/dates';
import type { Cents } from '../core/money';
import type { AccountView } from '../core/summary';
import { expectedBalance, guessPending, setBalances } from '../data/actions';
import type { Id } from '../data/model';
import { Button, Disc, Section, SwitchRow, Tile } from '../ui/bits';
import { Fields, MoneyField } from '../ui/fields';
import { ACCOUNT_ICONS } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';

/** Bills from the last few days are the ones a bank may not show yet. */
const RECENT = 3;

const isDebt = ({ account }: AccountView) => account.type === 'card' || account.type === 'loan';

export function BalancesSheet({ onClose }: { onClose: () => void }) {
  const { data, summary, today } = useApp();
  const { t, money, near } = useLang();
  const [typed, setTyped] = useState<Record<Id, Cents | null>>({});
  const [notOut, setNotOut] = useState<Record<string, boolean>>({});
  // You have to look at your bank apps for this one.
  useHoldLock();

  const billsOf = ({ account }: AccountView) =>
    account.spendable
      ? summary.unproven
          .filter(({ accountId, key, due }) => accountId === account.id && (diffDays(due, today) <= RECENT || account.pending?.includes(key)))
          .map((bill) => ({ ...bill, name: repeatName(bill.repeat, data, t) }))
      : [];
  const rows = summary.accounts.map((view) => {
    const bills = billsOf(view);
    const cents = typed[view.account.id];
    // More money than expected: the missing bill probably hasn't gone out.
    const guess =
      cents === undefined ? bills.filter(({ late }) => late).map(({ key }) => key) : cents === null ? [] : guessPending(cents - expectedBalance(view, summary.unproven, []), bills);
    const pending = bills.filter(({ key }) => notOut[key] ?? guess.includes(key)).map(({ key }) => key);
    const moved = bills.some(({ key, late }) => pending.includes(key) !== late);
    return { view, bills, pending, moved, cents: cents === undefined ? expectedBalance(view, summary.unproven, pending) : cents };
  });
  const bills = rows.flatMap((row) => row.bills.map((bill) => ({ ...bill, pending: row.pending.includes(bill.key) })));
  const changed = rows.some(({ view, cents, moved }) => cents !== view.balance || moved);
  const entries = rows.flatMap(({ view, cents, pending }) => (cents === null ? [] : [{ accountId: view.account.id, cents, pending }]));

  return (
    <Sheet title={t.balances.title} onClose={onClose} footer={<SaveBalances entries={entries} changed={changed} />}>
      <p className="mute">{t.balances.text}</p>
      <Fields>
        {rows.map(({ view, cents }) => {
          const { account } = view;
          const debt = isDebt(view);
          const shown = cents === null ? null : debt ? -cents : cents;
          return (
            <MoneyField
              key={account.id}
              icon={<Disc icon={ACCOUNT_ICONS[account.type]} />}
              label={accountName(account, t)}
              hint={debt ? t.balances.owe : t.account.asOf(near(account.balanceDate, today, 'on'))}
              value={shown}
              onChange={(value) => setTyped({ ...typed, [account.id]: value === null ? null : debt ? -value || 0 : value })}
              signed={(account.type === 'chequing' || account.type === 'savings') && t.balances.overdrawn}
            />
          );
        })}
      </Fields>
      {bills.length > 0 && (
        <Section title={t.balances.out}>
          <Tile flat className="rows">
            {bills.map(({ key, name, cents, due, pending }) => (
              <SwitchRow key={key} title={t.home.billOn(name, near(due, today))} sub={money(cents)} on={!pending} onChange={(out) => setNotOut({ ...notOut, [key]: !out })} />
            ))}
          </Tile>
        </Section>
      )}
      <p className="note">{t.balances.gap}</p>
    </Sheet>
  );
}

function SaveBalances({ entries, changed }: { entries: { accountId: Id; cents: Cents; pending: string[] }[]; changed: boolean }) {
  const { act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button disabled={!entries.length} onClick={() => void act((data) => setBalances(data, entries, now()), t.balances.saved).then((saved) => saved && close())}>
      {changed ? t.balances.save : t.balances.allGood}
    </Button>
  );
}
