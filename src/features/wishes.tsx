import { Hourglass, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import type { Cents } from '../core/money';
import { shelf, WAIT, wishViews } from '../core/wishes';
import { perHour } from '../core/worth';
import type { Id, Wish } from '../data/model';
import { leaveWish, removeWish, saveWish } from '../data/wishes';
import { Button, CountUp, Disc, Empty, Row, Tile } from '../ui/bits';
import { Fields, MoneyField, TextField } from '../ui/fields';
import { Sheet, useClose } from '../ui/Sheet';
import { Change, useShort } from './effect';
import { useWorth } from './worth';

/** The third part of the Budgets tab: things you want, kept apart until you decide. */
export function Wishes() {
  const { data, summary, today, open } = useApp();
  const { t, dollars } = useLang();
  const short = useShort();
  const worth = useWorth();
  const views = wishViews(data.wish.values(), summary, Date.now());
  const left = shelf(data.wish.values(), today);
  const inHours = !summary.settings.worthOff && perHour(summary.settings) !== null;
  return (
    <>
      {left.count > 0 && (
        <Tile className="stat">
          <p className="mute small">{t.wishes.shelf}</p>
          <p className="mid wide">
            <CountUp value={left.cents} format={dollars} />
          </p>
          <p className="mute small">{t.wishes.shelfText(left.count)}</p>
        </Tile>
      )}
      {views.length ? (
        <>
          <Tile className="rows">
            {views.map(({ wish, ready, hours }) => (
              <Row
                key={wish.id}
                icon={<Disc icon={ready ? Sparkles : Hourglass} tone={ready ? 'gold' : 'quiet'} />}
                title={wish.name}
                sub={ready ? t.wishes.ready : t.wishes.hours(hours)}
                value={short(wish.cents)}
                valueSub={worth(wish.cents)}
                onClick={() => open({ sheet: 'wish', id: wish.id })}
              />
            ))}
          </Tile>
          <Button kind="glass" onClick={() => open({ sheet: 'wish' })}>
            {t.wishes.add}
          </Button>
          <p className="note">{inHours ? t.wishes.noteHours : t.wishes.note}</p>
        </>
      ) : (
        <Empty icon={Hourglass} title={t.wishes.empty} text={t.wishes.emptyText}>
          <Button onClick={() => open({ sheet: 'wish' })}>{t.wishes.add}</Button>
        </Empty>
      )}
      {!inHours && !summary.settings.worthOff && (
        <Button kind="plain" onClick={() => open({ sheet: 'worth' })}>
          {t.worth.title}
        </Button>
      )}
    </>
  );
}

/** "Not anymore", from Home or from the wish itself. */
export function useLeave() {
  const { act } = useApp();
  const { t } = useLang();
  const short = useShort();
  return (wish: Wish) => act((data) => leaveWish(data, wish.id, Date.now()), t.wishes.left(short(wish.cents)));
}

export interface WishDraft {
  name?: string | undefined;
  cents?: Cents | undefined;
}

export function WishSheet({ id, draft, onClose }: { id?: Id | undefined; draft?: WishDraft | undefined; onClose: () => void }) {
  const { data } = useApp();
  const { t } = useLang();
  const wish = id ? data.wish.get(id) : undefined;
  // Kept on screen while the sheet slides away.
  const [shown, setShown] = useState(wish);
  if (wish && wish !== shown) setShown(wish);
  if (id && !shown) return null;
  return (
    <Sheet title={shown ? shown.name : t.wishes.add} onClose={onClose}>
      {shown ? <Decide wish={shown} /> : <WishForm draft={draft} />}
    </Sheet>
  );
}

function WishForm({ wish, draft = {} }: { wish?: Wish; draft?: WishDraft | undefined }) {
  const { act, now } = useApp();
  const { t } = useLang();
  const close = useClose();
  const [name, setName] = useState(wish?.name ?? draft.name ?? '');
  const [cents, setCents] = useState<Cents | null>(wish?.cents ?? draft.cents ?? null);
  const ready = !!name.trim() && !!cents && cents > 0;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void act((data) => saveWish(data, { name, cents }, now(), wish?.id), wish ? t.wishes.changed : t.wishes.saved).then((saved) => saved && close());
      }}
    >
      <Fields>
        <TextField label={t.wishes.name} value={name} onChange={setName} placeholder={t.wishes.nameHint} maxLength={24} focus={!wish} />
        <MoneyField label={t.wishes.price} value={cents} onChange={setCents} />
      </Fields>
      {!wish && !!cents && cents > 0 && <After cents={cents} />}
      {!wish && <p className="note">{t.wishes.rule}</p>}
      <Button type="submit" disabled={!ready}>
        {wish ? t.go.save : t.wishes.wait}
      </Button>
    </form>
  );
}

/** What it would do to your week, and what that price means. */
function After({ cents }: { cents: Cents }) {
  const { summary } = useApp();
  const { t, dollars } = useLang();
  const worth = useWorth()(cents);
  const { safe } = summary.week;
  const covers = cents <= safe;
  return (
    <Tile className="effect">
      {worth && <Change label={t.wishes.costs} before={null} after={worth} />}
      {covers && <Change label={t.planner.week} before={dollars(safe)} after={dollars(safe - cents)} />}
      {!covers && <p className="small warn">{t.wishes.tooMuch(dollars(safe))}</p>}
    </Tile>
  );
}

function Decide({ wish }: { wish: Wish }) {
  const { summary, act, open } = useApp();
  const { t, money } = useLang();
  const close = useClose();
  const leave = useLeave();
  const [editing, setEditing] = useState(false);
  const [{ ready, hours, covers }] = useState(() => wishViews([wish], summary, Date.now())[0] ?? { ready: true, hours: Math.ceil(WAIT / 3_600_000), covers: true });
  if (editing) return <WishForm wish={wish} />;
  const next = (request: Parameters<typeof open>[0]) => {
    close();
    open(request);
  };
  const buy = (
    <Button key="buy" kind={ready && covers ? 'main' : 'glass'} onClick={() => next({ sheet: 'quick', wish: wish.id })}>
      {t.wishes.buy}
    </Button>
  );
  const save = (
    <Button key="save" kind={covers ? 'glass' : 'main'} onClick={() => next({ sheet: 'goal', wish: wish.id })}>
      {t.wishes.goal}
    </Button>
  );
  return (
    <>
      <div className="owes">
        <div>
          <p className="mute small">{ready ? t.wishes.ready : t.wishes.hours(hours)}</p>
          <p className="mid num">{money(wish.cents)}</p>
        </div>
      </div>
      <After cents={wish.cents} />
      {ready && covers ? buy : save}
      {ready && (covers ? save : buy)}
      <Button kind="glass" onClick={() => void leave(wish).then((saved) => saved && close())}>
        {t.wishes.leave}
      </Button>
      {!ready && buy}
      <Button kind="plain" onClick={() => setEditing(true)}>
        {t.wishes.edit}
      </Button>
      <Button
        kind="danger"
        onClick={() => {
          void act((data) => removeWish(data, wish.id), t.wishes.removed);
          close();
        }}
      >
        {t.wishes.remove}
      </Button>
    </>
  );
}
