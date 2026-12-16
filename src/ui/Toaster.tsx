import { useEffect, useRef } from 'react';
import { buzz } from '../app/prefs';
import { hideToast, useToast } from '../app/toast';

export function Toaster() {
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A popover sits on top of everything, open sheets included.
    const element = box.current;
    if (!element) return;
    if (element.matches(':popover-open')) element.hidePopover();
    if (toast) element.showPopover();
  }, [toast]);
  return (
    <div ref={box} popover="manual" className="toast" role="status">
      {toast && (
        <>
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                buzz();
                toast.action!.run();
                hideToast();
              }}
            >
              {toast.action.label}
            </button>
          )}
        </>
      )}
    </div>
  );
}
