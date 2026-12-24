import { Plus, Repeat2 } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, categoryName, repeatName } from '../app/names';
import { addDays, type ISODate } from '../core/dates';
import { type Cents, sum } from '../core/money';
import type { RepeatSuggestion } from '../core/repeats';
import { type Cadence, CADENCES, nextOccurrence } from '../core/schedule';
import { addRepeat, confirmRepeat, dismissRepeat, editRepeat, planCardPayment, type RepeatDraft, stopRepeat } from '../data/actions';
import type { Account, Id } from '../data/model';
import { Button, CountUp, Disc, Empty, IconButton, Row, Section, Tile } from '../ui/bits';
import { categoryIds } from '../ui/CategoryGrid';
import { DateField, Fields, MoneyField, SelectField, TextField } from '../ui/fields';
import { ACCOUNT_ICONS, iconOf } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';

export function Repeats() {
  const { data, summary, today, open, act, now } = useApp();
  const { t, money, dollars, near } = useLang();
  const { repeats, suggestions } = summary;
  const yearly = sum(repeats.map((view) => view.yearly));

  return (
    <>
      <header className="top">
        <h1>{t.repeats.title}</h1>
        <IconButton icon={Plus} label={t.repeats.add} onClick={() => open({ sheet: 'repeat' })} />
      </header>
      {repeats.length > 0 && (
        <Tile className="stat">
          <p className="mute small">{t.repeats.total}</p>
          <p className="mid wide">
            <CountUp value={yearly} format={dollars} /> <small>{t.repeats.yearUnit}</small>
          </p>
          <p className="mute small">{t.repeats.aWeek(dollars(yearly / 52))}</p>
        </Tile>
      )}
      {suggestions.length > 0 && (
        <Section title={t.repeats.found}>
          {suggestions.map((found) => (
            <Tile key={found.key} className="found">
              <Row
                icon={<Disc icon={iconOf(data, found.categoryId)} tone="gold" />}
                title={repeatName(found, data, t)}
                sub={
                  <>
                    {found.why === 'subscription' ? t.repeats.known(near(found.anchor, today, 'on')) : t.repeats.seen(found.seen, near(found.anchor, today, 'on'))}
                    {found.min !== found.max && (
                      <>
                        <br />
                        {t.repeats.varies(money(found.min), money(found.max))}
                      </>
                    )}
                  </>
                }
                value={money(found.cents)}
                valueSub={t.cadence[found.cadence]}
                onClick={() => open({ sheet: 'repeat', found })}
              />
              <div className="choice">
                <Button kind="glass" small onClick={() => void act(() => dismissRepeat(found, now()), t.repeats.dismissed)}>
                  {t.repeats.no}
                </Button>
                <Button small onClick={() => void act(() => confirmRepeat(found, {}, now()), t.repeats.added)}>
                  {t.repeats.yes}
                </Button>
              </div>
            </Tile>
          ))}
        </Section>
      )}
      {repeats.length > 0 ? (
        <Section title={t.repeats.yours}>
          <Tile className="rows">
            {repeats.map(({ repeat, cents, next, yearly: total, missingSince }) => (
              <Row
                key={repeat.id}
                icon={<Disc icon={iconOf(data, repeat.categoryId)} />}
                title={repeatName(repeat, data, t)}
                sub={
                  <>
                    {t.cadence[repeat.cadence]}
                    <br />
                    {missingSince ? <span className="warn">{t.repeats.missing(near(missingSince, today, 'after'))}</span> : next ? t.repeats.next(near(next, today, 'on')) : t.repeats.paidOff}
                  </>
                }
                value={money(cents)}
                valueSub={t.repeats.aYear(dollars(total))}
                onClick={() => open({ sheet: 'repeat', id: repeat.id })}
              />
            ))}
          </Tile>
        </Section>
      ) : (
        suggestions.length === 0 && (
          <Empty icon={Repeat2} title={t.repeats.empty} text={t.repeats.emptyText}>
            <Button onClick={() => open({ sheet: 'repeat' })}>{t.repeats.add}</Button>
          </Empty>
        )
      )}
    </>
  );
}

const CADENCE_LIST = Object.keys(CADENCES) as Cadence[];

/** Accounts a bill can be paid from. The empty choice follows your main account. */
export function usePayers() {
  const { summary } = useApp();
  const { t } = useLang();
  return [{ value: '', label: t.repeats.anyAccount }, ...summary.accounts.filter(({ account }) => (account.spendable && account.type !== 'cash') || account.type === 'card').map(({ account }) => ({ value: account.id, label: accountName(account, t) }))];
}

interface FormProps {
  id?: Id | undefined;
  found?: RepeatSuggestion | undefined;
  draft?: Partial<RepeatDraft> | undefined;
}

export function RepeatSheet({ id, found, draft, onClose }: FormProps & { onClose: () => void }) {
  const { data } = useApp();
  const { t } = useLang();
  const [old] = useState(() => (id ? data.recurring.get(id) : undefined));
  const card = old?.debtId ? data.account.get(old.debtId) : undefined;
  if (card?.type === 'card') return <CardSheet id={card.id} onClose={onClose} />;
  return (
    <Sheet title={old ? repeatName(old, data, t) : t.repeats.form} onClose={onClose}>
      <RepeatForm id={id} found={found} draft={draft} />
    </Sheet>
  );
}

function RepeatForm({ id, found, draft }: FormProps) {
  const { data, today, act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const payers = usePayers();
  const [old] = useState(() => (id ? data.recurring.get(id) : undefined));
  const from = old ?? found ?? draft;
  const firstDate = old ? nextOccurrence(old, today) : found ? nextOccurrence(found, today) : (draft?.anchor ?? addDays(today, 7));
  const [name, setName] = useState(from ? (old || found ? repeatName({ name: from.name ?? '', merchant: from.merchant, debtId: old?.debtId }, data, t) : (draft?.name ?? '')) : '');
  const [cents, setCents] = useState<Cents | null>(from?.cents ?? null);
  const [cadence, setCadence] = useState<Cadence>(from?.cadence ?? 'monthly');
  const [anchor, setAnchor] = useState<ISODate>(firstDate);
  const [categoryId, setCategoryId] = useState<Id>(from?.categoryId ?? 'subs');
  const [accountId, setAccountId] = useState<Id>(from?.accountId && payers.some(({ value }) => value === from.accountId) ? from.accountId : '');
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    if (!name.trim() || !cents || cents <= 0) return;
    const values = { name: name.trim(), cents: Math.abs(cents), categoryId, accountId: accountId || undefined };
    // The dates only count as changed when you changed them, so a "last day of the month" bill stays one.
    const dates = { ...(cadence !== from?.cadence && { cadence }), ...((anchor !== firstDate || cadence !== from?.cadence) && { anchor }) };
    void act(
      (current) => (old ? editRepeat(current, old.id, { ...values, ...dates }, now()) : found ? confirmRepeat(found, { ...values, ...dates }, now()) : addRepeat(current, { ...draft, ...values, cadence, anchor }, now())),
      old ? t.repeats.saved : t.repeats.added,
    ).then((saved) => saved && close());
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
        <TextField label={t.repeats.name} value={name} onChange={setName} error={tried && !name.trim() ? t.repeats.needName : null} maxLength={40} focus={!from} />
        <MoneyField label={t.repeats.amount} value={cents} onChange={setCents} error={tried && !(cents && cents > 0) ? t.repeats.needAmount : null} />
        <SelectField label={t.repeats.often} value={cadence} options={CADENCE_LIST.map((value) => ({ value, label: t.cadence[value] }))} onChange={setCadence} />
        <DateField label={draft?.anchor ? t.repeats.lastDate : t.repeats.nextDate} value={anchor} onChange={setAnchor} />
        <SelectField label={t.repeats.category} value={categoryId} options={categoryIds(data).map((value) => ({ value, label: categoryName(data, value, t) }))} onChange={setCategoryId} />
        <SelectField label={t.repeats.from} value={accountId} options={payers} onChange={setAccountId} />
      </Fields>
      <Button type="submit">{t.go.save}</Button>
      {old && (
        <Button
          kind="danger"
          onClick={() => {
            void act((current) => stopRepeat(current, old.id), t.repeats.stopped);
            close();
          }}
        >
          {t.repeats.stop}
        </Button>
      )}
    </form>
  );
}

/** The monthly payment of a credit card. */
export function CardSheet({ id, onClose }: { id: Id; onClose: () => void }) {
  const { data } = useApp();
  const { t } = useLang();
  const [card] = useState(() => data.account.get(id));
  if (!card) return null;
  return (
    <Sheet title={t.card.title} onClose={onClose}>
      <CardForm card={card} />
    </Sheet>
  );
}

function CardForm({ card }: { card: Account }) {
  const { data, summary, today, act, now } = useApp();
  const { t, money } = useLang();
  const close = useClose();
  const payers = usePayers().filter(({ value }) => value !== card.id);
  const [old] = useState(() => [...data.recurring.values()].find(({ debtId }) => debtId === card.id));
  const active = old?.status === 'confirmed' ? old : undefined;
  const [cents, setCents] = useState<Cents | null>(active?.cents ?? null);
  const [next, setNext] = useState<ISODate>(() => (active ? nextOccurrence(active, today) : addDays(today, 14)));
  const [payFrom, setPayFrom] = useState<Id>(active?.accountId ?? '');
  const owed = summary.accounts.find(({ account }) => account.id === card.id)?.card?.owed ?? 0;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (cents && cents > 0) void act((current) => planCardPayment(current, card.id, { cents, next, payFrom: payFrom || undefined }, now()), t.card.saved).then((saved) => saved && close());
      }}
    >
      <p className="mute">{t.card.text}</p>
      <Tile className="rows">
        <Row icon={<Disc icon={ACCOUNT_ICONS.card} />} title={accountName(card, t)} sub={t.balances.owe} value={money(owed)} />
      </Tile>
      <Fields>
        <MoneyField label={t.card.amount} value={cents} onChange={setCents} focus={!active} />
        <DateField label={t.card.next} value={next} min={today} onChange={setNext} />
        <SelectField label={t.repeats.from} value={payFrom} options={payers} onChange={setPayFrom} />
      </Fields>
      <Button type="submit" disabled={!(cents && cents > 0)}>
        {t.go.save}
      </Button>
      {active && (
        <Button
          kind="danger"
          onClick={() => {
            void act((current) => stopRepeat(current, active.id), t.repeats.stopped);
            close();
          }}
        >
          {t.repeats.stop}
        </Button>
      )}
    </form>
  );
}
