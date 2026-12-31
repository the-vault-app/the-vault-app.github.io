import { Repeat2 } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, goalName, repeatName, txName } from '../app/names';
import { fromBank } from '../core/balances';
import { isOperation } from '../core/merchants';
import { worthOfTx } from '../core/worth';
import { alwaysFor, deleteTransaction, editTransaction, type TransactionPatch } from '../data/actions';
import { unlinkGoal } from '../data/goals';
import type { Id, IncomeType, Transaction, TxKind } from '../data/model';
import { Button, Chip, cx, Disc, Row, Section, Segmented, SwitchRow, Tile } from '../ui/bits';
import { CategoryGrid } from '../ui/CategoryGrid';
import { DateField, Fields, MoneyField, SelectField, TextField } from '../ui/fields';
import { goalIcon } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';
import { txIcon } from './activity';
import { useWorthText } from './worth';

export function TxSheet({ id, onClose }: { id: Id; onClose: () => void }) {
  const { data, summary } = useApp();
  const { t } = useLang();
  const tx = summary.txs.find((other) => other.id === id);
  // Kept on screen while the sheet slides away after a delete.
  const [last, setLast] = useState(tx);
  if (tx && tx !== last) setLast(tx);
  const shown = tx ?? last;
  if (!shown) return null;
  return (
    <Sheet title={txName(shown, data, t)} onClose={onClose}>
      <Details tx={shown} />
    </Sheet>
  );
}

function Details({ tx }: { tx: Transaction }) {
  const { data, summary, today, act, open } = useApp();
  const { t, money, date } = useLang();
  const close = useClose();
  const name = txName(tx, data, t);
  const byHand = tx.source === 'quick' || tx.source === 'pay';
  const isGap = tx.source === 'adjustment';
  // Money for your goals, on its way in or out: it's nothing else.
  const isMove = !!tx.goal?.with;
  const canAlways = !isOperation(tx.merchant) && !byHand;
  const [always, setAlways] = useState(true);
  const [note, setNote] = useState(tx.note ?? '');

  const change = (patch: Pick<TransactionPatch, 'kind' | 'categoryId' | 'incomeType'>) =>
    void act((current) => (canAlways && always ? alwaysFor(current, tx.id, patch, Date.now()) : editTransaction(current, tx.id, patch)), t.tx.saved);
  const edit = (patch: TransactionPatch) => void act((current) => editTransaction(current, tx.id, patch));
  const saveNote = () => note.trim() !== (tx.note ?? '') && edit({ note: note.trim() || undefined });

  const kinds: { value: TxKind; label: string }[] =
    tx.cents < 0
      ? [
          { value: 'expense', label: t.kinds.expense },
          { value: 'transfer', label: t.kinds.transfer },
        ]
      : [
          { value: 'income', label: t.kinds.income },
          { value: 'expense', label: t.tx.refund },
          { value: 'transfer', label: t.kinds.transfer },
        ];
  const billId = summary.links.get(tx.id);
  const bill = billId && data.recurring.get(billId);
  const worth = useWorthText()(worthOfTx(tx, summary));
  const accounts = summary.accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => ({ value: account.id, label: accountName(account, t) }));

  return (
    <>
      <div className="tx-head">
        <Disc icon={txIcon(tx, data)} tone={tx.kind === 'income' ? 'gold' : undefined} />
        <p className={cx('mid num', tx.cents > 0 && tx.kind !== 'transfer' && 'gold')}>{money(tx.cents, { sign: tx.cents > 0 ? 'always' : 'auto' })}</p>
        <p className="mute small">
          {date(tx.date, 'full')}
          <br />
          {accountName(data.account.get(tx.accountId) ?? { name: '', bank: 'other', type: 'cash' }, t)}
          {worth && (
            <>
              <br />
              {worth}
            </>
          )}
        </p>
      </div>
      {isGap && <p className="note center">{t.tx.gapText}</p>}

      {tx.goal && <ForGoals tx={tx} />}
      {!isMove && (
        <Section title={t.tx.what}>
          <Segmented label={t.tx.what} value={tx.kind} options={kinds} onChange={(kind) => change({ kind })} />
          {tx.kind === 'transfer' && <p className="note">{t.tx.movedText}</p>}
          {tx.kind === 'income' && (
            <div className="chips">
              {(Object.keys(t.income) as IncomeType[]).map((incomeType) => (
                <Chip key={incomeType} on={!tx.unsure && tx.incomeType === incomeType} onClick={() => change({ kind: 'income', incomeType })}>
                  {t.income[incomeType]}
                </Chip>
              ))}
            </div>
          )}
          {tx.kind === 'expense' && <CategoryGrid value={tx.categoryId} onPick={(categoryId) => change({ categoryId })} />}
        </Section>
      )}
      {canAlways && !isMove && (
        <Tile className="rows">
          <SwitchRow title={t.tx.always(name)} sub={t.tx.alwaysText} on={always} onChange={setAlways} />
        </Tile>
      )}

      <Fields>
        {byHand && (
          <>
            <MoneyField label={t.quick.amount} value={Math.abs(tx.cents)} onChange={(cents) => cents && edit({ cents: tx.cents < 0 ? -Math.abs(cents) : Math.abs(cents) })} />
            <DateField label={t.quick.day} value={tx.date} max={today} onChange={(day) => edit({ date: day })} />
            {!isMove && <SelectField label={t.quick.from} value={tx.accountId} options={accounts} onChange={(accountId) => edit({ accountId })} />}
          </>
        )}
        <TextField label={t.tx.note} value={note} onChange={setNote} onBlur={saveNote} placeholder={t.quick.notePlaceholder} maxLength={80} />
      </Fields>

      {bill ? (
        <Tile className="rows">
          <Row icon={<Disc icon={Repeat2} tone="gold" />} title={repeatName(bill, data, t)} sub={t.tx.bill} chevron onClick={() => open({ sheet: 'repeat', id: bill.id })} />
        </Tile>
      ) : (
        tx.kind === 'expense' &&
        tx.cents < 0 &&
        !isGap && (
          <Button
            kind="glass"
            onClick={() =>
              open({
                sheet: 'repeat',
                draft: { name: byHand ? (tx.note ?? '') : name, cents: -tx.cents, categoryId: tx.categoryId, anchor: tx.date, accountId: tx.accountId, merchant: isOperation(tx.merchant) ? undefined : tx.merchant },
              })
            }
          >
            <Repeat2 size={18} aria-hidden />
            {t.tx.repeats}
          </Button>
        )
      )}
      {tx.raw && (
        <p className="note">
          {t.tx.bank}
          <br />
          <span className="raw">{tx.raw}</span>
        </p>
      )}
      {!fromBank(tx) && (
        <Button
          kind="danger"
          onClick={() => {
            void act((current) => deleteTransaction(current, tx.id), t.tx.removed);
            close();
          }}
        >
          {t.tx.remove}
        </Button>
      )}
    </>
  );
}

/** What it did for your goals, and a way to say it had nothing to do with them. */
function ForGoals({ tx }: { tx: Transaction }) {
  const { data, act, open } = useApp();
  const { t, money } = useLang();
  const { parts, with: place, back } = tx.goal!;
  const said = (cents: number) => (!place ? t.tx.paidBy(money(cents)) : back ? t.tx.broughtBack : cents > 0 ? t.tx.putAway : t.tx.tookOut);
  return (
    <>
      <Tile className="rows">
        {parts.map(({ id, cents }) => {
          const goal = data.goal.get(id);
          return goal && <Row key={id} icon={<Disc icon={goalIcon(goal)} tone="gold" />} title={goalName(goal, t)} sub={said(cents)} value={place && parts.length > 1 ? money(Math.abs(cents)) : undefined} chevron onClick={() => open({ sheet: 'goal', id })} />;
        })}
      </Tile>
      {(!place || fromBank(tx)) && (
        <Button kind="glass" onClick={() => void act((current) => unlinkGoal(current, tx.id), t.tx.saved)}>
          {t.tx.notGoal}
        </Button>
      )}
    </>
  );
}
