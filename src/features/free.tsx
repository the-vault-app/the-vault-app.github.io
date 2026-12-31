import { Check, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { categoryName } from '../app/names';
import { isEssential } from '../core/categories';
import { type NoSpend, noSpendOf, START_WITH } from '../core/nospend';
import { quietDay, setNoSpend } from '../data/habits';
import type { Id } from '../data/model';
import { Button, Chip, cx, Row, Section, Tile } from '../ui/bits';
import { categoryIds } from '../ui/CategoryGrid';
import { Sheet, useClose } from '../ui/Sheet';

/** Null while you don't follow them. */
function useFree(): NoSpend | null {
  const { data, summary } = useApp();
  return noSpendOf(data, summary);
}

/** The week as seven dots. */
function Days({ week }: Pick<NoSpend, 'week'>) {
  const { t, date } = useLang();
  return (
    <span className="days">
      {week.map(({ date: day, state }) => (
        <span key={day} className={cx('day', state)}>
          <span aria-hidden>{date(day, 'weekday').slice(0, 1).toUpperCase()}</span>
          <i aria-hidden>{state === 'quiet' && <Check size={15} strokeWidth={2.6} />}</i>
          <span className="sr">{`${date(day, 'weekday')}: ${t.free.states[state]}. `}</span>
        </span>
      ))}
    </span>
  );
}

function Score({ run, best }: Pick<NoSpend, 'run' | 'best'>) {
  const { t } = useLang();
  return (
    <span className="between small">
      <span>{t.free.run(run)}</span>
      {best > 0 && <span className="mute num">{t.free.best(best)}</span>}
    </span>
  );
}

export function FreeTile() {
  const { open } = useApp();
  const { t } = useLang();
  const free = useFree();
  if (!free) return null;
  return (
    <button type="button" className="tile budgets free" style={{ '--i': 3 }} onClick={() => open({ sheet: 'free' })}>
      <span className="between mute small">
        {t.free.title}
        <ChevronRight size={17} aria-hidden />
      </span>
      <Days week={free.week} />
      <Score run={free.run} best={free.best} />
    </button>
  );
}

export function FreeSheet({ onClose }: { onClose: () => void }) {
  const { t } = useLang();
  return (
    <Sheet title={t.free.title} onClose={onClose}>
      <FreeForm />
    </Sheet>
  );
}

function FreeForm() {
  const { data, summary, today, act } = useApp();
  const { t, date } = useLang();
  const close = useClose();
  const free = useFree();
  const unknown = free?.unknown ?? [];
  const followed = summary.settings.noSpend?.categories;
  const [picked, setPicked] = useState<readonly Id[]>(followed ?? START_WITH);
  const flip = (id: Id) => {
    const next = picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id];
    // Once it's on, each tap counts right away. The last one stays: without any there's nothing to follow.
    if (free && !next.length) return;
    setPicked(next);
    if (free) void act((d) => setNoSpend(d, next, today));
  };
  const finish = (categories: readonly Id[] | null, said: string) => void act((d) => setNoSpend(d, categories, today), said).then((saved) => saved && close());
  return (
    <>
      {free ? (
        <Tile className="budgets">
          <Days week={free.week} />
          <Score run={free.run} best={free.best} />
        </Tile>
      ) : (
        <p className="note">{t.free.intro}</p>
      )}
      {unknown.length > 0 && (
        <Section title={t.free.unknown}>
          <p className="note">{t.free.unknownText}</p>
          <Tile className="rows">
            {unknown.map((day) => (
              <Row
                key={day}
                title={date(day, 'full')}
                value={
                  <Button kind="glass" small aria-label={`${t.free.nothing}, ${date(day, 'full')}`} onClick={() => void act((d) => quietDay(d, day, today))}>
                    {t.free.nothing}
                  </Button>
                }
              />
            ))}
          </Tile>
        </Section>
      )}
      <Section title={t.free.without}>
        <div className="chips">
          {categoryIds(data)
            .filter((id) => !isEssential(id))
            .map((id) => (
              <Chip key={id} on={picked.includes(id)} onClick={() => flip(id)}>
                {categoryName(data, id, t)}
              </Chip>
            ))}
        </div>
      </Section>
      {free ? (
        <Button kind="danger" onClick={() => finish(null, t.free.stopped)}>
          {t.free.stop}
        </Button>
      ) : (
        <Button disabled={!picked.length} onClick={() => finish(picked, t.free.started)}>
          {t.free.start}
        </Button>
      )}
    </>
  );
}
