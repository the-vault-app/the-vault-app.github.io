import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { categoryName } from '../app/names';
import { CATEGORIES } from '../core/categories';
import type { Id, VaultData } from '../data/model';
import { cx } from './bits';
import { iconOf } from './icons';

export const categoryIds = (data: VaultData): Id[] => [...CATEGORIES.map(({ id }) => id), ...[...data.category.values()].sort((a, b) => a.order - b.order).map(({ id }) => id)];

/** Every category, always in the same place so your thumb learns where they are. */
export function CategoryGrid({ value, onPick, only }: { value?: Id | undefined; onPick: (id: Id) => void; only?: readonly Id[] }) {
  const { data } = useApp();
  const { t } = useLang();
  return (
    <div className="cats">
      {(only ?? categoryIds(data)).map((id) => {
        const Icon = iconOf(data, id);
        return (
          <button key={id} type="button" className={cx('cat', value === id && 'on')} aria-pressed={value === undefined ? undefined : value === id} onClick={() => onPick(id)}>
            <span className="disc" aria-hidden>
              <Icon size={20} strokeWidth={1.9} />
            </span>
            <span>{categoryName(data, id, t)}</span>
          </button>
        );
      })}
    </div>
  );
}
