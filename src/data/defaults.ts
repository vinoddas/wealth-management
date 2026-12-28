import type {
  Account,
  CategorizationRule,
  Category,
  MonthlyBudget,
  NetWorthSnapshot,
  Transaction,
} from '../types';

export const DEFAULT_CATEGORY_GROUPS = [
  'Living',
  'Food & Drink',
  'Family',
  'Lifestyle',
  'Income',
  'Transfers',
  'Needs Triage',
] as const;

export const CATEGORY_COLOR_PRESETS = [
  '#3b82f6',
  '#06b6d4',
  '#6366f1',
  '#10b981',
  '#22c55e',
  '#8b5cf6',
  '#ec4899',
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#14b8a6',
  '#94a3b8',
];

export const DEFAULT_CATEGORIES: Omit<Category, 'id' | 'ownerId'>[] = [
  { slug: 'housing', name: 'Housing', group: 'Living', defaultType: 'expense', color: '#3b82f6', sortOrder: 1 },
  { slug: 'utilities', name: 'Utilities', group: 'Living', defaultType: 'expense', color: '#60a5fa', sortOrder: 2 },
  { slug: 'groceries', name: 'Groceries', group: 'Food & Drink', defaultType: 'expense', color: '#10b981', sortOrder: 3 },
  { slug: 'dining', name: 'Dining Out', group: 'Food & Drink', defaultType: 'expense', color: '#34d399', sortOrder: 4 },
  { slug: 'kids', name: 'Kids', group: 'Family', defaultType: 'expense', color: '#06b6d4', sortOrder: 5 },
  { slug: 'kids_education', name: 'Kids Education', group: 'Family', defaultType: 'expense', color: '#6366f1', sortOrder: 6 },
  { slug: 'transport', name: 'Transport', group: 'Lifestyle', defaultType: 'expense', color: '#8b5cf6', sortOrder: 7 },
  { slug: 'shopping', name: 'Shopping', group: 'Lifestyle', defaultType: 'expense', color: '#a78bfa', sortOrder: 8 },
  { slug: 'subscriptions', name: 'Subscriptions', group: 'Lifestyle', defaultType: 'expense', color: '#f59e0b', sortOrder: 9 },
  { slug: 'health', name: 'Health & Fitness', group: 'Lifestyle', defaultType: 'expense', color: '#fbbf24', sortOrder: 10 },
  { slug: 'travel', name: 'Travel', group: 'Lifestyle', defaultType: 'expense', color: '#ec4899', sortOrder: 11 },
  { slug: 'uncategorized', name: 'Uncategorized', group: 'Needs Triage', defaultType: 'expense', color: '#f97316', sortOrder: 12 },
  { slug: 'salary', name: 'Salary', group: 'Income', defaultType: 'income', color: '#10b981', sortOrder: 13 },
  { slug: 'side_income', name: 'Side Income', group: 'Income', defaultType: 'income', color: '#22c55e', sortOrder: 14 },
  { slug: 'cc_payment', name: 'Credit Card Payment', group: 'Transfers', defaultType: 'transfer', color: '#94a3b8', sortOrder: 15 },
  { slug: 'inv_transfer', name: 'Investment Transfer', group: 'Transfers', defaultType: 'transfer', color: '#64748b', sortOrder: 16 },
];

export const DEFAULT_BUDGET_TARGETS_CENTS: Record<string, number> = {
  housing: 245000,
  utilities: 15000,
  groceries: 55000,
  dining: 25000,
  transport: 15000,
  shopping: 25000,
  subscriptions: 7500,
  health: 22000,
  travel: 30000,
};

export function formatCents(cents: number, showDecimals = true): string {
  const abs = Math.abs(cents) / 100;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  });
  return `${cents < 0 ? '-$' : '$'}${formatted}`;
}

export function formatSignedCents(cents: number, showDecimals = true): string {
  if (cents > 0) return `+${formatCents(cents, showDecimals)}`;
  return formatCents(cents, showDecimals);
}

export function getCurrentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, (m || 1) - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, (m || 1) - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

export function computeWealthSummary(accounts: Account[]) {
  let assetsCents = 0;
  let liabilitiesCents = 0;
  let cashCents = 0;
  let investmentsCents = 0;
  let manualCents = 0;
  let creditCents = 0;
  let loansCents = 0;

  for (const a of accounts) {
    if (!a.includeInNetWorth) continue;
    if (a.accountClass === 'asset') {
      assetsCents += a.balanceCents;
      if (a.group === 'Cash') cashCents += a.balanceCents;
      else if (a.group === 'Investments') investmentsCents += a.balanceCents;
      else manualCents += a.balanceCents;
    } else {
      liabilitiesCents += a.balanceCents;
      if (a.group === 'Credit Cards') creditCents += a.balanceCents;
      else loansCents += a.balanceCents;
    }
  }
  return {
    netWorthCents: assetsCents - liabilitiesCents,
    assetsCents,
    liabilitiesCents,
    cashCents,
    investmentsCents,
    manualCents,
    creditCents,
    loansCents,
  };
}

export function computeMonthlyCashFlow(transactions: Transaction[], monthKey?: string) {
  let incomeCents = 0;
  let expenseCents = 0;
  let transferCents = 0;
  const spendByCategory: Record<string, number> = {};

  for (const t of transactions) {
    if (monthKey && t.monthKey !== monthKey) continue;
    if (t.type === 'income') {
      incomeCents += Math.abs(t.amountCents);
    } else if (t.type === 'expense') {
      const abs = Math.abs(t.amountCents);
      expenseCents += abs;
      spendByCategory[t.categoryId] = (spendByCategory[t.categoryId] || 0) + abs;
    } else {
      transferCents += Math.abs(t.amountCents);
    }
  }

  const netCents = incomeCents - expenseCents;
  const savingsRate = incomeCents > 0 ? Math.round((netCents / incomeCents) * 100) : 0;

  return {
    incomeCents,
    expenseCents,
    transferCents,
    netCents,
    savingsRate,
    spendByCategory,
  };
}

// Detect candidate opposite-sign transfer pairs across distinct accounts within +/- 3 days
export function findTransferPairCandidates(transactions: Transaction[]): Set<string> {
  const candidateIds = new Set<string>();
  const nonTransfers = transactions.filter((t) => t.type !== 'transfer');
  for (let i = 0; i < nonTransfers.length; i++) {
    for (let j = i + 1; j < nonTransfers.length; j++) {
      const a = nonTransfers[i];
      const b = nonTransfers[j];
      if (a.accountId === b.accountId) continue;
      if (a.amountCents === -b.amountCents && Math.abs(a.amountCents) >= 5000) {
        const diffDays = Math.abs(
          (new Date(a.date).getTime() - new Date(b.date).getTime()) / (1000 * 60 * 60 * 24)
        );
        if (diffDays <= 3) {
          candidateIds.add(a.id);
          candidateIds.add(b.id);
        }
      }
    }
  }
  return candidateIds;
}

// Parse simple bank CSV exports (Date, Description/Merchant, Amount)
export interface ParsedCsvRow {
  date: string;
  merchant: string;
  rawName: string;
  amountCents: number;
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

function normalizeCsvDate(raw: string): string | null {
  const cleaned = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
  const slash = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slash) {
    const m = slash[1].padStart(2, '0');
    const d = slash[2].padStart(2, '0');
    const y = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    return `${y}-${m}-${d}`;
  }
  const parsed = new Date(cleaned);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

export function parseBankCsv(csvText: string): ParsedCsvRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const dateIdx = headers.findIndex((h) => h.includes('date'));
  const descIdx = headers.findIndex(
    (h) => h.includes('desc') || h.includes('merchant') || h.includes('name') || h.includes('memo')
  );
  const amtIdx = headers.findIndex((h) => h.includes('amount'));
  const debitIdx = headers.findIndex((h) => h.includes('debit'));
  const creditIdx = headers.findIndex((h) => h.includes('credit'));

  const rows: ParsedCsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const dateStr = normalizeCsvDate(cols[dateIdx >= 0 ? dateIdx : 0] || '');
    const rawDesc = (cols[descIdx >= 0 ? descIdx : 1] || '').trim();
    if (!dateStr || !rawDesc) continue;

    let amountNum = 0;
    if (amtIdx >= 0 && cols[amtIdx]) {
      amountNum = Number(cols[amtIdx].replace(/[$,\s]/g, ''));
    } else if (debitIdx >= 0 || creditIdx >= 0) {
      const deb = debitIdx >= 0 ? Number((cols[debitIdx] || '0').replace(/[$,\s]/g, '')) : 0;
      const cred = creditIdx >= 0 ? Number((cols[creditIdx] || '0').replace(/[$,\s]/g, '')) : 0;
      amountNum = cred - Math.abs(deb);
    }
    if (Number.isNaN(amountNum) || amountNum === 0) continue;

    rows.push({
      date: dateStr,
      merchant: rawDesc.slice(0, 160),
      rawName: rawDesc.slice(0, 240),
      amountCents: Math.round(amountNum * 100),
    });
  }
  return rows;
}

// ============================================================================
// Sample Preview / Seed Generator (for read-only visitor preview OR explicit seed)
// ============================================================================
export function buildSampleDataset(ownerId: string): {
  accounts: Account[];
  transactions: Transaction[];
  categories: Category[];
  budget: MonthlyBudget;
  rules: CategorizationRule[];
  snapshots: NetWorthSnapshot[];
} {
  const nowIso = new Date().toISOString();
  const mk = getCurrentMonthKey();

  const d = (day: number) => `${mk}-${String(Math.min(day, 28)).padStart(2, '0')}`;

  const categories: Category[] = DEFAULT_CATEGORIES.map((c) => ({
    ...c,
    id: `${ownerId}_cat_${c.slug}`,
    ownerId,
  }));

  const accounts: Account[] = [
    { id: `${ownerId}_acc_chk`, ownerId, name: 'Chase Total Checking', institution: 'Chase', mask: '4821', group: 'Cash', accountClass: 'asset', balanceCents: 1425000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_sav`, ownerId, name: 'Marcus High-Yield Savings', institution: 'Marcus', mask: '9034', group: 'Cash', accountClass: 'asset', balanceCents: 2835000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_401k`, ownerId, name: 'Fidelity 401(k)', institution: 'Fidelity', mask: '1102', group: 'Investments', accountClass: 'asset', balanceCents: 16480000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_brok`, ownerId, name: 'Vanguard Brokerage', institution: 'Vanguard', mask: '7741', group: 'Investments', accountClass: 'asset', balanceCents: 8245000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_ira`, ownerId, name: 'Fidelity Roth IRA', institution: 'Fidelity', mask: '3398', group: 'Investments', accountClass: 'asset', balanceCents: 3200000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_car`, ownerId, name: '2022 Subaru Outback (Est.)', institution: 'Manual Asset', mask: '----', group: 'Manual Assets', accountClass: 'asset', balanceCents: 2400000, source: 'manual', status: 'manual', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_csr`, ownerId, name: 'Chase Sapphire Reserve', institution: 'Chase', mask: '6104', group: 'Credit Cards', accountClass: 'liability', balanceCents: 238000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_amex`, ownerId, name: 'Amex Blue Cash Preferred', institution: 'American Express', mask: '2009', group: 'Credit Cards', accountClass: 'liability', balanceCents: 85000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
    { id: `${ownerId}_acc_loan`, ownerId, name: 'Auto Loan', institution: 'Wells Fargo', mask: '5510', group: 'Loans', accountClass: 'liability', balanceCents: 1420000, source: 'manual', status: 'healthy', includeInNetWorth: true, lastSyncedAt: nowIso, updatedAt: nowIso },
  ];

  const txBase = (
    suffix: string,
    day: number,
    merchant: string,
    rawName: string,
    accountId: string,
    type: Transaction['type'],
    categoryId: string,
    amountCents: number,
    opts?: Partial<Transaction>
  ): Transaction => ({
    id: `${ownerId}_tx_${suffix}`,
    ownerId,
    accountId,
    date: d(day),
    monthKey: mk,
    merchant,
    rawName,
    type,
    categoryId,
    amountCents,
    pending: false,
    reviewed: true,
    userModified: false,
    isSplit: false,
    notes: '',
    updatedAt: nowIso,
    ...opts,
  });

  const transactions: Transaction[] = [
    txBase('1', 19, "Trader Joe's", 'TRADER JOES #104 SF', `${ownerId}_acc_csr`, 'expense', 'uncategorized', -8640, { pending: true, reviewed: false }),
    txBase('2', 18, 'Amazon Marketplace', 'AMZN MKTP US*8K2L1', `${ownerId}_acc_csr`, 'expense', 'uncategorized', -5319, { reviewed: false }),
    txBase('3', 18, 'Uber Trip', 'UBER *TRIP HELP.UBER', `${ownerId}_acc_csr`, 'expense', 'transport', -3460, { reviewed: false, notes: 'Airport ride' }),
    txBase('4', 17, 'Blue Bottle Coffee', 'SQ *BLUE BOTTLE COFFEE', `${ownerId}_acc_amex`, 'expense', 'dining', -725, { reviewed: false }),
    txBase('5', 16, 'Target', 'TARGET 00021489', `${ownerId}_acc_csr`, 'expense', 'shopping', -16420, { notes: 'Groceries + household items' }),
    txBase('6', 15, 'Acme Corp Payroll', 'DIRECT DEP ACME CORP', `${ownerId}_acc_chk`, 'income', 'salary', 465000, { notes: 'Bi-weekly paycheck' }),
    txBase('7', 15, 'Vanguard Auto-Invest', 'VANGUARD BUY INVESTMENT', `${ownerId}_acc_chk`, 'transfer', 'inv_transfer', -100000, { notes: 'Monthly index contribution' }),
    txBase('8', 14, 'Whole Foods Market', 'WHOLEFDS MKT 10234', `${ownerId}_acc_amex`, 'expense', 'groceries', -14280),
    txBase('9', 13, 'Sweetgreen', 'SWEETGREEN #44', `${ownerId}_acc_csr`, 'expense', 'dining', -1875),
    txBase('10', 12, 'Chase Credit Card Payment', 'PAYMENT TO CHASE CARD 6104', `${ownerId}_acc_chk`, 'transfer', 'cc_payment', -182000, { notes: 'Auto-matched transfer' }),
    txBase('11', 11, 'Delta Air Lines', 'DELTA AIR 0062384910', `${ownerId}_acc_csr`, 'expense', 'travel', -34800, { notes: 'Holiday flight' }),
    txBase('12', 10, 'PG&E Electric', 'PG&E WEBPAYMENT', `${ownerId}_acc_chk`, 'expense', 'utilities', -11240),
    txBase('13', 9, 'Netflix', 'NETFLIX.COM', `${ownerId}_acc_csr`, 'expense', 'subscriptions', -2299),
    txBase('14', 8, 'Whole Foods Market', 'WHOLEFDS MKT 10234', `${ownerId}_acc_amex`, 'expense', 'groceries', -11850),
    txBase('15', 6, 'Equinox Fitness', 'EQUINOX CLUB DUES', `${ownerId}_acc_csr`, 'expense', 'health', -21000),
    txBase('16', 5, 'Chipotle', 'CHIPOTLE 1924', `${ownerId}_acc_csr`, 'expense', 'dining', -1645),
    txBase('17', 3, 'Spotify', 'SPOTIFY USA', `${ownerId}_acc_csr`, 'expense', 'subscriptions', -1199),
    txBase('18', 2, 'Design Consulting', 'ZELLE FROM NORTHSTAR', `${ownerId}_acc_chk`, 'income', 'side_income', 65000),
    txBase('19', 1, 'Avalon Apartments', 'AVALON BAY RENT ACH', `${ownerId}_acc_chk`, 'expense', 'housing', -245000, { notes: 'Monthly rent' }),
    txBase('20', 1, 'Acme Corp Payroll', 'DIRECT DEP ACME CORP', `${ownerId}_acc_chk`, 'income', 'salary', 465000, { notes: 'Bi-weekly paycheck' }),
  ];

  const budget: MonthlyBudget = {
    id: `${ownerId}_${mk}`,
    ownerId,
    monthKey: mk,
    targets: { ...DEFAULT_BUDGET_TARGETS_CENTS },
    updatedAt: nowIso,
  };

  const rules: CategorizationRule[] = [
    { id: `${ownerId}_rule_1`, ownerId, pattern: 'WHOLEFDS', setCategoryId: 'groceries', setType: 'expense', appliedCount: 2, createdAt: nowIso },
    { id: `${ownerId}_rule_2`, ownerId, pattern: 'PAYMENT TO CHASE CARD', setCategoryId: 'cc_payment', setType: 'transfer', appliedCount: 1, createdAt: nowIso },
  ];

  // Build 12 historical net worth snapshots leading up to today
  const baseWealth = computeWealthSummary(accounts);
  const offsets = [
    { daysAgo: 330, nwDelta: -5820000, liabDelta: 840000 },
    { daysAgo: 270, nwDelta: -4650000, liabDelta: 660000 },
    { daysAgo: 210, nwDelta: -3580000, liabDelta: 520000 },
    { daysAgo: 150, nwDelta: -2840000, liabDelta: 420000 },
    { daysAgo: 120, nwDelta: -2310000, liabDelta: 330000 },
    { daysAgo: 90, nwDelta: -1590000, liabDelta: 240000 },
    { daysAgo: 60, nwDelta: -1080000, liabDelta: 170000 },
    { daysAgo: 30, nwDelta: -490000, liabDelta: 80000 },
    { daysAgo: 20, nwDelta: -335000, liabDelta: 45000 },
    { daysAgo: 10, nwDelta: -165000, liabDelta: 20000 },
    { daysAgo: 4, nwDelta: -42000, liabDelta: 4000 },
    { daysAgo: 0, nwDelta: 0, liabDelta: 0 },
  ];

  const snapshots: NetWorthSnapshot[] = offsets.map((o) => {
    const dt = new Date(Date.now() - o.daysAgo * 86400000).toISOString().slice(0, 10);
    const liab = baseWealth.liabilitiesCents + o.liabDelta;
    const nw = baseWealth.netWorthCents + o.nwDelta;
    const assets = nw + liab;
    return {
      id: `${ownerId}_${dt}`,
      ownerId,
      date: dt,
      netWorthCents: nw,
      assetsCents: assets,
      liabilitiesCents: liab,
      cashCents: baseWealth.cashCents,
      investmentsCents: Math.max(0, assets - baseWealth.cashCents - baseWealth.manualCents),
      manualCents: baseWealth.manualCents,
      creditCents: baseWealth.creditCents,
      loansCents: Math.max(0, liab - baseWealth.creditCents),
      updatedAt: nowIso,
    };
  });

  return { accounts, transactions, categories, budget, rules, snapshots };
}
