import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, goalName, repeatName } from '../app/names';
import { addMonths, type ISODate } from '../core/dates';
import { type Cents, sum } from '../core/money';
import type { Cadence } from '../core/schedule';
import { addAccount, addLoan, deleteAccount, editAccount, planCardPayment } from '../data/actions';
import { type AccountType, type BankId, chain, type Id, type VaultData } from '../data/model';
import { Button, Disc, Row, SwitchRow, Tile } from '../ui/bits';
import { DateField, Fields, MoneyField, NumberField, SelectField, TextField } from '../ui/fields';
import { ACCOUNT_ICONS } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';
import { usePayers } from './repeats';

const TYPES: readonly AccountType[] = ['chequing', 'savings', 'card', 'cash', 'tfsa'];
const BANKS: readonly BankId[] = ['scotia', 'bmo', 'wealthsimple', 'other'];
const isDebt = (type: AccountType) => type === 'card' || type === 'loan';

export function AccountSheet({ id, onClose }: { id?: Id | undefined; onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={id ? t.account.title : t.account.add} onClose={onClose}>
      {id ? <EditAccount id={id} /> : <NewAccount />}
    </Sheet>
  );
}

function NewAccount() {
  const { today, act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const [bank, setBank] = useState<BankId>('scotia');
  const [type, setType] = useState<AccountType>('chequing');
  const [name, setName] = useState('');
  const [cents, setCents] = useState<Cents | null>(null);
  const [payment, setPayment] = useState<Cents | null>(null);
  const [next, setNext] = useState<ISODate>(`${addMonths(today, 1).slice(0, 7)}-01`);
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    if (cents === null) return;
    const work = (data: VaultData) => {
      const added = addAccount(data, { bank: type === 'cash' ? 'other' : bank, type, cents: isDebt(type) ? -Math.abs(cents) : cents, name: name.trim() }, now());
      if (type !== 'card' || !payment) return added;
      return chain(data, () => added, (after) => planCardPayment(after, added[0]!.id, { cents: payment, next }, now()));
    };
    void act(work, t.account.saved).then((saved) => saved && close());
  };

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Fields>
        <SelectField label={t.account.type} value={type} options={TYPES.map((value) => ({ value, label: t.types[value] }))} onChange={setType} />
        {type !== 'cash' && <SelectField label={t.account.bank} value={bank} options={BANKS.map((value) => ({ value, label: t.banks[value] }))} onChange={setBank} />}
        <TextField label={t.account.name} value={name} onChange={setName} placeholder={accountName({ name: '', bank: type === 'cash' ? 'other' : bank, type }, t)} maxLength={30} />
        <MoneyField
          label={isDebt(type) ? t.account.owed : t.account.balance}
          value={cents}
          onChange={setCents}
          error={tried && cents === null ? (isDebt(type) ? t.account.needOwed : t.account.needBalance) : null}
          signed={(type === 'chequing' || type === 'savings') && t.balances.overdrawn}
        />
        {type === 'card' && !!cents && (
          <>
            <MoneyField label={t.setup.cardPay} value={payment} onChange={setPayment} />
            <DateField label={t.setup.cardPayDay} value={next} min={today} onChange={setNext} />
          </>
        )}
      </Fields>
      <Button type="submit">{t.go.save}</Button>
    </form>
  );
}

function EditAccount({ id }: { id: Id }) {
  const { data, summary, today, act, open } = useApp();
  const { t, money, near } = useLang();
  const close = useClose();
  const [last] = useState(() => data.account.get(id));
  const account = data.account.get(id) ?? last;
  const [name, setName] = useState(account?.name ?? '');
  const [apr, setApr] = useState(account?.apr ?? null);
  const [removing, setRemoving] = useState(false);
  if (!account) return null;

  const view = summary.accounts.find((other) => other.account.id === id);
  const debt = isDebt(account.type);
  const balance = view?.balance ?? account.balance;
  const bill = summary.repeats.find(({ repeat }) => repeat.debtId === id);
  const canSpend = account.type === 'chequing' || account.type === 'savings' || account.type === 'cash';
  const kept = summary.goals.filter(({ goal, holds }) => goal.accountId === id && holds > 0);
  const remove = (goals: 'keep' | 'empty') => {
    void act((current) => deleteAccount(current, id, { goals, today }), t.account.removed);
    close();
  };
  const edit = (patch: Parameters<typeof editAccount>[2]) => void act((current) => editAccount(current, id, patch));

  return (
    <>
      <Tile className="rows">
        <Row
          icon={<Disc icon={ACCOUNT_ICONS[account.type]} tone="gold" />}
          title={accountName(account, t)}
          sub={
            <>
              {account.last4 && (
                <>
                  {t.account.last4(account.last4)}
                  <br />
                </>
              )}
              {t.account.asOf(near(account.balanceDate, today, 'on'))}
            </>
          }
          value={money(debt ? -balance : balance)}
          valueSub={debt && t.balances.owe}
          onClick={() => open({ sheet: 'balances' })}
          chevron
        />
      </Tile>
      <Fields>
        <TextField label={t.account.name} value={name} onChange={setName} onBlur={() => name.trim() !== account.name && edit({ name: name.trim() })} placeholder={accountName({ ...account, name: '' }, t)} maxLength={30} />
        {debt && <NumberField label={t.account.apr} unit="%" value={apr} onChange={setApr} onBlur={() => apr !== (account.apr ?? null) && edit({ apr: apr ?? undefined })} />}
      </Fields>
      {canSpend && (
        <Tile className="rows">
          <SwitchRow title={t.account.counts} sub={t.account.countsText} on={account.spendable} onChange={(spendable) => edit({ spendable })} />
        </Tile>
      )}
      {debt && (
        <Tile className="rows">
          <Row
            title={bill && account.type === 'loan' ? repeatName(bill.repeat, data, t) : t.account.payment}
            sub={
              bill && (
                <>
                  {t.cadence[bill.repeat.cadence]}
                  <br />
                  {bill.next ? t.repeats.next(near(bill.next, today, 'on')) : t.repeats.paidOff}
                </>
              )
            }
            value={bill ? money(bill.cents) : <span className="soft">{t.account.noPayment}</span>}
            chevron
            onClick={() => {
              if (account.type === 'card') open({ sheet: 'debt', id });
              else if (bill) open({ sheet: 'repeat', id: bill.repeat.id });
              else open({ sheet: 'repeat', draft: { name: accountName(account, t), categoryId: 'debt', debtId: id } });
            }}
          />
        </Tile>
      )}
      {removing ? (
        <div className="stack">
          <p className="note alert">{t.account.removeText}</p>
          {kept.length ? (
            <>
              <p className="note">{t.goals.accountKeeps(money(sum(kept.map(({ holds }) => holds))), kept.map(({ goal }) => goalName(goal, t)).join(', '))}</p>
              <Button kind="danger" onClick={() => remove('keep')}>
                {t.goals.accountKeep}
              </Button>
              <Button kind="danger" onClick={() => remove('empty')}>
                {t.goals.accountEmpty}
              </Button>
            </>
          ) : (
            <Button kind="danger" onClick={() => remove('keep')}>
              {t.account.remove}
            </Button>
          )}
          <Button kind="plain" onClick={() => setRemoving(false)}>
            {t.go.cancel}
          </Button>
        </div>
      ) : (
        <Button kind="danger" onClick={() => setRemoving(true)}>
          {t.account.remove}
        </Button>
      )}
    </>
  );
}

const LOAN_CADENCES: readonly Cadence[] = ['weekly', 'biweekly', 'fourweekly', 'monthly'];

export function LoanSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.account.newLoan} onClose={onClose}>
      <NewLoan />
    </Sheet>
  );
}

function NewLoan() {
  const { today, act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const payers = usePayers();
  const [name, setName] = useState('');
  const [bank, setBank] = useState<BankId>('bmo');
  const [owed, setOwed] = useState<Cents | null>(null);
  const [apr, setApr] = useState<number | null>(null);
  const [payment, setPayment] = useState<Cents | null>(null);
  const [cadence, setCadence] = useState<Cadence>('monthly');
  const [next, setNext] = useState<ISODate>(() => addMonths(today, 1));
  const [payFrom, setPayFrom] = useState<Id>('');
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    if (!name.trim() || !owed) return;
    const loan = { name: name.trim(), bank, owed: Math.abs(owed), apr: apr ?? undefined, payment: Math.abs(payment ?? 0), cadence, next, payFrom: payFrom || undefined };
    void act((data) => addLoan(data, loan, now()), t.account.saved).then((saved) => saved && close());
  };

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <p className="mute">{t.account.loanText}</p>
      <Fields>
        <TextField label={t.account.loanName} value={name} onChange={setName} error={tried && !name.trim() ? t.repeats.needName : null} maxLength={30} focus />
        <SelectField label={t.account.bank} value={bank} options={BANKS.map((value) => ({ value, label: t.banks[value] }))} onChange={setBank} />
        <MoneyField label={t.account.owed} value={owed} onChange={setOwed} error={tried && !owed ? t.account.needOwed : null} />
        <NumberField label={t.account.apr} unit="%" value={apr} onChange={setApr} />
      </Fields>
      <Fields>
        <MoneyField label={t.account.loanPayment} value={payment} onChange={setPayment} />
        <SelectField label={t.account.loanOften} value={cadence} options={LOAN_CADENCES.map((value) => ({ value, label: t.cadence[value] }))} onChange={setCadence} />
        <DateField label={t.account.loanNext} value={next} min={today} onChange={setNext} />
        <SelectField label={t.repeats.from} value={payFrom} options={payers} onChange={setPayFrom} />
      </Fields>
      <Button type="submit">{t.go.save}</Button>
    </form>
  );
}
