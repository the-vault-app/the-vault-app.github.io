/** Built-in categories. Names are translated; icons are looked up by the screens. */
export const CATEGORIES = [
  { id: 'groceries', icon: 'basket', essential: true },
  { id: 'eating', icon: 'fork', essential: false },
  { id: 'transport', icon: 'fuel', essential: true },
  { id: 'car', icon: 'car', essential: true },
  { id: 'home', icon: 'home', essential: true },
  { id: 'phone', icon: 'phone', essential: true },
  { id: 'subs', icon: 'repeat', essential: false },
  { id: 'shopping', icon: 'bag', essential: false },
  { id: 'health', icon: 'heart', essential: true },
  { id: 'fun', icon: 'game', essential: false },
  { id: 'alcohol', icon: 'wine', essential: false },
  { id: 'travel', icon: 'plane', essential: false },
  { id: 'gifts', icon: 'gift', essential: false },
  { id: 'debt', icon: 'bank', essential: true },
  { id: 'fees', icon: 'receipt', essential: true },
  { id: 'other', icon: 'dots', essential: false },
] as const;

export type BuiltinCategory = (typeof CATEGORIES)[number]['id'];

/** What you can't do without. Your own categories never are. */
export const isEssential = (id: string): boolean => CATEGORIES.some((category) => category.id === id && category.essential);

export const isBuiltin = (id: string): id is BuiltinCategory => CATEGORIES.some((category) => category.id === id);
