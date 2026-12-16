import { X } from 'lucide-react';
import { createContext, type PointerEvent, type ReactNode, useCallback, useContext, useId, useLayoutEffect, useRef } from 'react';
import { useLang } from '../app/lang';
import { cx, IconButton } from './bits';

const Close = createContext<() => void>(() => {});
/** Closes the sheet this is in. */
export const useClose = (): (() => void) => useContext(Close);

/** As long as the slide-down in the styles. */
const LEAVING = 280;

interface Props {
  title: ReactNode;
  children: ReactNode;
  /** Buttons that stay in view at the bottom. */
  footer?: ReactNode;
  /** Called once it is out of sight. */
  onClose: () => void;
  tall?: boolean;
}

/** Slides up over the screen. Closes with a swipe down, a tap outside, or the phone's back button. */
export function Sheet({ title, children, footer, onClose, tall }: Props) {
  const { t } = useLang();
  const dialog = useRef<HTMLDialogElement>(null);
  const grip = useRef<{ y: number; at: number } | null>(null);
  const heading = useId();

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    (element.querySelector<HTMLElement>('[data-autofocus]') ?? element).focus();
  }, []);
  const close = useCallback(() => dialog.current?.close(), []);

  const pull = (event: PointerEvent) => {
    if (!grip.current) return 0;
    return Math.max(0, event.clientY - grip.current.y);
  };
  const hold = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if ((event.target as HTMLElement).closest('button')) return;
      grip.current = { y: event.clientY, at: event.timeStamp };
      event.currentTarget.setPointerCapture(event.pointerId);
      dialog.current!.classList.add('held');
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (grip.current) dialog.current!.style.translate = `0 ${pull(event)}px`;
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (!grip.current) return;
      const down = pull(event);
      const speed = down / Math.max(1, event.timeStamp - grip.current.at);
      grip.current = null;
      dialog.current!.classList.remove('held');
      dialog.current!.style.translate = '';
      if (down > 130 || (down > 30 && speed > 0.6)) close();
    },
  };

  return (
    <dialog
      ref={dialog}
      className={cx('sheet', tall && 'tall')}
      tabIndex={-1}
      aria-labelledby={heading}
      onClose={(event) => {
        if (event.target === event.currentTarget) setTimeout(onClose, LEAVING);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <Close value={close}>
        <div className="sheet-in">
          <header className="sheet-head" {...hold} onPointerCancel={hold.onPointerUp}>
            <i aria-hidden />
            <h2 id={heading}>{title}</h2>
            <IconButton icon={X} label={t.go.close} onClick={close} />
          </header>
          <div className="sheet-body">{children}</div>
          {footer && <footer className="sheet-foot">{footer}</footer>}
        </div>
      </Close>
    </dialog>
  );
}
