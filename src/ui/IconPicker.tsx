import { cx, Tile } from './bits';
import { iconNamed } from './icons';

/** One icon out of a few. The names are for screen readers. */
export function IconPicker<T extends string>({ label, options, names, value, onChange }: { label: string; options: readonly T[]; names: Record<T, string>; value: string; onChange: (icon: T) => void }) {
  return (
    <>
      <p className="note">{label}</p>
      <Tile className="icons" role="radiogroup" aria-label={label}>
        {options.map((option) => {
          const Icon = iconNamed(option);
          return (
            <button key={option} type="button" role="radio" aria-checked={value === option} aria-label={names[option]} className={cx('disc', value === option && 'on')} onClick={() => onChange(option)}>
              <Icon size={20} strokeWidth={1.9} aria-hidden />
            </button>
          );
        })}
      </Tile>
    </>
  );
}
