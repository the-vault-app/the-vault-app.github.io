import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useLang } from '../app/lang';
import { addCategory, deleteCategory, editCategory } from '../data/actions';
import type { Category } from '../data/model';
import { Button, cx, Disc, Row, Tile } from '../ui/bits';
import { Fields, TextField } from '../ui/fields';
import { iconNamed, OWN_ICONS } from '../ui/icons';
import { Sheet } from '../ui/Sheet';

export function CategoriesSheet({ onClose }: { onClose: () => void }) {
  const { data } = useApp();
  const { t } = useLang();
  const [editing, setEditing] = useState<Category | 'new' | null>(null);
  const own = [...data.category.values()].sort((a, b) => a.order - b.order);
  return (
    <Sheet title={editing === 'new' ? t.category.add : t.category.title} onClose={onClose}>
      {editing ? (
        <CategoryForm old={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
      ) : (
        <>
          {own.length ? (
            <Tile className="rows">
              {own.map((category) => (
                <Row key={category.id} icon={<Disc icon={iconNamed(category.icon)} />} title={category.name} chevron onClick={() => setEditing(category)} />
              ))}
            </Tile>
          ) : (
            <p className="mute">{t.category.empty}</p>
          )}
          <Button onClick={() => setEditing('new')}>
            <Plus size={18} aria-hidden />
            {t.category.add}
          </Button>
        </>
      )}
    </Sheet>
  );
}

function CategoryForm({ old, onDone }: { old: Category | null; onDone: () => void }) {
  const { act } = useApp();
  const { t } = useLang();
  const [name, setName] = useState(old?.name ?? '');
  const [icon, setIcon] = useState<string>(old?.icon ?? OWN_ICONS[0]);
  const ready = name.trim().length > 0;
  const save = () => {
    const values = { name: name.trim(), icon };
    void act((data) => (old ? editCategory(data, old.id, values) : addCategory(data, values)), t.category.saved).then((saved) => saved && onDone());
  };
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) save();
      }}
    >
      <Fields>
        <TextField label={t.category.name} value={name} onChange={setName} maxLength={20} focus />
      </Fields>
      <p className="note">{t.category.icon}</p>
      <Tile className="icons" role="radiogroup" aria-label={t.category.icon}>
        {OWN_ICONS.map((option) => {
          const Icon = iconNamed(option);
          return (
            <button key={option} type="button" role="radio" aria-checked={icon === option} aria-label={t.category.icons[option]} className={cx('disc', icon === option && 'on')} onClick={() => setIcon(option)}>
              <Icon size={20} strokeWidth={1.9} aria-hidden />
            </button>
          );
        })}
      </Tile>
      <Button type="submit" disabled={!ready}>
        {t.go.save}
      </Button>
      {old && (
        <>
          <p className="note">{t.category.removeText}</p>
          <Button kind="danger" onClick={() => void act((data) => deleteCategory(data, old.id), t.category.removed).then((saved) => saved && onDone())}>
            {t.category.remove}
          </Button>
        </>
      )}
      <Button kind="plain" onClick={onDone}>
        {t.go.back}
      </Button>
    </form>
  );
}
