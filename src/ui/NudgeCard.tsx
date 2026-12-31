import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Disc, Tile } from './bits';

interface Props {
  icon: LucideIcon;
  tone?: 'gold' | 'amber' | 'red' | undefined;
  title: string;
  text?: string | undefined;
  /** Its place in the entrance. */
  i: number;
  children: ReactNode;
}

/** Something Home brings up, with its answers. */
export function NudgeCard({ icon, tone = 'gold', title, text, i, children }: Props) {
  return (
    <Tile i={i} className="nudge">
      <Disc icon={icon} tone={tone} />
      <div>
        <h2>{title}</h2>
        {text && <p className="mute small">{text}</p>}
        <div className="chips">{children}</div>
      </div>
    </Tile>
  );
}
