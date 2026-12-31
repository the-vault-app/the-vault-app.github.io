import { ChartPie, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { categoryName } from '../app/names';
import { go, useView } from '../app/router';
import { type BudgetStatus, suggestBudget } from '../core/budgets';
import { type Cents, sum } from '../core/money';
import { setBudget } from '../data/actions';
import type { Budget, Id } from '../data/model';
import { Button, cx, Disc, Empty, IconButton, Meter, Row, Section, Segmented, Tile } from '../ui/bits';
import { CategoryGrid, categoryIds } from '../ui/CategoryGrid';
import { Fields, MoneyField } from '../ui/fields';
import { iconOf } from '../ui/icons';
import { Sheet, useClose } from '../ui/Sheet';
import { Goals } from './goals';
import { byPressure } from './home';
import { Wishes } from './wishes';

/** Not worth a budget below this much a month. */
const WORTH_IT = 2000;
const IDEAS = 4;

const VIEWS = ['limits', 'goals', 'wishes'] as const;
type View = (typeof VIEWS)[number];
/** What the + at the top adds, in each. */
const ADDS = { limits: 'budget', goals: 'goal', wishes: 'wish' } as const;

export function Budgets() {
  const { open } = useApp();
  const { t } = useLang();
  const named = useView();
  const view: View = VIEWS.find((one) => one === named) ?? 'limits';
  const add = { limits: t.budgets.add, goals: t.goals.add, wishes: t.wishes.add }[view];
  const names = { limits: t.goals.limits, goals: t.goals.goals, wishes: t.wishes.wishes };
  return (
    <>
      <header className="top">
        <h1>{t.budgets.title}</h1>
        <IconButton icon={Plus} label={add} onClick={() => open({ sheet: ADDS[view] })} />
      </header>
      <Segmented label={t.goals.show} value={view} options={VIEWS.map((value) => ({ value, label: names[value] }))} onChange={(next) => go('budgets', next === 'limits' ? '' : next)} />
      {view === 'goals' ? <Goals /> : view === 'wishes' ? <Wishes /> : <Limits />}
    </>
  );
}

function Limits() {
  const { data, summary, today, open, act } = useApp();
  const { t, dollars, date } = useLang();
  const { budgets, usualMonth } = summary;
  const ideas = useMemo(() => {
    const taken = new Set(budgets.map(({ budget }) => budget.categoryId));
    return categoryIds(data)
      .filter((id) => !taken.has(id) && !['debt', 'fees', 'other'].includes(id))
      .map((id) => ({ id, usual: usualMonth(id) ?? 0 }))
      .filter(({ usual }) => usual >= WORTH_IT)
      .sort((a, b) => b.usual - a.usual)
      .slice(0, IDEAS);
  }, [data, budgets, usualMonth]);
  const group = (period: Budget['period']) => budgets.filter(({ budget }) => budget.period === period).sort(byPressure);

  return (
    <>
      {budgets.length === 0 && (
        <Empty icon={ChartPie} title={t.budgets.empty} text={t.budgets.emptyText}>
          <Button onClick={() => open({ sheet: 'budget' })}>{t.budgets.add}</Button>
        </Empty>
      )}
      <Group title={date(today, 'month')} budgets={group('month')} />
      <Group title={t.budgets.thisWeek} budgets={group('week')} />
      {ideas.length > 0 && (
        <Section title={t.budgets.ideas}>
          <Tile className="rows">
            {ideas.map(({ id, usual }) => {
              const limit = suggestBudget(usual);
              return (
                <Row
                  key={id}
                  icon={<Disc icon={iconOf(data, id)} />}
                  title={categoryName(data, id, t)}
                  sub={t.budgets.usualShort(dollars(usual))}
                  value={
                    <Button kind="glass" small aria-label={`${t.budgets.add}: ${categoryName(data, id, t)}, ${dollars(limit)}`} onClick={() => void act((current) => setBudget(current, id, limit, 'month', Date.now()), t.budgets.saved)}>
                      <Plus size={15} aria-hidden />
                      {dollars(limit)}
                    </Button>
                  }
                />
              );
            })}
          </Tile>
        </Section>
      )}
    </>
  );
}

function Group({ title, budgets }: { title: string; budgets: BudgetStatus[] }) {
  const { data, open } = useApp();
  const { t, dollars } = useLang();
  if (!budgets.length) return null;
  const spent = sum(budgets.map((status) => status.spent));
  const limit = sum(budgets.map(({ budget }) => budget.cents));
  return (
    <Section title={title} aside={<span className="num">{t.budgets.of(dollars(spent), dollars(limit))}</span>}>
      <Tile className="rows">
        {budgets.map(({ budget, spent: used, left }) => {
          const name = categoryName(data, budget.categoryId, t);
          const Icon = iconOf(data, budget.categoryId);
          return (
            <button key={budget.id} type="button" className="row" onClick={() => open({ sheet: 'budget', categoryId: budget.categoryId })}>
              <Disc icon={Icon} />
              <span className="budget">
                <span className="between">
                  <span className="row-title">{name}</span>
                  <span className={cx('small', left < 0 ? 'alert' : 'mute')}>{left < 0 ? t.budgets.over(dollars(-left)) : t.budgets.left(dollars(left))}</span>
                </span>
                <Meter used={used} limit={budget.cents} label={name} />
                <span className="mute small num">{t.budgets.of(dollars(used), dollars(budget.cents))}</span>
              </span>
            </button>
          );
        })}
      </Tile>
    </Section>
  );
}

export function BudgetSheet({ categoryId, onClose }: { categoryId?: Id | undefined; onClose: () => void }) {
  const { data, summary } = useApp();
  const { t } = useLang();
  const [chosen, setChosen] = useState(categoryId);
  const free = categoryIds(data).filter((id) => !summary.budgets.some(({ budget }) => budget.categoryId === id));
  return (
    <Sheet title={chosen ? categoryName(data, chosen, t) : t.budgets.add} onClose={onClose}>
      {chosen ? (
        <BudgetForm key={chosen} categoryId={chosen} />
      ) : free.length ? (
        <>
          <p className="mute">{t.budgets.choose}</p>
          <CategoryGrid only={free} onPick={setChosen} />
        </>
      ) : (
        <p className="mute">{t.budgets.allSet}</p>
      )}
    </Sheet>
  );
}

function BudgetForm({ categoryId }: { categoryId: Id }) {
  const { data, summary, act } = useApp();
  const { t, dollars } = useLang();
  const close = useClose();
  const [old] = useState(() => [...data.budget.values()].find((budget) => budget.categoryId === categoryId));
  const usual = useMemo(() => summary.usualMonth(categoryId), [summary, categoryId]);
  const [cents, setCents] = useState<Cents | null>(old?.cents ?? (usual ? suggestBudget(usual) : null));
  const [period, setPeriod] = useState<Budget['period']>(old?.period ?? 'month');
  const save = (limit: Cents, said: string) => void act((current) => setBudget(current, categoryId, limit, period, Date.now()), said).then((saved) => saved && close());
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (cents && cents > 0) save(cents, t.budgets.saved);
      }}
    >
      <Fields>
        <MoneyField label={t.budgets.limit} hint={usual ? t.budgets.usual(dollars(usual)) : undefined} value={cents} onChange={setCents} focus={!old} />
      </Fields>
      <p className="note">{t.budgets.period}</p>
      <Segmented
        label={t.budgets.period}
        value={period}
        options={[
          { value: 'month', label: t.budgets.month },
          { value: 'week', label: t.budgets.week },
        ]}
        onChange={setPeriod}
      />
      <Button type="submit" disabled={!(cents && cents > 0)}>
        {t.go.save}
      </Button>
      {old && (
        <Button kind="danger" onClick={() => save(0, t.budgets.removed)}>
          {t.budgets.remove}
        </Button>
      )}
    </form>
  );
}
