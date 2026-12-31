import type { IncomeType, TxKind } from '../data/model';
import type { BuiltinCategory } from './categories';
import { HINTS, KNOWN } from './merchantList';
import type { Cents } from './money';
import { fold } from './text';

/** One statement line, before anyone made sense of it. */
export interface BankLine {
  type: string;
  text: string;
  cents: Cents;
  card: boolean;
}

export interface Identity {
  name: string;
  /** Groups the same merchant together, whatever the branch. */
  merchant: string;
  kind: TxKind;
  category: BuiltinCategory;
  incomeType?: IncomeType;
  unsure?: boolean;
  subscription: boolean;
  reversal?: boolean;
}

/** Operations without a merchant. Screens translate these names, and "always do this" makes no sense for them. */
export const OPERATIONS = [
  'card-payment',
  'interac-in',
  'interac-out',
  'cash-out',
  'transfer-in',
  'transfer-out',
  'deposit',
  'withdrawal',
  'cheque',
  'interest',
  'fee',
  'adjustment',
  'quick',
] as const;
export type Operation = (typeof OPERATIONS)[number];
export const isOperation = (merchant: string): merchant is Operation => (OPERATIONS as readonly string[]).includes(merchant);

const PROVINCES = 'ab|bc|mb|nb|nl|ns|nt|nu|on|pe|qc|pq|sk|yt';
// "QCCA", "ONCA", "Pqca", "CAUS", or a lone province or country at the very end.
const REGION = new RegExp(`(?:(?:${PROVINCES}) ?(?:ca|can)|[a-z]{2} ?usa?|(?<= )(?:${PROVINCES})|(?<= )(?:ca|us|gb|ie|se|lu|nl|de|fr|hk|sg|cn))$`, 'i');
const CITY_START = /^(saint|sainte|st|ste|mont|trois|new|notre|val|vieux|north|south|east|west|ville|lac|la|le|les)$/i;

const capitalize = (text: string) => text.toLowerCase().replace(/(^|[\s'&-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());

/** Turns "Xpos Quincaillerie Bidule 204 Magog QCCA" into "Quincaillerie Bidule". */
function shopName(text: string): string {
  let rest = text.replace(/\s+/g, ' ').trim();
  const region = REGION.exec(rest);
  if (region) rest = rest.slice(0, region.index).trim();
  rest = rest
    .replace(/\+?\d[\d -]{6,}\d/g, ' ') // phone and order numbers
    .replace(/#\s*\d+/g, ' ') // branch numbers
    .replace(/(?<=\s|^)[a-z]*\d{3,}[a-z\d]*(?=\s|$)/gi, ' ')
    .replace(/\s\S+\.(com|ca|co|org|net|or)\b\S*$/i, ' ') // web addresses
    .replace(/\s+/g, ' ')
    .trim();
  const words = rest.split(' ').filter(Boolean);
  if (region && words.length > 1) {
    const city = fold(words.pop()!);
    while (words.length > 1 && (fold(words.at(-1)!) === city || CITY_START.test(words.at(-1)!))) words.pop();
  }
  const name = words
    .filter((word, i) => i === 0 || !/^\d+$/.test(word))
    .join(' ')
    .replace(/^[\s*./-]+|[\s*./-]+$/g, '')
    .replace(/(\s+(de|du|des|la|le|les|et|and|of|the|au|aux))+$/i, '');
  return name === name.toUpperCase() || name === name.toLowerCase() ? capitalize(name) : name;
}

const PREFIX = /^(?:xpos|opos|pos|idp)\s+/i;
const MIDDLEMAN = /^(?:(?:paypal|pp|sq|sqc|tst|sp|zettle|ls|fs|py)\s*\*\s*|cf\s+-\s+)/i;

function merchantOf(raw: string): Pick<Identity, 'name' | 'merchant' | 'category' | 'subscription'> {
  const text = raw
    .replace(PREFIX, '')
    .replace(/^\d+[.,]\d{2}\s+/, '')
    .replace(MIDDLEMAN, '')
    .trim();
  const folded = fold(text);
  const known = KNOWN.find(([, , pattern]) => pattern.test(folded));
  if (known) return { name: known[0], merchant: fold(known[0]), category: known[1], subscription: known[3] === 'sub' };
  const name = shopName(text) || text || raw;
  const hint = HINTS.find(([, pattern]) => pattern.test(folded));
  const merchant = fold(name)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return { name, merchant: merchant || 'unknown', category: hint?.[0] ?? 'other', subscription: false };
}

const BENEFITS =
  /\b(cnesst|csst|saaq|ramq|rrq|qpp|rqap|qpip|assurance-? ?emploi|employment insurance|revenu quebec|gouv\w*|government|canada (fed|pro|rit|acce|carbon|child|workers|ei)|gst|tps|tvh|solidarite|allocation|retraite quebec|aide sociale|invalidite|disability)\b/;
const CARD_PAYMENT =
  /pment crt|carte crd|(paiement|pmt|pment|payment).{0,24}(carte|crt|visa|mastercard|credit card|card)|(visa|mastercard|credit card|cr\. card).{0,24}(payment|paiement|pmt)/;
const REVERSED = /redressement|correction|reversal|remboursement|refund|annulation|^retour (pdv|point|achat|d'achat)/;

/** Says what a statement line is: who it was, what kind of money, and the likely category. */
export function identify({ type, text, cents, card }: BankLine): Identity {
  const operation = fold(type);
  const all = fold(`${type} ${text}`);
  const into = cents > 0;
  const shop = merchantOf(text || type);
  const as = (merchant: Operation, kind: TxKind, more: Partial<Identity> = {}): Identity => ({
    name: text || type || merchant,
    merchant,
    kind,
    category: 'other',
    subscription: false,
    ...more,
  });

  if (/\b(interets?|interest)\b/.test(all)) {
    return into && !card ? as('interest', 'income', { incomeType: 'other' }) : as('interest', 'expense', { category: 'fees' });
  }
  if (card) {
    if (into && /paiement|payment|transit|merci|thank you|versement/.test(all)) return as('card-payment', 'transfer');
    if (/\b(frais|fees?)\b/.test(all)) return as('fee', 'expense', { category: 'fees' });
    return { ...shop, kind: 'expense', ...(into && { reversal: true }) };
  }

  if (CARD_PAYMENT.test(all)) return as('card-payment', 'transfer');
  if (REVERSED.test(operation)) return { ...shop, kind: 'expense', reversal: true };
  if (/interac/.test(all) && /virement|transfer/.test(all)) {
    return into ? as('interac-in', 'income', { incomeType: 'other', unsure: true }) : as('interac-out', 'expense');
  }
  if (/wealthsimple|questrade|\b(celi|tfsa|reer|rrsp)\b/.test(all)) {
    return { ...shop, name: /wealthsimple/.test(all) ? 'Wealthsimple' : shop.name, kind: 'transfer' };
  }
  if (/\btf \d|\b(online transfer|virement|transfert?|trnsfr)\b/.test(all)) return as(into ? 'transfer-in' : 'transfer-out', 'transfer');

  if (!into) {
    if (/\b(gab|guichet|abm|atm|cash withdrawal)\b/.test(all)) return as('cash-out', 'transfer');
    if (/\b(frais|service charge|monthly fee|plan fee|nsf|overdraft|decouvert)\b/.test(operation)) return as('fee', 'expense', { category: 'fees' });
    if (/\b(cheque|chq)\b/.test(operation)) return as('cheque', 'expense');
    return text ? { ...shop, kind: 'expense' } : as('withdrawal', 'expense');
  }

  if (BENEFITS.test(all)) return { ...shop, kind: 'income', incomeType: 'benefits' };
  if (/\b(paie|payroll|salaire|salary|pay)\b/.test(all)) return { ...shop, kind: 'income', incomeType: 'pay' };
  if (/\b(ebay|shopify|stripe|paypal|etsy|kijiji)/.test(all)) return { ...shop, kind: 'income', incomeType: 'side', subscription: false };
  if (/achat|purchase/.test(operation)) return { ...shop, kind: 'expense', reversal: true };
  if (!text) return as('deposit', 'income', { incomeType: 'other', unsure: true });
  return { ...shop, kind: 'income', incomeType: 'other', unsure: true, subscription: false };
}
