import { useSyncExternalStore } from 'react';

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void } | undefined;
}

let current: Toast | null = null;
let count = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function hideToast(): void {
  clearTimeout(timer);
  current = null;
  emit();
}

export function toast(text: string, action?: Toast['action']): void {
  clearTimeout(timer);
  current = { id: ++count, text, action };
  timer = setTimeout(hideToast, action ? 6000 : 3200);
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useToast = (): Toast | null => useSyncExternalStore(subscribe, () => current);
