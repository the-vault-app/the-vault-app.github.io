import { ArrowDownLeft, CalendarDays, Check, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, repeatName } from '../app/names';
import { go, useView } from '../app/router';
import { billMonth, type CalendarDay, type Month, monthsShown, shiftMonth, toPay } from '../core/calendar';
import { diffDays, type ISODate, monthOf } from '../core/dates';
import type { Cents } from '../core/money';
import { payerIn } from '../core/payments';
import { onDay } from '../core/repeats';
import type { Bill } from '../core/summary';
import { payBill } from '../data/actions';
import type { Id } from '../data/model';
import { capital } from '../i18n/format';
import { Button, cx, Disc, Empty, IconButton, Row, Section, Segmented, Tile } from '../ui/bits';
import { DateField, Fields, MoneyField } from '../ui/fields';
import { iconOf } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';
import { Debts } from './debts';
import { RepeatList } from './repeats';

const VIEWS = ['calendar', 'list', 'debts'] as const;
type View = (typeof VIEWS)[number];

export function Bills() {
  const { open } = useApp();
  const { t } = useLang();
  const asked = useView();
  const view: View = VIEWS.find((name) => name === asked) ?? 'calendar';
  return (
    <>
      <header className="top">
        <h1>{t.bills.title}</h1>
        <IconButton icon={Plus} label={t.repeats.add} onClick={() => open({ sheet: 'repeat' })} />
      </header>
      <Segmented label={t.bills.show} value={view} options={VIEWS.map((value) => ({ value, label: t.bills[value] }))} onChange={(next) => go('bills', next === 'calendar' ? '' : next)} />
      {view === 'calendar' && <Calendar />}
      {view === 'list' && <RepeatList />}
      {view === 'debts' && <Debts />}
    </>
  );
}

/** Whole dollars, to the nearest one: a day has room for little more. */
const useRounded = () => {
  const { dollars } = useLang();
  return (cents: Cents) => dollars(Math.round(cents / 100) * 100);
};

/** "In 3 days, Friday" when it's close, "Saturday 30" otherwise. */
function useDayText() {
  const { today } = useApp();
  const { t, date, near } = useLang();
  return (day: ISODate): string => {
    const days = diffDays(today, day);
    if (Math.abs(days) <= 1) return capital(near(day, today));
    const name = date(day, 'weekday');
    return days > 1 && days < 7 ? capital(t.bills.inDays(days, name)) : `${name} ${+day.slice(8)}`;
  };
}

function Calendar() {
  const { summary, today, open } = useApp();
  const { t, date } = useLang();
  const rounded = useRounded();
  const [month, setMonth] = useState<Month>(monthOf(today));
  const [picked, setPicked] = useState<ISODate | null>(null);
  const { first, last } = monthsShown(summary);
  const page = billMonth(summary, month);
  const day = page.days.find((one) => one.date === picked);
  const move = (by: number) => {
    setMonth(shiftMonth(month, by));
    setPicked(null);
  };

  const coming = page.bills.filter(toPay);
  const rest = page.bills.filter((bill) => !toPay(bill));
  const rows = (bills: readonly Bill[]) => bills.map((bill) => <BillRow key={`${bill.repeat.id}${bill.due}${bill.tx?.id}`} bill={bill} />);
  return (
    <>
      <Tile className="cal">
        <header className="cal-head">
          <IconButton className="bare" icon={ChevronLeft} label={t.bills.before} disabled={month <= first} onClick={() => move(-1)} />
          <h2 aria-live="polite">{date(`${month}-01`, 'monthYear')}</h2>
          <IconButton className="bare" icon={ChevronRight} label={t.bills.after} disabled={month >= last} onClick={() => move(1)} />
        </header>
        <div className="cal-grid">
          {t.bills.weekdays.map((name, i) => (
            <span key={i} className="cal-name" aria-hidden>
              {name}
            </span>
          ))}
          {page.days.map((one) => (
            <Day key={one.date} day={one} picked={one.date === picked} onPick={() => setPicked(one.date === picked ? null : one.date)} />
          ))}
        </div>
        <p className="cal-foot small mute">
          <span>
            {month === monthOf(today) ? t.bills.thisMonth : date(`${month}-01`, 'month')} <b className="num">{rounded(page.total)}</b>
          </span>
          {page.left > 0 && page.left !== page.total && (
            <span>
              {t.bills.coming} <b className="num gold">{rounded(page.left)}</b>
            </span>
          )}
        </p>
      </Tile>
      {day ? (
        <Section title={date(day.date, 'full')}>
          <Tile className="rows">
            {rows(day.bills)}
            {day.pay > 0 && <PayRow cents={day.pay} />}
          </Tile>
        </Section>
      ) : (
        <>
          {coming.length > 0 && (
            <Section title={t.bills.coming}>
              <Tile className="rows">{rows(coming)}</Tile>
            </Section>
          )}
          {rest.length > 0 && (
            <Section title={rest.every(({ status }) => status === 'paid') ? t.bills.paid : t.bills.soFar}>
              <Tile className="rows">{rows(rest)}</Tile>
            </Section>
          )}
          {!page.bills.length && summary.repeats.length > 0 && <p className="note center">{t.bills.none}</p>}
        </>
      )}
      {summary.repeats.length === 0 && (
        <Empty icon={CalendarDays} title={t.repeats.empty} text={t.repeats.emptyText}>
          {summary.suggestions.length > 0 ? <Button onClick={() => go('bills', 'list')}>{t.nudge.repeatsButton}</Button> : <Button onClick={() => open({ sheet: 'repeat' })}>{t.repeats.add}</Button>}
        </Empty>
      )}
    </>
  );
}

function PayRow({ cents }: { cents: Cents }) {
  const { t, money } = useLang();
  return <Row icon={<Disc icon={ArrowDownLeft} tone="gold" />} title={t.income.pay} value={<span className="in">{money(cents, { sign: 'always' })}</span>} />;
}

function Day({ day, picked, onPick }: { day: CalendarDay; picked: boolean; onPick: () => void }) {
  const { today } = useApp();
  const { t, money, date } = useLang();
  const rounded = useRounded();
  const { bills, cents, pay, look } = day;
  const number = <b>{+day.date.slice(8)}</b>;
  const className = cx('cal-day', !day.inMonth && 'off', day.date === today && 'now', look, picked && 'on');
  if (!bills.length && !pay && !look) return <span className={className}>{number}</span>;
  const spoken = [date(day.date, 'full'), bills.length > 0 && money(cents), look && t.bills.looks[look], pay > 0 && `${t.income.pay} ${money(pay)}`].filter(Boolean).join(', ');
  return (
    <button type="button" className={className} aria-label={spoken} aria-pressed={picked} onClick={onPick}>
      {number}
      {bills.length > 0 && (
        <span className="cal-sum num">
          {look === 'paid' && <Check size={10} strokeWidth={3} aria-hidden />}
          {rounded(look === 'missing' ? bills[0]!.cents : cents)}
        </span>
      )}
      {pay > 0 && <span className="cal-sum num pay">+{rounded(pay)}</span>}
    </button>
  );
}

function BillRow({ bill }: { bill: Bill }) {
  const { data, today, open } = useApp();
  const { t, money, near } = useLang();
  const dayText = useDayText();
  const { repeat, due, cents, status, tx } = bill;
  const said = { paid: tx && tx.date !== due ? t.bills.paidOn(near(tx.date, today, 'on')) : null, assumed: due === today ? null : t.bills.assumed, missing: t.bills.missing, late: t.bills.late, due: null }[status];
  return (
    <Row
      icon={<Disc icon={status === 'paid' ? Check : iconOf(data, repeat.categoryId)} tone={toPay(bill) ? undefined : 'quiet'} />}
      title={repeatName(repeat, data, t)}
      sub={
        <>
          {dayText(due)}
          {said && (
            <>
              <br />
              {status === 'missing' || status === 'late' ? <span className="warn">{said}</span> : said}
            </>
          )}
        </>
      }
      value={<span className={status === 'missing' ? 'soft crossed' : undefined}>{money(cents)}</span>}
      onClick={() => open({ sheet: 'bill', id: repeat.id, due, paid: tx?.id })}
    />
  );
}

/** One date of a bill: what happened to it, and what you can do about it. */
export function BillSheet({ id, due, paid, onClose }: { id: Id; due: ISODate; paid?: Id | undefined; onClose: () => void }) {
  const { data, summary } = useApp();
  const { t } = useLang();
  // A date can have a part that is paid and a part that isn't.
  const parts = summary.billsBetween(due, due).filter(({ repeat }) => repeat.id === id);
  const bill = parts.find(({ tx }) => tx?.id === paid) ?? parts[0];
  // Kept on screen while the sheet slides away.
  const [last, setLast] = useState(bill);
  if (bill && bill.status !== last?.status) setLast(bill);
  const shown = bill ?? last;
  if (!shown) return null;
  return (
    <Sheet title={repeatName(shown.repeat, data, t)} onClose={onClose}>
      <BillDetails bill={shown} />
    </Sheet>
  );
}

function BillDetails({ bill }: { bill: Bill }) {
  const { summary, today, open } = useApp();
  const { t, money, dollars, date, near } = useLang();
  const close = useClose();
  const [paying, setPaying] = useState(false);
  const { repeat, due, cents, status, tx } = bill;
  const view = summary.repeats.find((one) => one.repeat.id === repeat.id);
  const payer = payerIn(summary.accounts.map(({ account }) => account))(onDay(repeat, due));
  const days = diffDays(today, due);
  const text = {
    due: null,
    paid: tx && t.bills.paidOn(near(tx.date, today, 'on')),
    assumed: t.bills.assumedText,
    late: t.bills.lateText,
    missing: t.bills.missingText,
  }[status];
  const sooner = [...summary.bills, ...summary.billsBetween(today, due)].filter((other) => other.repeat.id === repeat.id && toPay(other) && other.due < due);
  // One at a time: a payment months away can't be the one you just made.
  const canPay = payer && toPay(bill) && !sooner.some((other) => other.status === 'due');
  // New purchases are paid in the same go. Their money is already set aside.
  const card = summary.accounts.find(({ account }) => account.id === repeat.debtId)?.card;
  const fresh = toPay(bill) && !sooner.length && card && card.fresh > 0 ? card.fresh : 0;
  return (
    <>
      <div className="bill-head">
        <p className="mid wide num">{money(cents)}</p>
        <p className="mute">
          {date(due, 'full')}
          {days >= 0 && `, ${days > 1 ? t.bills.inDays(days) : near(due, today)}`}
        </p>
        {text && <p className={cx('small', status === 'missing' || status === 'late' ? 'warn' : 'mute')}>{text}</p>}
      </div>
      {fresh > 0 && (
        <Tile className="steps">
          <Line label={t.bills.planned} value={money(cents)} />
          <Line label={t.why.newOnCards} value={money(fresh)} />
          <Line strong label={t.bills.toBank} value={money(cents + fresh)} />
        </Tile>
      )}
      <Tile className="rows">
        <Row title={t.cadence[repeat.cadence]} value={view && view.yearly > 0 ? t.repeats.aYear(dollars(view.yearly)) : ''} />
        {payer && <Row title={t.repeats.from} value={accountName(payer, t)} />}
        {tx ? (
          <Row title={t.bills.seePayment} value={date(tx.date)} chevron onClick={() => open({ sheet: 'tx', id: tx.id.replace(/:twin$/, '') })} />
        ) : (
          view?.lastPaid && <Row title={t.bills.lastPaid} value={date(view.lastPaid.date)} />
        )}
      </Tile>
      {canPay &&
        (paying ? (
          <PaidForm bill={bill} cents={cents + fresh} />
        ) : (
          <Button onClick={() => setPaying(true)}>
            <Check size={19} strokeWidth={2.4} aria-hidden />
            {t.bills.already}
          </Button>
        ))}
      {!paying && repeat.status === 'confirmed' && (
        <Button
          kind="glass"
          onClick={() => {
            close();
            open({ sheet: 'repeat', id: repeat.id });
          }}
        >
          {t.bills.change}
        </Button>
      )}
    </>
  );
}

const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div className={cx('step', strong && 'strong')}>
    <span>{label}</span>
    <b className="num">{value}</b>
  </div>
);

/** "I already paid it": how much, when, and whether your balance has felt it. */
function PaidForm({ bill, cents: usual }: { bill: Bill; cents: Cents }) {
  const { summary, today, act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const [cents, setCents] = useState<Cents | null>(usual);
  const [date, setDate] = useState<ISODate>(today);
  const payer = payerIn(summary.accounts.map(({ account }) => account))(onDay(bill.repeat, bill.due));
  // Only a balance you typed that day or later can already be without this money.
  const asks = payer?.balanceFrom === 'you' && date <= payer.balanceDate;
  const missing = !(cents && cents > 0);
  const save = (inBalance: boolean) => {
    if (missing) return;
    void act((data) => payBill(data, { repeatId: bill.repeat.id, due: bill.due, cents, planned: bill.cents, date, inBalance }, now().now), t.bills.counted).then((saved) => saved && close());
  };
  return (
    <div className="stack">
      <Fields>
        <MoneyField label={t.bills.howMuch} value={cents} onChange={setCents} error={missing ? t.repeats.needAmount : null} />
        <DateField label={t.bills.when} value={date} max={today} onChange={setDate} />
      </Fields>
      {asks ? (
        <>
          <p className="center">{t.bills.inBalance}</p>
          <div className="choice bare">
            <Button kind="glass" disabled={missing} onClick={() => save(false)}>
              {t.bills.inBalanceNo}
            </Button>
            <Button disabled={missing} onClick={() => save(true)}>
              {t.bills.inBalanceYes}
            </Button>
          </div>
        </>
      ) : (
        <Button disabled={missing} onClick={() => save(false)}>
          {t.go.save}
        </Button>
      )}
    </div>
  );
}
