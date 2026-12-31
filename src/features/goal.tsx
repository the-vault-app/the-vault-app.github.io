import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { accountName, categoryName, goalName, txName } from '../app/names';
import { addDays, addMonths, diffDays, type ISODate, maxDate, weekStartOf } from '../core/dates';
import { comingBack, type GoalView, mayHaveFelt, mostIn, purchasesFor } from '../core/goals';
import type { Cents } from '../core/money';
import { summarize } from '../core/summary';
import { buyWithGoal, type GoalDraft, moveMoney, movedBack, placeGoal, removeGoal, saveGoal } from '../data/goals';
import { applyChanges, type Id } from '../data/model';
import { paymentStops } from '../data/planner';
import { wishToGoal } from '../data/wishes';
import { Button, Disc, Meter, Row, Section, Tile } from '../ui/bits';
import { categoryIds } from '../ui/CategoryGrid';
import { DateField, Fields, MoneyField, SelectField, TextField } from '../ui/fields';
import { GOAL_ICONS, iconOf } from '../ui/icons';
import { IconPicker } from '../ui/IconPicker';
import { Sheet, useClose } from '../ui/Sheet';
import { Slider } from '../ui/Slider';
import { Effect, useMonth, useShort } from './effect';
import { paceOf, usePlace } from './goals';
import { InBalance } from './split';

/** The goal as it is now. Kept on screen while its sheet slides away. */
function useGoal(id: Id | undefined): GoalView | undefined {
  const { summary } = useApp();
  const view = summary.goals.find(({ goal }) => goal.id === id);
  const [last, setLast] = useState(view);
  if (view && view !== last) setLast(view);
  return view ?? last;
}

export function GoalSheet({ id, wish, onClose }: { id?: Id | undefined; wish?: Id | undefined; onClose: () => void }) {
  const view = useGoal(id);
  if (id && !view) return null;
  return view?.bought ? <BoughtSheet view={view} onClose={onClose} /> : <PlanSheet view={view} wish={wish} onClose={onClose} />;
}

/** A new goal, or one you have: try an amount and see what it does, before anything is saved. */
function PlanSheet({ view, wish: wishId, onClose }: { view: GoalView | undefined; wish: Id | undefined; onClose: () => void }) {
  const { data, summary, today, now, open, act } = useApp();
  const { t, money, dollars } = useLang();
  const place = usePlace();
  const goal = view?.goal;
  const [wish] = useState(() => (wishId ? data.wish.get(wishId) : undefined));
  const [name, setName] = useState(goal?.name ?? wish?.name ?? '');
  const [icon, setIcon] = useState(goal?.icon ?? GOAL_ICONS[0]);
  const [target, setTarget] = useState<Cents | null>(goal?.target ?? wish?.cents ?? null);
  const [weekly, setWeekly] = useState<Cents | null>(goal?.weekly ?? null);
  const [by, setBy] = useState<ISODate | undefined>(goal?.by);
  const [accountId, setAccountId] = useState<Id>('');
  const [details, setDetails] = useState(!goal);

  const price = target && target > 0 ? target : undefined;
  const dated = !!by && !!price;
  const draft: GoalDraft = { name, icon, target: price, ...(dated ? { by } : { weekly: Math.max(0, weekly ?? 0) }), accountId: accountId || undefined };
  // The same changes as Save makes, so the preview can't be wrong about them.
  const tried = (what: GoalDraft) => {
    const changes = saveGoal(data, what, now(), goal?.id);
    const after = summarize(applyChanges(data, changes), today);
    return { after, view: after.goals.find((one) => one.goal.id === changes[0]!.id)! };
  };
  const without = useMemo(() => tried({ ...draft, by: undefined, weekly: 0 }).after, [data, today, price, accountId]);
  const shown = useMemo(() => tried(draft), [data, today, name, price, by, weekly, accountId]);
  const most = Math.floor(without.week.allowance / 100) * 100;
  const stops = useMemo(() => (most > 0 ? paymentStops(0, most, goal?.weekly) : []), [most, goal?.weekly]);
  const pace = paceOf(shown.view);
  const places = summary.accounts.filter(({ account }) => !account.spendable && account.type !== 'card' && account.type !== 'loan').map(({ account }) => ({ value: account.id, label: accountName(account, t) }));
  const kept = goal ? (view!.inside ? '' : goal.accountId!) : accountId;
  const keepIn = (next: Id) => {
    if (!goal) setAccountId(next);
    else if (view!.holds > (next || view!.inside ? 0 : view!.here)) open({ sheet: 'goal-place', id: goal.id, place: next || undefined });
    else void act((current) => placeGoal(current, goal.id, next || undefined, { moved: false }, now()), t.goals.done);
  };
  const ready = name.trim() || (goal && !goal.name);

  return (
    <Sheet title={goal ? goalName(goal, t) : t.goals.add} onClose={onClose} tall footer={<SaveGoal id={goal?.id} wish={wish?.id} draft={draft} disabled={!ready} />}>
      {view && (
        <>
          <div className="owes">
            <div>
              <p className="mute small">{t.goals.saved}</p>
              <p className="mid num">{money(view.holds)}</p>
            </div>
            {goal!.target && (
              <p className="mute small">
                {t.goals.of(dollars(goal!.target))}
                <br />
                {view.left ? t.goals.left(money(view.left)) : t.goals.full}
              </p>
            )}
          </div>
          {goal!.target ? (
            <div className="wide-meter">
              <Meter good used={view.holds} limit={goal!.target} label={t.goals.saved} />
            </div>
          ) : null}
        </>
      )}
      {details && (
        <>
          <Fields>
            <TextField label={t.goals.name} value={name} onChange={setName} placeholder={goal ? t.goals.unnamed : t.goals.nameHint} maxLength={24} focus={!goal && !wish} />
            <MoneyField label={t.goals.price} hint={t.goals.priceHint} value={target} onChange={setTarget} />
          </Fields>
          <IconPicker label={t.goals.icon} options={GOAL_ICONS} names={t.goals.icons} value={icon} onChange={setIcon} />
        </>
      )}
      {shown.view.left !== 0 && (
        <Tile className="pay">
          {dated ? (
            <DateField label={t.goals.by} error={by < today ? t.goals.passed : null} value={by} min={today} onChange={setBy} />
          ) : (
            <>
              <MoneyField label={t.goals.each} value={weekly} onChange={setWeekly} />
              <Slider label={t.goals.slide} stops={stops} value={weekly ?? 0} format={dollars} onPick={(cents) => setWeekly(cents || null)}>
                <span>{dollars(0)}</span>
                <span>{t.goals.most(dollars(most))}</span>
              </Slider>
            </>
          )}
          {price && (
            <Button kind="plain" small onClick={() => setBy(dated ? undefined : maxDate(goal?.by ?? '', addMonths(today, 6)))}>
              {dated ? t.goals.pickAmount : t.goals.pickDate}
            </Button>
          )}
        </Tile>
      )}
      {(goal || pace > 0) && !(dated && by < today) && <Outcome view={shown.view} pace={pace} />}
      {pace > 0 && (
        <>
          <Effect before={without} after={shown.after} />
          <OnDebt pace={pace} />
        </>
      )}
      {places.length > 0 && (
        <Fields>
          <SelectField label={t.goals.kept} value={kept} options={[{ value: '', label: t.goals.mine }, ...places]} onChange={keepIn} />
        </Fields>
      )}
      {view && view.toMove > 0 && <BringBack view={view} />}
      {view && (
        <>
          <div className="choice bare">
            <Button kind="glass" onClick={() => open({ sheet: 'goal-move', id: goal!.id, way: 'in' })}>
              {t.goals.put}
            </Button>
            <Button kind="glass" disabled={!view.holds} onClick={() => open({ sheet: 'goal-move', id: goal!.id, way: 'out' })}>
              {t.goals.take}
            </Button>
          </div>
          {view.holds > 0 && (
            <Button kind="glass" onClick={() => open({ sheet: 'goal-buy', id: goal!.id })}>
              {t.goals.bought}
            </Button>
          )}
          {!details && (
            <Button kind="glass" onClick={() => setDetails(true)}>
              {t.goals.details}
            </Button>
          )}
          <RemoveGoal view={view} place={place(goal!.accountId)} />
        </>
      )}
    </Sheet>
  );
}

function SaveGoal({ id, wish, draft, disabled }: { id: Id | undefined; wish: Id | undefined; draft: GoalDraft; disabled: boolean }) {
  const { act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  return (
    <Button disabled={disabled} onClick={() => void act((data) => (wish ? wishToGoal(data, wish, draft, now()) : saveGoal(data, draft, now(), id)), t.goals.done).then((saved) => saved && close())}>
      {t.go.save}
    </Button>
  );
}

/** When it's full, and how it gets there. */
function Outcome({ view, pace }: { view: GoalView; pace: Cents }) {
  const { summary, today } = useApp();
  const { t } = useLang();
  const month = useMonth();
  const short = useShort();
  const { goal, left, ready, answered } = view;
  const [title, text] = ((): [string, string?] => {
    if (left === 0) return [t.goals.full];
    if (!pace) return [t.goals.whenever, t.goals.idleText];
    if (left === null) return [t.goals.grows, t.goals.growsText];
    if (!ready) return [t.goals.waitsTitle, t.goals.waitsText];
    const weeks = Math.round(diffDays(weekStartOf(today, summary.settings.weekStartsOn), ready) / 7) + (answered ? 0 : 1);
    if (goal.by && ready > goal.by) return [t.goals.ready(month(ready)), t.goals.readyLate];
    // It would take fewer weeks if every one of them gave the whole amount.
    const slow = (weeks - 1) * pace >= left;
    return [t.goals.ready(month(ready)), slow ? t.goals.readySlow(weeks) : t.goals.readyWeeks(weeks, short(pace))];
  })();
  return (
    <Tile className="payoff">
      <h3 role="status">{title}</h3>
      {text && <p className="mute small">{text}</p>}
    </Tile>
  );
}

const monthOf = (day: ISODate) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));

/** What the same money would do on the dearest debt. Only the fact, never advice. */
function OnDebt({ pace }: { pace: Cents }) {
  const { summary } = useApp();
  const { t, dollars } = useLang();
  const short = useShort();
  const debt = summary.debts.find(({ account, payoff }) => account.apr && payoff?.ends);
  const faster = debt?.faster(pace);
  if (!debt || !faster?.ends) return null;
  const [months, less] = [monthOf(debt.payoff!.ends!) - monthOf(faster.ends), debt.payoff!.interest - faster.interest];
  return less >= 100 ? <p className="note">{t.goals.fact(short(pace), accountName(debt.account, t), months, dollars(less))}</p> : null;
}

/** Paid from your bank while the goal's money is still in your TFSA. */
function BringBack({ view }: { view: GoalView }) {
  const { summary, act, now } = useApp();
  const { t, money } = useLang();
  const place = usePlace();
  const [asking, setAsking] = useState(false);
  const back = (inBalance: boolean) => void act((data) => movedBack(data, view.goal.id, now(), { inBalance }), t.tx.saved);
  return (
    <Tile className="stack">
      <p>{t.nudge.goalBack(money(view.toMove), place(view.toMoveFrom))}</p>
      {asking ? (
        <InBalance into onPick={back} />
      ) : (
        <Button kind="glass" onClick={() => (comingBack(view, summary)?.mayHaveFelt ? setAsking(true) : back(false))}>
          {t.nudge.goalBackYes}
        </Button>
      )}
    </Tile>
  );
}

function BoughtSheet({ view, onClose }: { view: GoalView; onClose: () => void }) {
  const { today, open } = useApp();
  const { t, money, near } = useLang();
  const place = usePlace();
  const { goal, used, holds } = view;
  return (
    <Sheet title={goalName(goal, t)} onClose={onClose}>
      <div className="owes">
        <div>
          <p className="mute small">{t.goals.paid}</p>
          <p className="mid num">{money(used)}</p>
        </div>
        <p className="mute small">{t.goals.boughtOn(near(goal.bought!, today, 'on'))}</p>
      </div>
      {view.toMove > 0 && <BringBack view={view} />}
      {holds > 0 && (
        <>
          <p className="mute">{t.goals.mostOut(money(holds))}</p>
          <Button kind="glass" onClick={() => open({ sheet: 'goal-move', id: goal.id, way: 'out' })}>
            {t.goals.take}
          </Button>
        </>
      )}
      <RemoveGoal view={view} place={place(goal.accountId)} />
    </Sheet>
  );
}

/** Says first how much goes back, and where. */
function RemoveGoal({ view: { goal, holds, here }, place }: { view: GoalView; place: string }) {
  const { act } = useApp();
  const { t, money } = useLang();
  const close = useClose();
  const [sure, setSure] = useState(false);
  const remove = () => {
    void act((data) => removeGoal(data, goal.id), t.goals.removed);
    close();
  };
  if (!sure) {
    return (
      <Button kind="danger" onClick={() => (holds ? setSure(true) : remove())}>
        {t.goals.remove}
      </Button>
    );
  }
  return (
    <div className="stack">
      <p className="note alert">{here === holds ? t.goals.removeText(money(holds)) : t.goals.removeAway(money(holds - here), place)}</p>
      <Button kind="danger" onClick={remove}>
        {t.goals.remove}
      </Button>
      <Button kind="plain" onClick={() => setSure(false)}>
        {t.go.cancel}
      </Button>
    </div>
  );
}

// --- Money in and out ---------------------------------------------------------------

export function GoalMoveSheet({ id, way, onClose }: { id: Id; way: 'in' | 'out'; onClose: () => void }) {
  const view = useGoal(id);
  const { t } = useLang();
  if (!view) return null;
  return (
    <Sheet title={way === 'in' ? t.goals.put : t.goals.take} onClose={onClose}>
      <MoveForm view={view} way={way} />
    </Sheet>
  );
}

function MoveForm({ view, way }: { view: GoalView; way: 'in' | 'out' }) {
  const { summary, act, now } = useApp();
  const { t, money } = useLang();
  const place = usePlace();
  const close = useClose();
  const isIn = way === 'in';
  // As it was when the sheet opened: once saved, the limits move.
  const [before] = useState(() => ({ most: isIn ? mostIn(summary, view) : view.holds, free: summary.week.free }));
  const [cents, setCents] = useState<Cents | null>(null);
  const [asking, setAsking] = useState(false);
  /** It moved after you typed your balance, so it can't be more than what is there now. */
  const [isNew, setNew] = useState(false);
  const { goal, here } = view;
  const most = isIn && isNew ? before.free : before.most;
  // Nothing to move at the bank when it's there already.
  const stays = view.inside || (!isIn && here > 0 && (cents ?? 0) <= here);
  const tooMuch = !!cents && cents > most;
  const ready = !!cents && cents > 0 && !tooMuch;
  const save = (inBalance: boolean) => {
    if (!ready) return;
    void act((data) => moveMoney(data, goal.id, isIn ? cents : -cents, now(), { inBalance }), isIn ? t.goals.didPut(money(cents)) : t.goals.didTake(money(cents))).then((saved) => saved && close());
  };
  const next = () => (!stays && mayHaveFelt(summary) ? ready && setAsking(true) : save(false));
  const pick = (inBalance: boolean) => {
    if (inBalance || !isIn || (cents ?? 0) <= before.free) return save(inBalance);
    setAsking(false);
    setNew(true);
  };
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        next();
      }}
    >
      {!stays && <p className="mute">{isIn ? t.goals.moveThere(place(goal.accountId)) : t.goals.moveBack(place(goal.accountId))}</p>}
      <Fields>
        <MoneyField
          label={t.goals.howMuch}
          hint={isIn ? t.goals.mostIn(money(most)) : t.goals.mostOut(money(most))}
          error={tooMuch ? (isIn ? t.goals.tooMuchIn(money(most)) : t.goals.tooMuchOut(money(most))) : null}
          value={cents}
          onChange={(value) => {
            setCents(value);
            setNew(false);
          }}
          focus
        />
      </Fields>
      {asking ? (
        <InBalance into={!isIn} disabled={!ready} onPick={pick} />
      ) : (
        <Button type="submit" disabled={!ready}>
          {stays ? (isIn ? t.goals.put : t.goals.take) : t.goals.movedIt}
        </Button>
      )}
    </form>
  );
}

/** Kept somewhere else from now on. What it holds moved there, or was there from the start. */
export function GoalPlaceSheet({ id, place, onClose }: { id: Id; place: Id | undefined; onClose: () => void }) {
  const view = useGoal(id);
  const name = usePlace();
  if (!view) return null;
  return (
    <Sheet title={name(place)} onClose={onClose}>
      <PlaceForm view={view} place={place} />
    </Sheet>
  );
}

function PlaceForm({ view, place }: { view: GoalView; place: Id | undefined }) {
  const { summary, act, now } = useApp();
  const { t, money } = useLang();
  const close = useClose();
  const [holds] = useState(place || view.inside ? view.holds : view.holds - view.here);
  const [asking, setAsking] = useState(false);
  const save = (moved: boolean, inBalance = false) => void act((data) => placeGoal(data, view.goal.id, place, { moved, inBalance }, now()), t.goals.done).then((saved) => saved && close());
  // Between two other accounts, your bank only passes it on.
  const felt = mayHaveFelt(summary) && (view.inside || !place || view.here > 0);
  if (asking) return <InBalance into={!place} onPick={(inBalance) => save(true, inBalance)} />;
  return (
    <div className="stack">
      <p>{t.goals.placed(money(holds))}</p>
      {view.inside && <p className="mute small">{t.goals.placedText(money(holds))}</p>}
      <Button onClick={() => (felt ? setAsking(true) : save(true))}>{t.goals.placedYes}</Button>
      <Button kind="glass" onClick={() => save(false)}>
        {t.goals.placedNo}
      </Button>
    </div>
  );
}

// --- Buying it --------------------------------------------------------------------

/** Cash without a wallet in the app yet. */
const CASH = 'cash';

export function GoalBuySheet({ id, onClose }: { id: Id; onClose: () => void }) {
  const view = useGoal(id);
  const { t } = useLang();
  if (!view) return null;
  return (
    <Sheet title={t.goals.bought} onClose={onClose}>
      <BuyForm view={view} />
    </Sheet>
  );
}

function BuyForm({ view }: { view: GoalView }) {
  const { data, summary, today, act, now } = useApp();
  const { t, money, near } = useLang();
  const close = useClose();
  const { goal } = view;
  const [holds] = useState(view.holds);
  const [found] = useState(() => purchasesFor(summary, view));
  const choices = summary.accounts.filter(({ account }) => account.spendable || account.type === 'card').map(({ account }) => account);
  const [cents, setCents] = useState<Cents | null>(goal.target ?? holds);
  const [accountId, setAccountId] = useState<Id>(() => (choices.find(({ id }) => id === summary.settings.quickAccountId) ?? choices.find(({ type }) => type !== 'cash'))?.id ?? CASH);
  const [day, setDay] = useState(today);
  const [categoryId, setCategoryId] = useState<Id>('shopping');
  const said = t.goals.didBuy;
  const paid = Math.min(cents ?? 0, holds);
  // Typed on the day of the balance: which came first?
  const account = choices.find(({ id }) => id === accountId);
  const felt = account?.balanceFrom === 'you' && account.balanceDate === day;
  const [asking, setAsking] = useState(false);
  const save = (inBalance: boolean) => {
    if (!cents || cents <= 0) return;
    const what = { cents, date: day, categoryId, accountId: accountId === CASH ? undefined : accountId };
    void act((current) => buyWithGoal(current, goal.id, what, now(), { inBalance }), said).then((saved) => saved && close());
  };
  const wallet = choices.some(({ type }) => type === 'cash');
  return (
    <>
      {found.length > 0 && (
        <Section title={t.goals.pick}>
          <Tile className="rows">
            {found.map((tx) => (
              <Row
                key={tx.id}
                icon={<Disc icon={iconOf(data, tx.categoryId)} />}
                title={txName(tx, data, t)}
                sub={near(tx.date, today)}
                value={money(-tx.cents)}
                chevron
                onClick={() => void act((current) => buyWithGoal(current, goal.id, { txId: tx.id }, now()), said).then((saved) => saved && close())}
              />
            ))}
          </Tile>
        </Section>
      )}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (felt) setAsking(true);
          else save(false);
        }}
      >
        <Section title={found.length ? t.goals.type : t.goals.typeOnly}>
          <Fields>
            <MoneyField label={t.goals.cost} value={cents} onChange={setCents} />
            <SelectField label={t.goals.paidWith} value={accountId} options={[...choices.map((account) => ({ value: account.id, label: accountName(account, t) })), ...(wallet ? [] : [{ value: CASH, label: t.types.cash }])]} onChange={setAccountId} />
            <DateField label={t.quick.day} value={day} min={addDays(today, -60)} max={today} onChange={setDay} />
            <SelectField label={t.repeats.category} value={categoryId} options={categoryIds(data).map((id) => ({ value: id, label: categoryName(data, id, t) }))} onChange={setCategoryId} />
          </Fields>
        </Section>
        {!!cents && cents > 0 && (
          <p className="note">
            {t.goals.pays(money(paid))} {cents > holds ? t.goals.rest(money(cents - holds)) : holds > cents && t.goals.stays(money(holds - cents))}
          </p>
        )}
        {asking && felt ? (
          <InBalance disabled={!cents || cents <= 0} onPick={save} />
        ) : (
          <Button type="submit" disabled={!cents || cents <= 0}>
            {t.go.save}
          </Button>
        )}
      </form>
    </>
  );
}
