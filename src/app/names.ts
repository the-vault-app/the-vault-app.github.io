import { isBuiltin } from '../core/categories';
import { isOperation } from '../core/merchants';
import type { Account, Goal, Id, Recurring, Transaction, VaultData } from '../data/model';
import type { Words } from '../i18n/en';

export function accountName({ name, bank, type }: Pick<Account, 'name' | 'bank' | 'type'>, t: Words): string {
  if (name) return name;
  return bank === 'other' ? t.types[type] : t.accountName(t.banks[bank], t.types[type]);
}

export function categoryName(data: VaultData, id: Id, t: Words): string {
  return isBuiltin(id) ? t.categories[id] : (data.category.get(id)?.name ?? t.categories.other);
}

export const goalName = ({ name }: Pick<Goal, 'name'>, t: Words): string => name || t.goals.unnamed;

export function txName(tx: Transaction, data: VaultData, t: Words): string {
  if (tx.merchant === 'quick') return tx.note || (tx.kind === 'income' ? t.income[tx.incomeType ?? 'other'] : categoryName(data, tx.categoryId, t));
  return isOperation(tx.merchant) ? t.operations[tx.merchant] : tx.name;
}

export function repeatName(repeat: Pick<Recurring, 'name' | 'merchant' | 'debtId'>, data: VaultData, t: Words): string {
  if (repeat.name) return repeat.name;
  const debt = repeat.debtId && data.account.get(repeat.debtId);
  if (debt) return t.repeats.cardPayment(accountName(debt, t));
  return repeat.merchant && isOperation(repeat.merchant) ? t.operations[repeat.merchant] : t.repeats.form;
}
