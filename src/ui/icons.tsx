import {
  Baby, BedDouble, Book, BriefcaseBusiness, Bus, Car, Coffee, CreditCard, Dumbbell, Ellipsis, Fuel, Gamepad2, Gift, GraduationCap, Hammer, HandCoins, HeartPulse, House,
  Landmark, Laptop, Leaf, type LucideIcon, Monitor, Music, PawPrint, PiggyBank, Plane, Receipt, Repeat2, Scissors, Shirt, ShoppingBag, ShoppingBasket, Smartphone, Snowflake, Star, Utensils, Wallet, Wine,
} from 'lucide-react';
import { CATEGORIES } from '../core/categories';
import type { AccountType, Goal, Id, VaultData } from '../data/model';

const ICONS: Record<string, LucideIcon> = {
  basket: ShoppingBasket, fork: Utensils, fuel: Fuel, car: Car, home: House, phone: Smartphone, repeat: Repeat2, bag: ShoppingBag, heart: HeartPulse, game: Gamepad2, wine: Wine, plane: Plane,
  gift: Gift, bank: Landmark, receipt: Receipt, dots: Ellipsis,
  // Extra choices for your own categories.
  paw: PawPrint, baby: Baby, shirt: Shirt, tools: Hammer, music: Music, book: Book, school: GraduationCap, gym: Dumbbell, coffee: Coffee, hair: Scissors, plant: Leaf, star: Star, work: BriefcaseBusiness,
  laptop: Laptop, bus: Bus, bed: BedDouble,
  // And for your goals.
  piggy: PiggyBank, pc: Monitor, snow: Snowflake,
};

export const OWN_ICONS = ['star', 'paw', 'baby', 'shirt', 'tools', 'music', 'book', 'school', 'gym', 'coffee', 'hair', 'plant', 'work', 'laptop', 'bus', 'bed'] as const;
export type OwnIcon = (typeof OWN_ICONS)[number];

export const iconOf = (data: VaultData, categoryId: Id): LucideIcon =>
  ICONS[CATEGORIES.find(({ id }) => id === categoryId)?.icon ?? data.category.get(categoryId)?.icon ?? 'dots'] ?? Ellipsis;

export const GOAL_ICONS = ['piggy', 'pc', 'laptop', 'phone', 'game', 'car', 'snow', 'plane', 'home', 'gift', 'tools', 'star'] as const;
export type GoalIcon = (typeof GOAL_ICONS)[number];

export const iconNamed = (name: string): LucideIcon => ICONS[name] ?? Ellipsis;

export const goalIcon = ({ icon = 'piggy' }: Pick<Goal, 'icon'>): LucideIcon => iconNamed(icon);

export const ACCOUNT_ICONS: Record<AccountType, LucideIcon> = { chequing: Landmark, savings: PiggyBank, cash: Wallet, card: CreditCard, tfsa: Leaf, loan: HandCoins };
