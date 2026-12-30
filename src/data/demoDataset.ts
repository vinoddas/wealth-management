import {
  computeMonthlyCashFlow,
  computeWealthSummary,
  DEFAULT_CATEGORIES,
  formatCents,
  formatMonthLabel,
  formatSignedCents,
  getCurrentMonthKey,
  shiftMonthKey,
} from './defaults';
import type {
  Account,
  AlertItem,
  AlertSettings,
  CategorizationRule,
  Category,
  Holding,
  MonthlyBudget,
  MonthlySummaryData,
  MonthlySummarySettings,
  NetWorthSnapshot,
  PlaidConfigStatus,
  PlaidStatusResponse,
  Transaction,
  WorkspaceContext,
} from '../types';

export const DEMO_OWNER_ID = 'demo_household_owner';
export const DEMO_USER_EMAIL = 'maya@demo.sampat.app';
export const DEMO_PARTNER_EMAIL = 'alex@demo.sampat.app';
export const DEMO_USER_NAME = 'Maya Chen (Demo)';
export const DEMO_WORKSPACE_NAME = 'Chen Family Wealth (Demo)';

export const DEMO_BUDGET_TARGETS_CENTS: Record<string, number> = {
  housing: 365000,
  utilities: 28000,
  groceries: 95000,
  dining: 52000,
  kids: 35000,
  kids_education: 125000,
  transport: 26000,
  shopping: 45000,
  subscriptions: 14000,
  health: 29000,
  travel: 50000,
};

export interface DemoWorkspaceData {
  workspaceCtx: WorkspaceContext;
  accounts: Account[];
  holdings: Holding[];
  transactions: Transaction[];
  categories: Category[];
  budgets: MonthlyBudget[];
  rules: CategorizationRule[];
  snapshots: NetWorthSnapshot[];
  alerts: AlertItem[];
  plaidStatus: PlaidStatusResponse;
  monthlySummarySettings: MonthlySummarySettings;
  alertSettings: AlertSettings;
  plaidConfigStatus: PlaidConfigStatus;
}

/** Deterministic integer pseudo-random in [0, 1) so demo numbers stay stable across reloads */
function seededRand(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

function clampDay(monthKey: string, day: number): string {
  const [y, m] = monthKey.split('-').map(Number);
  const maxDay = new Date(y, m, 0).getDate();
  const safeDay = Math.max(1, Math.min(day, maxDay));
  return `${monthKey}-${String(safeDay).padStart(2, '0')}`;
}

export function buildDemoWorkspaceData(): DemoWorkspaceData {
  const ownerId = DEMO_OWNER_ID;
  const nowIso = new Date().toISOString();
  const currentMk = getCurrentMonthKey();

  const categories: Category[] = DEFAULT_CATEGORIES.map((c) => ({
    ...c,
    id: `${ownerId}_cat_${c.slug}`,
    ownerId,
  }));

  const connChase = `${ownerId}_conn_chase`;
  const connVanguard = `${ownerId}_conn_vanguard`;
  const connRobinhood = `${ownerId}_conn_robinhood`;
  const connMarcus = `${ownerId}_conn_marcus`;

  const accChk = `${ownerId}_acc_chase_chk`;
  const accSav = `${ownerId}_acc_marcus_sav`;
  const acc401k = `${ownerId}_acc_vg_401k`;
  const accBrok = `${ownerId}_acc_vg_brok`;
  const accIra = `${ownerId}_acc_vg_ira`;
  const accRhInv = `${ownerId}_acc_rh_inv`;
  const accHome = `${ownerId}_acc_home_eq`;
  const accCsr = `${ownerId}_acc_chase_csr`;
  const accCfu = `${ownerId}_acc_chase_cfu`;
  const accRhCc = `${ownerId}_acc_rh_gold`;
  const accAuto = `${ownerId}_acc_auto_loan`;

  const accounts: Account[] = [
    {
      id: accChk,
      ownerId,
      name: 'Chase Total Checking',
      institution: 'Chase',
      mask: '4821',
      group: 'Cash',
      accountClass: 'asset',
      balanceCents: 1845000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connChase,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accSav,
      ownerId,
      name: 'Marcus High-Yield Savings',
      institution: 'Marcus',
      mask: '9034',
      group: 'Cash',
      accountClass: 'asset',
      balanceCents: 5240000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connMarcus,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: acc401k,
      ownerId,
      name: 'Vanguard 401(k) Plan',
      institution: 'Vanguard',
      mask: '1102',
      group: 'Investments',
      accountClass: 'asset',
      balanceCents: 26850000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connVanguard,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accBrok,
      ownerId,
      name: 'Vanguard Joint Brokerage',
      institution: 'Vanguard',
      mask: '7741',
      group: 'Investments',
      accountClass: 'asset',
      balanceCents: 14280000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connVanguard,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accIra,
      ownerId,
      name: 'Vanguard Roth IRA',
      institution: 'Vanguard',
      mask: '3398',
      group: 'Investments',
      accountClass: 'asset',
      balanceCents: 6420000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connVanguard,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accRhInv,
      ownerId,
      name: 'Robinhood Individual Brokerage',
      institution: 'Robinhood',
      mask: '6620',
      group: 'Investments',
      accountClass: 'asset',
      balanceCents: 3860000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connRobinhood,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accHome,
      ownerId,
      name: 'Home Equity Estimate (Net)',
      institution: 'Manual Asset',
      mask: '----',
      group: 'Manual Assets',
      accountClass: 'asset',
      balanceCents: 14500000,
      source: 'manual',
      status: 'manual',
      includeInNetWorth: true,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accCsr,
      ownerId,
      name: 'Chase Sapphire Reserve',
      institution: 'Chase',
      mask: '6104',
      group: 'Credit Cards',
      accountClass: 'liability',
      balanceCents: 342000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connChase,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accCfu,
      ownerId,
      name: 'Chase Freedom Unlimited',
      institution: 'Chase',
      mask: '8812',
      group: 'Credit Cards',
      accountClass: 'liability',
      balanceCents: 118000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connChase,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accRhCc,
      ownerId,
      name: 'Robinhood Gold Card',
      institution: 'Robinhood',
      mask: '2091',
      group: 'Credit Cards',
      accountClass: 'liability',
      balanceCents: 164000,
      source: 'plaid',
      status: 'healthy',
      includeInNetWorth: true,
      connectionId: connRobinhood,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: accAuto,
      ownerId,
      name: 'Rivian Auto Loan',
      institution: 'First Tech CU',
      mask: '5510',
      group: 'Loans',
      accountClass: 'liability',
      balanceCents: 1890000,
      source: 'manual',
      status: 'manual',
      includeInNetWorth: true,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    },
  ];

  // Build 12 months of realistic transactions (oldest -> current month)
  const transactions: Transaction[] = [];
  const budgets: MonthlyBudget[] = [];
  let txSeq = 1;

  const pushTx = (
    monthKey: string,
    day: number,
    merchant: string,
    rawName: string,
    accountId: string,
    type: Transaction['type'],
    categoryId: string,
    amountCents: number,
    opts?: Partial<Transaction>
  ) => {
    const id = `${ownerId}_tx_${txSeq++}`;
    transactions.push({
      id,
      ownerId,
      accountId,
      date: clampDay(monthKey, day),
      monthKey,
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
    return id;
  };

  for (let offset = 11; offset >= 0; offset--) {
    const mk = shiftMonthKey(currentMk, -offset);
    const isLatest = offset === 0;
    const isPrev = offset === 1;
    const r = (k: number) => seededRand((12 - offset) * 100 + k);

    budgets.push({
      id: `${ownerId}_${mk}`,
      ownerId,
      monthKey: mk,
      targets: { ...DEMO_BUDGET_TARGETS_CENTS },
      updatedAt: nowIso,
    });

    // 1. Income: Dual-earner bi-weekly paychecks + quarterly advisory / dividends
    pushTx(mk, 1, 'Northstar Tech Payroll', 'DIRECT DEP NORTHSTAR TECH PAYROLL', accChk, 'income', 'salary', 565000, {
      notes: 'Maya bi-weekly paycheck',
    });
    pushTx(mk, 15, 'Northstar Tech Payroll', 'DIRECT DEP NORTHSTAR TECH PAYROLL', accChk, 'income', 'salary', 565000, {
      notes: 'Maya bi-weekly paycheck',
    });
    pushTx(mk, 5, 'Redwood Health Payroll', 'DIRECT DEP REDWOOD HEALTH', accChk, 'income', 'salary', 315000, {
      notes: 'Alex monthly draw',
    });
    if (offset % 3 === 0) {
      pushTx(
        mk,
        18,
        'Vanguard Index Dividends',
        'VANGUARD VTI QUARTERLY DIV',
        accBrok,
        'income',
        'side_income',
        68500 + Math.round(r(1) * 14000),
        { notes: 'Quarterly ETF dividend distribution' }
      );
    }
    if (offset % 2 === 1) {
      pushTx(
        mk,
        12,
        'Design Advisory Retainer',
        'ACH CREDIT HARBOR STUDIO',
        accChk,
        'income',
        'side_income',
        95000,
        { notes: 'Monthly product advisory' }
      );
    }

    // 2. Housing & Utilities
    pushTx(mk, 1, 'First Republic Mortgage', 'CHASE HOME MORTGAGE ACH', accChk, 'expense', 'housing', -365000, {
      notes: 'Monthly mortgage PITI',
    });
    pushTx(
      mk,
      7,
      'PG&E Electric & Gas',
      'PGE WEBPAYMENT AUTOPAY',
      accChk,
      'expense',
      'utilities',
      -(16800 + Math.round(r(2) * 5500))
    );
    pushTx(mk, 9, 'Comcast Xfinity Fiber', 'COMCAST CALIFORNIA', accCfu, 'expense', 'utilities', -8999);

    // 3. Kids & Kids Education
    pushTx(mk, 2, 'Montessori Academy', 'BRIGHT HORIZONS TUITION ACH', accChk, 'expense', 'kids_education', -122000, {
      notes: 'Monthly preschool & after-school',
    });
    pushTx(
      mk,
      14,
      'Swim & Soccer Club',
      'BAY AREA YOUTH SPORTS',
      accCfu,
      'expense',
      'kids',
      -(21500 + Math.round(r(3) * 7500))
    );
    if (offset % 2 === 0) {
      pushTx(
        mk,
        20,
        'Kumon Math & Reading',
        'KUMON LEARNING CENTER',
        accCfu,
        'expense',
        'kids_education',
        -16500
      );
    }

    // 4. Groceries (3-4 trips/month)
    pushTx(
      mk,
      4,
      'Whole Foods Market',
      'WHOLEFDS MKT #10234',
      accRhCc,
      'expense',
      'groceries',
      -(21400 + Math.round(r(4) * 6500))
    );
    pushTx(
      mk,
      11,
      "Trader Joe's",
      'TRADER JOES #104',
      accRhCc,
      'expense',
      'groceries',
      -(14800 + Math.round(r(5) * 4200))
    );
    pushTx(
      mk,
      19,
      'Costco Wholesale',
      'COSTCO WHSE #0471',
      accCfu,
      'expense',
      'groceries',
      -(26500 + Math.round(r(6) * 8500))
    );
    pushTx(
      mk,
      25,
      'Whole Foods Market',
      'WHOLEFDS MKT #10234',
      accRhCc,
      'expense',
      'groceries',
      -(16200 + Math.round(r(7) * 5200))
    );

    // 5. Dining Out
    pushTx(
      mk,
      6,
      'Sweetgreen',
      'SWEETGREEN #44',
      accCsr,
      'expense',
      'dining',
      -(3250 + Math.round(r(8) * 1400))
    );
    pushTx(
      mk,
      13,
      'Osteria Bella',
      'SQ *OSTERIA BELLA',
      accCsr,
      'expense',
      'dining',
      -(14200 + Math.round(r(9) * 5800)),
      { notes: 'Family dinner' }
    );
    pushTx(
      mk,
      21,
      'Blue Bottle Coffee',
      'SQ *BLUE BOTTLE COFFEE',
      accCsr,
      'expense',
      'dining',
      -(1850 + Math.round(r(10) * 900))
    );
    pushTx(
      mk,
      24,
      'Nopa Kitchen',
      'NOPA RESTAURANT SF',
      accCsr,
      'expense',
      'dining',
      -(17600 + Math.round(r(11) * 6000))
    );

    // 6. Subscriptions & Health (consistent recurring charges, with Netflix hike in latest month)
    pushTx(
      mk,
      8,
      'Netflix',
      'NETFLIX.COM',
      accCsr,
      'expense',
      'subscriptions',
      isLatest ? -2999 : -2299
    );
    pushTx(mk, 10, 'Spotify Family', 'SPOTIFY USA', accCsr, 'expense', 'subscriptions', -1999);
    pushTx(mk, 12, 'Apple iCloud+', 'APPLE.COM/BILL', accCfu, 'expense', 'subscriptions', -999);
    pushTx(mk, 16, 'ChatGPT Plus', 'OPENAI *CHATGPT SUBSCR', accCsr, 'expense', 'subscriptions', -2000);
    pushTx(mk, 17, 'New York Times', 'NYTIMES DIGITAL', accCfu, 'expense', 'subscriptions', -1700);
    pushTx(mk, 5, 'Equinox Fitness', 'EQUINOX CLUB DUES', accCsr, 'expense', 'health', -23500);

    // 7. Transport & Shopping
    pushTx(
      mk,
      10,
      'Tesla Supercharger',
      'TESLA SUPERCHARGER US',
      accCfu,
      'expense',
      'transport',
      -(4800 + Math.round(r(12) * 2600))
    );
    pushTx(
      mk,
      18,
      'Uber Trip',
      'UBER *TRIP HELP.UBER',
      accCsr,
      'expense',
      'transport',
      -(5400 + Math.round(r(13) * 3200))
    );
    pushTx(
      mk,
      14,
      'Amazon Marketplace',
      'AMZN MKTP US*8K2L1',
      accCfu,
      'expense',
      'shopping',
      -(13800 + Math.round(r(14) * 9500))
    );
    pushTx(
      mk,
      22,
      'Target',
      'TARGET 00021489',
      accRhCc,
      'expense',
      'shopping',
      -(11200 + Math.round(r(15) * 7800))
    );

    // 8. Seasonal Travel (4 trips across the year + large holiday booking in current month)
    if (offset === 10 || offset === 7 || offset === 4 || offset === 1) {
      pushTx(
        mk,
        15,
        offset === 7 ? 'United Airlines' : 'Delta Air Lines',
        offset === 7 ? 'UNITED AIRLINES 01624' : 'DELTA AIR 0062384910',
        accCsr,
        'expense',
        'travel',
        -(78500 + Math.round(r(16) * 34000)),
        { notes: 'Family trip flights' }
      );
      pushTx(
        mk,
        17,
        'Marriott Bonvoy',
        'MARRIOTT RESORTS',
        accCsr,
        'expense',
        'travel',
        -(64000 + Math.round(r(17) * 22000)),
        { notes: 'Hotel stay' }
      );
    }

    // 9. Paired Transfers (Collapsed From -> To rows in TransactionsView!)
    const ccPayAmt = 245000 + Math.round(r(18) * 65000);
    const ccPairId = `tp_demo_cc_${mk}`;
    pushTx(
      mk,
      20,
      'Chase Sapphire Autopay',
      'PAYMENT TO CHASE CARD 6104',
      accChk,
      'transfer',
      'cc_payment',
      -ccPayAmt,
      { transferPairId: ccPairId, notes: 'Monthly statement autopay' }
    );
    pushTx(
      mk,
      21,
      'Payment Thank You - Web',
      'AUTOMATIC PAYMENT - THANK YOU',
      accCsr,
      'transfer',
      'cc_payment',
      ccPayAmt,
      { transferPairId: ccPairId, notes: 'Matched credit card payment' }
    );

    const invAmt = 200000;
    const invPairId = `tp_demo_inv_${mk}`;
    pushTx(
      mk,
      16,
      'Vanguard Auto-Invest',
      'VANGUARD BUY INVESTMENT ACH',
      accChk,
      'transfer',
      'inv_transfer',
      -invAmt,
      { transferPairId: invPairId, notes: 'Monthly VTI index contribution' }
    );
    pushTx(
      mk,
      17,
      'ACH Deposit from Chase',
      'VANGUARD FUNDS RECEIVED',
      accBrok,
      'transfer',
      'inv_transfer',
      invAmt,
      { transferPairId: invPairId, notes: 'Monthly VTI index contribution' }
    );

    // Latest month special interactive items:
    // - 2 UNPAIRED suggested transfer pairs so the Smart Transfer Detection banner appears!
    // - 6 UNREVIEWED transactions (incl. 2 uncategorized) for trying inline edits, review & rules!
    // - 1 large expense (Apple Store $1,499) matching the Large Transaction alert!
    if (isLatest) {
      // Unpaired transfer suggestion #1: Chase Checking -> Robinhood Gold Card ($1,640)
      pushTx(
        mk,
        22,
        'Robinhood Card Payment',
        'ACH DEBIT ROBINHOOD GOLD CARD',
        accChk,
        'expense',
        'uncategorized',
        -164000,
        { reviewed: false, notes: 'Card statement payment' }
      );
      pushTx(
        mk,
        23,
        'Robinhood Payment Received',
        'PAYMENT RECEIVED - THANK YOU',
        accRhCc,
        'transfer',
        'cc_payment',
        164000,
        { reviewed: true }
      );

      // Unpaired transfer suggestion #2: Chase Checking -> Marcus Savings ($1,500)
      pushTx(
        mk,
        19,
        'Marcus Savings Transfer',
        'ONLINE TRANSFER TO MARCUS 9034',
        accChk,
        'expense',
        'uncategorized',
        -150000,
        { reviewed: false }
      );
      pushTx(
        mk,
        20,
        'Transfer from Chase Checking',
        'ACH CREDIT CHASE 4821',
        accSav,
        'income',
        'side_income',
        150000,
        { reviewed: false }
      );

      // Large transaction + Needs Review items for trying inline edits & rules
      pushTx(
        mk,
        26,
        'Apple Store',
        'APPLE.COM/US R412',
        accCsr,
        'expense',
        'shopping',
        -149900,
        { reviewed: false, notes: 'MacBook Air upgrade' }
      );
      pushTx(
        mk,
        27,
        "Trader Joe's",
        'TRADER JOES #104 SF',
        accRhCc,
        'expense',
        'uncategorized',
        -11245,
        { pending: true, reviewed: false }
      );
      pushTx(
        mk,
        27,
        'Amazon Marketplace',
        'AMZN MKTP US*9P4Q2',
        accCfu,
        'expense',
        'uncategorized',
        -8430,
        { reviewed: false }
      );
      pushTx(
        mk,
        26,
        'Blue Bottle Coffee',
        'SQ *BLUE BOTTLE COFFEE',
        accCsr,
        'expense',
        'dining',
        -1425,
        { reviewed: false }
      );
    }

    // Small extra touch on previous month so prev month summary looks super clean
    if (isPrev) {
      pushTx(mk, 26, 'REI Co-op', 'REI #12 SAN FRANCISCO', accCsr, 'expense', 'shopping', -18900, {
        notes: 'Kids winter jackets',
      });
    }
  }

  // Sort transactions newest-first
  transactions.sort((a, b) => b.date.localeCompare(a.date));

  // Build 13 monthly Net Worth snapshots (12 months ago -> today) with smooth upward growth
  const currentWealth = computeWealthSummary(accounts);
  const snapshots: NetWorthSnapshot[] = [];
  for (let offset = 12; offset >= 0; offset--) {
    const mk = shiftMonthKey(currentMk, -offset);
    const dt = offset === 0 ? new Date().toISOString().slice(0, 10) : clampDay(mk, 28);
    const progress = (12 - offset) / 12; // 0.0 -> 1.0
    const wave = offset === 0 ? 0 : Math.round(Math.sin(offset * 1.3) * 320000);
    const totalGrowthCents = 10450000; // +$104.5k YoY growth
    const nwDelta = offset === 0 ? 0 : -Math.round(totalGrowthCents * (1 - progress)) + wave;
    const liabDelta = offset === 0 ? 0 : Math.round(480000 * (1 - progress));

    const liab = currentWealth.liabilitiesCents + liabDelta;
    const nw = currentWealth.netWorthCents + nwDelta;
    const assets = nw + liab;
    const cash = Math.max(2500000, currentWealth.cashCents - Math.round(1100000 * (1 - progress)));
    const manual = currentWealth.manualCents - Math.round(800000 * (1 - progress));
    const investments = Math.max(0, assets - cash - manual);
    const credit = currentWealth.creditCents;
    const loans = Math.max(0, liab - credit);

    snapshots.push({
      id: `${ownerId}_${dt}`,
      ownerId,
      date: dt,
      netWorthCents: nw,
      assetsCents: assets,
      liabilitiesCents: liab,
      cashCents: cash,
      investmentsCents: investments,
      manualCents: manual,
      creditCents: credit,
      loansCents: loans,
      updatedAt: nowIso,
    });
  }

  const rules: CategorizationRule[] = [
    {
      id: `${ownerId}_rule_1`,
      ownerId,
      pattern: 'Whole Foods Market',
      matchType: 'exact',
      accountId: accRhCc,
      direction: 'outflow',
      setCategoryId: 'groceries',
      setType: 'expense',
      appliedCount: 24,
      createdAt: nowIso,
    },
    {
      id: `${ownerId}_rule_2`,
      ownerId,
      pattern: 'Montessori Academy',
      matchType: 'exact',
      accountId: accChk,
      direction: 'outflow',
      setCategoryId: 'kids_education',
      setType: 'expense',
      appliedCount: 12,
      createdAt: nowIso,
    },
    {
      id: `${ownerId}_rule_3`,
      ownerId,
      pattern: 'Northstar Tech Payroll',
      matchType: 'exact',
      accountId: accChk,
      direction: 'inflow',
      setCategoryId: 'salary',
      setType: 'income',
      appliedCount: 24,
      createdAt: nowIso,
    },
    {
      id: `${ownerId}_rule_4`,
      ownerId,
      pattern: 'SPOTIFY',
      matchType: 'contains',
      direction: 'outflow',
      setCategoryId: 'subscriptions',
      setType: 'expense',
      appliedCount: 12,
      createdAt: nowIso,
    },
  ];

  const unreviewedCount = transactions.filter((t) => !t.reviewed).length;
  const alerts: AlertItem[] = [
    {
      id: `${ownerId}_alert_1`,
      ownerId,
      recipientEmail: DEMO_USER_EMAIL,
      type: 'largeTransaction',
      severity: 'warning',
      title: 'Large Transaction: $1,499.00 at Apple Store',
      message:
        'A $1,499.00 charge on Chase Sapphire Reserve exceeded your $1,000 large-transaction alert threshold.',
      actionTab: 'transactions',
      actionFilter: null,
      read: false,
      dismissed: false,
      emailed: false,
      createdAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
    },
    {
      id: `${ownerId}_alert_2`,
      ownerId,
      recipientEmail: DEMO_USER_EMAIL,
      type: 'recurringHike',
      severity: 'warning',
      title: 'Recurring Bill Increased: Netflix (+30%)',
      message:
        'Netflix charged $29.99 this month on Chase Sapphire Reserve, up $7.00 (+30.4%) from your usual $22.99.',
      actionTab: 'transactions',
      actionFilter: null,
      read: false,
      dismissed: false,
      emailed: false,
      createdAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
    },
    {
      id: `${ownerId}_alert_3`,
      ownerId,
      recipientEmail: DEMO_USER_EMAIL,
      type: 'needsReviewWeekly',
      severity: 'info',
      title: `${unreviewedCount} Transactions Waiting for Review`,
      message:
        'Review recent charges and pair 2 suggested transfers to keep your cash flow and budgets accurate.',
      actionTab: 'transactions',
      actionFilter: 'needs_review',
      read: false,
      dismissed: false,
      emailed: false,
      createdAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString(),
    },
  ];

  const workspaceCtx: WorkspaceContext = {
    authorized: true,
    email: DEMO_USER_EMAIL,
    role: 'owner',
    isPlatformAdmin: false,
    workspaceOwnerId: ownerId,
    ownerEmail: DEMO_USER_EMAIL,
    workspaceName: DEMO_WORKSPACE_NAME,
    sharedWithEmails: [DEMO_PARTNER_EMAIL],
    editorEmails: [DEMO_PARTNER_EMAIL],
  };

  const plaidStatus: PlaidStatusResponse = {
    configured: true,
    source: 'byok',
    env: 'production',
    connections: [
      {
        id: connChase,
        institutionName: 'Chase',
        status: 'healthy',
        lastSyncedAt: nowIso,
        historyDaysRequested: 730,
      },
      {
        id: connVanguard,
        institutionName: 'Vanguard',
        status: 'healthy',
        lastSyncedAt: nowIso,
        historyDaysRequested: 730,
      },
      {
        id: connRobinhood,
        institutionName: 'Robinhood',
        status: 'healthy',
        lastSyncedAt: nowIso,
        historyDaysRequested: 730,
      },
      {
        id: connMarcus,
        institutionName: 'Marcus by Goldman Sachs',
        status: 'healthy',
        lastSyncedAt: nowIso,
        historyDaysRequested: 730,
      },
    ],
  };

  const prevMk = shiftMonthKey(currentMk, -1);

  const monthlySummarySettings: MonthlySummarySettings = {
    myEmail: DEMO_USER_EMAIL,
    myEnabled: true,
    myLastSentMonthKey: prevMk,
    mySections: {
      wealthGrowth: true,
      assetBreakdown: true,
      cashFlowGap: true,
      topCategories: true,
      needsReview: true,
    },
    sendDayOfMonth: 3,
    emailConfigured: true,
    senderEmail: 'summaries@sampat.app',
    isOwner: true,
    memberStatuses: [
      {
        email: DEMO_USER_EMAIL,
        isOwner: true,
        enabled: true,
        lastSentMonthKey: prevMk,
      },
      {
        email: DEMO_PARTNER_EMAIL,
        isOwner: false,
        enabled: true,
        lastSentMonthKey: prevMk,
      },
    ],
  };

  const alertSettings: AlertSettings = {
    myEmail: DEMO_USER_EMAIL,
    inAppEnabled: true,
    emailEnabled: false,
    emailConfigured: true,
    senderEmail: 'alerts@sampat.app',
    rules: {
      largeTransaction: { enabled: true, email: true, thresholdDollars: 1000 },
      bankReauth: { enabled: true, email: true },
      lowCash: { enabled: true, email: true, thresholdDollars: 10000 },
      duplicateCharge: { enabled: true, email: false },
      netWorthSwing: { enabled: true, email: false, thresholdPercent: 5 },
      highCreditCard: { enabled: true, email: true, thresholdDollars: 7000 },
      needsReviewWeekly: { enabled: true, email: false, minCount: 5 },
      recurringHike: {
        enabled: true,
        email: true,
        minIncreasePercent: 15,
        minIncreaseDollars: 5,
      },
    },
  };

  const plaidConfigStatus: PlaidConfigStatus = {
    configured: true,
    source: 'byok',
    env: 'production',
    maskedClientId: 'demo_plaid_•••••9f2a',
    redirectUri: typeof window !== 'undefined' ? window.location.origin : 'https://sampat.cloud.run',
    redirectUriConfigured: true,
    verifiedAt: nowIso,
    updatedAt: nowIso,
    connectedBanksCount: 4,
    hasServerFallback: false,
    redirectUriWarning: null,
  };

  const todayIso = new Date().toISOString().slice(0, 10);
  const holdings: Holding[] = [
    {
      id: `${acc401k}_vfiax`,
      ownerId,
      accountId: acc401k,
      connectionId: connVanguard,
      securityId: 'sec_vfiax',
      ticker: 'VFIAX',
      name: 'Vanguard 500 Index Fund Admiral',
      securityType: 'mutual_fund',
      rawType: 'mutual fund',
      quantity: 342.5,
      priceCents: 54540,
      marketValueCents: 18680000,
      costBasisCents: null,
      priceAsOf: todayIso,
      avgHoldingYears: 2.0,
      holdingPeriodCapped: true,
      firstAcquiredDate: null,
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accBrok}_vti`,
      ownerId,
      accountId: accBrok,
      connectionId: connVanguard,
      securityId: 'sec_vti',
      ticker: 'VTI',
      name: 'Vanguard Total Stock Market ETF',
      securityType: 'etf',
      rawType: 'etf',
      quantity: 345,
      priceCents: 29420,
      marketValueCents: 10150000,
      costBasisCents: 7920000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.7,
      holdingPeriodCapped: true,
      firstAcquiredDate: '2025-01-16',
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${acc401k}_vtiax`,
      ownerId,
      accountId: acc401k,
      connectionId: connVanguard,
      securityId: 'sec_vtiax',
      ticker: 'VTIAX',
      name: 'Vanguard Total International Stock Index',
      securityType: 'mutual_fund',
      rawType: 'mutual fund',
      quantity: 1580,
      priceCents: 3449,
      marketValueCents: 5450000,
      costBasisCents: null,
      priceAsOf: todayIso,
      avgHoldingYears: 2.0,
      holdingPeriodCapped: true,
      firstAcquiredDate: null,
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accIra}_voo`,
      ownerId,
      accountId: accIra,
      connectionId: connVanguard,
      securityId: 'sec_voo',
      ticker: 'VOO',
      name: 'Vanguard S&P 500 ETF',
      securityType: 'etf',
      rawType: 'etf',
      quantity: 88.2,
      priceCents: 54649,
      marketValueCents: 4820000,
      costBasisCents: 3610000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.9,
      holdingPeriodCapped: true,
      firstAcquiredDate: '2025-02-04',
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accBrok}_vxus`,
      ownerId,
      accountId: accBrok,
      connectionId: connVanguard,
      securityId: 'sec_vxus',
      ticker: 'VXUS',
      name: 'Vanguard Total International Stock ETF',
      securityType: 'etf',
      rawType: 'etf',
      quantity: 462,
      priceCents: 6342,
      marketValueCents: 2930000,
      costBasisCents: 2540000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.4,
      holdingPeriodCapped: false,
      firstAcquiredDate: '2025-04-12',
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${acc401k}_vbtlx`,
      ownerId,
      accountId: acc401k,
      connectionId: connVanguard,
      securityId: 'sec_vbtlx',
      ticker: 'VBTLX',
      name: 'Vanguard Total Bond Market Index',
      securityType: 'fixed_income',
      rawType: 'bond fund',
      quantity: 2810,
      priceCents: 968,
      marketValueCents: 2720000,
      costBasisCents: null,
      priceAsOf: todayIso,
      avgHoldingYears: 2.0,
      holdingPeriodCapped: true,
      firstAcquiredDate: null,
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accRhInv}_nvda`,
      ownerId,
      accountId: accRhInv,
      connectionId: connRobinhood,
      securityId: 'sec_nvda',
      ticker: 'NVDA',
      name: 'NVIDIA Corporation',
      securityType: 'equity',
      rawType: 'common stock',
      quantity: 132,
      priceCents: 14167,
      marketValueCents: 1870000,
      costBasisCents: 1120000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.5,
      holdingPeriodCapped: false,
      firstAcquiredDate: '2025-03-19',
      fundingSource: 'rsu',
      updatedAt: nowIso,
    },
    {
      id: `${accIra}_qqqm`,
      ownerId,
      accountId: accIra,
      connectionId: connVanguard,
      securityId: 'sec_qqqm',
      ticker: 'QQQM',
      name: 'Invesco NASDAQ 100 ETF',
      securityType: 'etf',
      rawType: 'etf',
      quantity: 74,
      priceCents: 21622,
      marketValueCents: 1600000,
      costBasisCents: 1230000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.1,
      holdingPeriodCapped: false,
      firstAcquiredDate: '2025-09-08',
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accRhInv}_msft`,
      ownerId,
      accountId: accRhInv,
      connectionId: connRobinhood,
      securityId: 'sec_msft',
      ticker: 'MSFT',
      name: 'Microsoft Corporation',
      securityType: 'equity',
      rawType: 'common stock',
      quantity: 28,
      priceCents: 44643,
      marketValueCents: 1250000,
      costBasisCents: 980000,
      priceAsOf: todayIso,
      avgHoldingYears: 1.8,
      holdingPeriodCapped: false,
      firstAcquiredDate: '2025-02-22',
      fundingSource: 'rsu',
      updatedAt: nowIso,
    },
    {
      id: `${accBrok}_vmfxx`,
      ownerId,
      accountId: accBrok,
      connectionId: connVanguard,
      securityId: 'sec_vmfxx',
      ticker: 'VMFXX',
      name: 'Vanguard Federal Money Market Fund',
      securityType: 'cash',
      rawType: 'money market',
      quantity: 12000,
      priceCents: 100,
      marketValueCents: 1200000,
      costBasisCents: 1200000,
      priceAsOf: todayIso,
      avgHoldingYears: null,
      holdingPeriodCapped: false,
      firstAcquiredDate: null,
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
    {
      id: `${accRhInv}_aapl`,
      ownerId,
      accountId: accRhInv,
      connectionId: connRobinhood,
      securityId: 'sec_aapl',
      ticker: 'AAPL',
      name: 'Apple Inc.',
      securityType: 'equity',
      rawType: 'common stock',
      quantity: 31,
      priceCents: 23871,
      marketValueCents: 740000,
      costBasisCents: 590000,
      priceAsOf: todayIso,
      avgHoldingYears: 0.7,
      holdingPeriodCapped: false,
      firstAcquiredDate: '2026-04-14',
      fundingSource: 'cash',
      updatedAt: nowIso,
    },
  ];

  return {
    workspaceCtx,
    accounts,
    holdings,
    transactions,
    categories,
    budgets,
    rules,
    snapshots,
    alerts,
    plaidStatus,
    monthlySummarySettings,
    alertSettings,
    plaidConfigStatus,
  };
}

// ============================================================================
// Live Client-Side Monthly Summary Computation (Zero Backend Calls in Demo)
// ============================================================================
export function computeDemoMonthlySummary(
  monthKey: string,
  accounts: Account[],
  transactions: Transaction[],
  categories: Category[],
  budgets: MonthlyBudget[],
  snapshots: NetWorthSnapshot[]
): MonthlySummaryData {
  const [yearNum, monthNum] = monthKey.split('-').map(Number);
  const year = yearNum || new Date().getFullYear();
  const isFullYearEnd = monthNum === 12;

  const monthTxs = transactions.filter((t) => t.monthKey === monthKey);
  const cf = computeMonthlyCashFlow(monthTxs);
  const unreviewedCount = monthTxs.filter((t) => !t.reviewed).length;
  const spendRatioPct =
    cf.incomeCents > 0 ? Math.round((cf.expenseCents / cf.incomeCents) * 100) : 0;

  const catMap = new Map(categories.map((c) => [c.slug, c]));
  const budgetObj = budgets.find((b) => b.monthKey === monthKey);
  const targets = budgetObj?.targets || DEMO_BUDGET_TARGETS_CENTS;

  const topCategories = Object.entries(cf.spendByCategory)
    .map(([slug, spentCents]) => {
      const cat = catMap.get(slug);
      const budgetCents = targets[slug] || 0;
      return {
        slug,
        name: cat?.name || slug,
        color: cat?.color || '#38bdf8',
        spentCents,
        budgetCents,
        overBudget: budgetCents > 0 && spentCents > budgetCents,
      };
    })
    .sort((a, b) => b.spentCents - a.spentCents)
    .slice(0, 5);

  const sortedSnaps = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const lastInOrBefore = (mk: string) => {
    const endDate = `${mk}-31`;
    let match: NetWorthSnapshot | null = null;
    for (const s of sortedSnaps) {
      if (s.date <= endDate) match = s;
    }
    return match;
  };

  const endSnap = lastInOrBefore(monthKey);
  const prevSnap = lastInOrBefore(shiftMonthKey(monthKey, -1));
  const ytdBaseSnap = lastInOrBefore(`${year - 1}-12`) || sortedSnaps.find((s) => s.date.startsWith(`${year}-`)) || null;
  const yoyBaseSnap = lastInOrBefore(shiftMonthKey(monthKey, -12));

  const liveWealth = computeWealthSummary(accounts);
  const endingNw = endSnap ? endSnap.netWorthCents : liveWealth.netWorthCents;

  const pct = (delta: number, base: number) =>
    base !== 0 ? Math.round((delta / Math.abs(base)) * 1000) / 10 : null;

  const momDeltaCents = prevSnap ? endingNw - prevSnap.netWorthCents : null;
  const ytdDeltaCents = ytdBaseSnap && ytdBaseSnap.id !== endSnap?.id ? endingNw - ytdBaseSnap.netWorthCents : null;
  const yoyDeltaCents = yoyBaseSnap && yoyBaseSnap.id !== endSnap?.id ? endingNw - yoyBaseSnap.netWorthCents : null;

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey),
    year,
    isFullYearEnd,
    generatedAt: new Date().toISOString(),
    cashFlow: {
      incomeCents: cf.incomeCents,
      expenseCents: cf.expenseCents,
      transferCents: cf.transferCents,
      netGapCents: cf.netCents,
      savingsRate: cf.savingsRate,
      spendRatioPct,
      transactionCount: monthTxs.length,
      unreviewedCount,
    },
    topCategories,
    wealth: {
      hasSnapshot: Boolean(endSnap),
      endingDate: endSnap?.date || new Date().toISOString().slice(0, 10),
      endingNetWorthCents: endingNw,
      assetsCents: endSnap ? endSnap.assetsCents : liveWealth.assetsCents,
      liabilitiesCents: endSnap ? endSnap.liabilitiesCents : liveWealth.liabilitiesCents,
      cashCents: endSnap ? endSnap.cashCents : liveWealth.cashCents,
      investmentsCents: endSnap ? endSnap.investmentsCents : liveWealth.investmentsCents,
      manualCents: endSnap ? endSnap.manualCents : liveWealth.manualCents,
      momDeltaCents,
      momPct: momDeltaCents !== null && prevSnap ? pct(momDeltaCents, prevSnap.netWorthCents) : null,
      momComparedTo: prevSnap?.date || null,
      ytdDeltaCents,
      ytdPct: ytdDeltaCents !== null && ytdBaseSnap ? pct(ytdDeltaCents, ytdBaseSnap.netWorthCents) : null,
      yoyDeltaCents,
      yoyPct: yoyDeltaCents !== null && yoyBaseSnap ? pct(yoyDeltaCents, yoyBaseSnap.netWorthCents) : null,
    },
  };
}

// ============================================================================
// In-Browser Deterministic AI Responder for Ask Sampat (Zero Vertex AI Cost)
// ============================================================================
export function runDemoAssistant(
  question: string,
  state: {
    accounts: Account[];
    holdings?: Holding[];
    transactions: Transaction[];
    categories: Category[];
    budgets: MonthlyBudget[];
    snapshots: NetWorthSnapshot[];
  }
): { reply: string; model: string; toolsUsed: string[] } {
  const q = question.toLowerCase();
  const { accounts, holdings = [], transactions, categories, budgets, snapshots } = state;
  const catMap = new Map(categories.map((c) => [c.slug, c]));
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const currentMk = getCurrentMonthKey();
  const currentYear = currentMk.slice(0, 4);

  // 0. Investment Holdings / Asset Allocation / Tickers / Wealth Origin (Cash vs RSU)
  if (
    holdings.length > 0 &&
    /(holding|portfolio|allocation|stock|etf|ticker|vti|voo|vfiax|nvda|msft|aapl|unrealized|investment.*grow|invest|rsu|grant|equity|cash invested|wealth origin)/.test(
      q
    )
  ) {
    const totalVal = holdings.reduce((s, h) => s + h.marketValueCents, 0);
    const sorted = [...holdings].sort((a, b) => b.marketValueCents - a.marketValueCents);
    let trackedVal = 0;
    let trackedBasis = 0;
    let cashVal = 0;
    let cashBasis = 0;
    let rsuVal = 0;
    let rsuBasis = 0;
    let rsuCount = 0;
    for (const h of holdings) {
      const isRsu = h.fundingSource === 'rsu';
      if (isRsu) {
        rsuVal += h.marketValueCents;
        rsuCount += 1;
        if (h.costBasisCents) rsuBasis += h.costBasisCents;
      } else {
        cashVal += h.marketValueCents;
        if (h.costBasisCents) cashBasis += h.costBasisCents;
      }
      if (h.costBasisCents) {
        trackedVal += h.marketValueCents;
        trackedBasis += h.costBasisCents;
      }
    }
    const unrealized = trackedBasis > 0 ? trackedVal - trackedBasis : null;
    const cashShare = totalVal > 0 ? ((cashVal / totalVal) * 100).toFixed(1) : '0.0';
    const rsuShare = totalVal > 0 ? ((rsuVal / totalVal) * 100).toFixed(1) : '0.0';
    const rows = sorted
      .slice(0, 10)
      .map((h) => {
        const gainStr =
          h.costBasisCents && h.costBasisCents > 0
            ? `${formatSignedCents(h.marketValueCents - h.costBasisCents, false)} (${(
                ((h.marketValueCents - h.costBasisCents) / h.costBasisCents) *
                100
              ).toFixed(1)}%)`
            : '—';
        const weight = totalVal > 0 ? ((h.marketValueCents / totalVal) * 100).toFixed(1) : '0.0';
        const sourceTag = h.fundingSource === 'rsu' ? '★ RSU Grant' : 'Cash Invested';
        return `| **${h.ticker}** | ${accMap.get(h.accountId)?.name || 'Investment'} | ${sourceTag} | ${formatCents(h.marketValueCents, false)} | ${gainStr} | ${weight}% |`;
      })
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_investment_holdings'],
      reply: [
        `### Investment Portfolio & Wealth Origin`,
        `- **Total Holdings Value:** **${formatCents(totalVal, false)}** across **${holdings.length} positions**`,
        `- **Cash Invested:** **${formatCents(cashVal, false)}** (**${cashShare}%** of portfolio${cashBasis > 0 ? ` · ${formatCents(cashBasis, false)} tracked cash put in` : ''})`,
        rsuCount > 0
          ? `- **Equity Grants (RSU):** **${formatCents(rsuVal, false)}** (**${rsuShare}%** of portfolio across **${rsuCount} positions**${rsuBasis > 0 ? ` · ${formatCents(rsuBasis, false)} vest value` : ''})`
          : `- **Equity Grants (RSU):** **$0** (click any holding's source badge in **Investments** to tag RSUs)`,
        unrealized !== null
          ? `- **Tracked Unrealized Gain:** **${formatSignedCents(unrealized, false)}** (+${(
              (unrealized / trackedBasis) *
              100
            ).toFixed(1)}% on positions with cost basis)`
          : '',
        `| Ticker | Account | Source | Value | Unrealized Gain | Weight |`,
        `| --- | --- | --- | ---: | ---: | ---: |`,
        rows,
      ]
        .filter(Boolean)
        .join('\n\n'),
    };
  }

  // 1. Recurring / Subscriptions
  if (/(recurring|subscrip|monthly bill|bills|hike|netflix|spotify)/.test(q)) {
    const byMerchant = new Map<string, { amounts: number[]; months: Set<string>; cat: string }>();
    for (const t of transactions) {
      if (t.type !== 'expense') continue;
      const entry = byMerchant.get(t.merchant) || {
        amounts: [],
        months: new Set<string>(),
        cat: catMap.get(t.categoryId)?.name || t.categoryId,
      };
      entry.amounts.push(Math.abs(t.amountCents));
      entry.months.add(t.monthKey);
      byMerchant.set(t.merchant, entry);
    }

    const recurring = [...byMerchant.entries()]
      .filter(([, v]) => v.months.size >= 4)
      .map(([merchant, v]) => {
        const latest = v.amounts[0];
        const avg = Math.round(v.amounts.reduce((s, a) => s + a, 0) / v.amounts.length);
        const variance = Math.max(...v.amounts) - Math.min(...v.amounts);
        return {
          merchant,
          cat: v.cat,
          months: v.months.size,
          latest,
          avg,
          steady: variance <= Math.max(2000, avg * 0.35),
        };
      })
      .filter((r) => r.steady)
      .sort((a, b) => b.latest - a.latest);

    const subsOnly = recurring.filter((r) =>
      ['Subscriptions', 'Health & Fitness', 'Utilities'].includes(r.cat)
    );
    const list = subsOnly.length > 0 ? subsOnly : recurring.slice(0, 10);
    const totalMonthly = list.reduce((s, r) => s + r.latest, 0);

    const rows = list
      .map(
        (r) =>
          `| ${r.merchant} | ${r.cat} | ${formatCents(r.latest)} | ${r.months} mos |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_recurring_charges'],
      reply: [
        `### Likely Recurring Monthly Charges`,
        `Found **${list.length} steady recurring bills** totaling **${formatCents(totalMonthly)}/month** (${formatCents(totalMonthly * 12)}/year) across your sample household accounts:`,
        `| Merchant | Category | Latest Charge | Cadence |`,
        `| --- | --- | ---: | ---: |`,
        rows,
        `- **Heads up:** **Netflix** jumped from **\$22.99** to **\$29.99** (+30.4%) in the latest month — flagged automatically in your Smart Alerts.`,
      ].join('\n\n'),
    };
  }

  // 2. Top Merchants
  if (/(top.*merchant|merchant|where.*shop|most.*frequent|90 days)/.test(q)) {
    const use90 = /90|recent|quarter|3 month/.test(q);
    const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const filtered = transactions.filter(
      (t) => t.type === 'expense' && (!use90 || t.date >= cutoff)
    );

    const totals = new Map<string, { total: number; count: number; cat: string }>();
    for (const t of filtered) {
      const cur = totals.get(t.merchant) || {
        total: 0,
        count: 0,
        cat: catMap.get(t.categoryId)?.name || t.categoryId,
      };
      cur.total += Math.abs(t.amountCents);
      cur.count += 1;
      totals.set(t.merchant, cur);
    }

    const top = [...totals.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, 10);

    const rows = top
      .map(
        ([m, v], idx) =>
          `| ${idx + 1}. ${m} | ${v.cat} | ${v.count} | ${formatCents(v.total, false)} |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_top_merchants'],
      reply: [
        `### Top 10 Merchants (${use90 ? 'Last 90 Days' : 'Last 12 Months'})`,
        `Transfers are excluded so only real household spending is counted:`,
        `| Merchant | Category | Visits | Total Spent |`,
        `| --- | --- | ---: | ---: |`,
        rows,
      ].join('\n\n'),
    };
  }

  // 3. Net Worth / Accounts / Balances / Growth
  if (/(net worth|balance|account|asset|liabilit|wealth|vanguard|chase|robinhood|marcus)/.test(q)) {
    const w = computeWealthSummary(accounts);
    const sortedSnaps = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
    const firstSnap = sortedSnaps[0];
    const lastSnap = sortedSnaps[sortedSnaps.length - 1];
    const yoyDelta = firstSnap && lastSnap ? lastSnap.netWorthCents - firstSnap.netWorthCents : 0;
    const yoyPct =
      firstSnap && firstSnap.netWorthCents > 0
        ? ((yoyDelta / firstSnap.netWorthCents) * 100).toFixed(1)
        : '0.0';

    const byGroup = new Map<string, number>();
    for (const a of accounts) {
      if (!a.includeInNetWorth) continue;
      byGroup.set(a.group, (byGroup.get(a.group) || 0) + a.balanceCents);
    }

    const rows = accounts
      .map(
        (a) =>
          `| ${a.institution} | ${a.name} | ${a.group} | ${a.accountClass === 'liability' ? '-' : ''}${formatCents(a.balanceCents, false)} |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_account_balances_and_net_worth', 'get_net_worth_history'],
      reply: [
        `### Current Net Worth: **${formatCents(w.netWorthCents, false)}**`,
        `- **Total Assets:** **${formatCents(w.assetsCents, false)}** (Cash ${formatCents(w.cashCents, false)} · Investments ${formatCents(w.investmentsCents, false)} · Manual Assets ${formatCents(w.manualCents, false)})`,
        `- **Total Liabilities:** **${formatCents(w.liabilitiesCents, false)}** (Credit Cards ${formatCents(w.creditCents, false)} · Loans ${formatCents(w.loansCents, false)})`,
        `- **12-Month Growth:** **${formatSignedCents(yoyDelta, false)}** (**+${yoyPct}%**) since ${firstSnap?.date || 'last year'}`,
        `| Institution | Account | Group | Balance |`,
        `| --- | --- | --- | ---: |`,
        rows,
      ].join('\n\n'),
    };
  }

  // 4. Budgets
  if (/(budget|over budget|target|limit)/.test(q)) {
    const cf = computeMonthlyCashFlow(transactions, currentMk);
    const b = budgets.find((x) => x.monthKey === currentMk);
    const targets = b?.targets || DEMO_BUDGET_TARGETS_CENTS;

    const rows = Object.entries(targets)
      .map(([slug, target]) => {
        const spent = cf.spendByCategory[slug] || 0;
        const pct = target > 0 ? Math.round((spent / target) * 100) : 0;
        const name = catMap.get(slug)?.name || slug;
        const status = spent > target ? '**Over**' : pct >= 85 ? 'Near' : 'On track';
        return { name, spent, target, pct, status };
      })
      .sort((a, b2) => b2.pct - a.pct);

    const overCount = rows.filter((r) => r.spent > r.target).length;
    const table = rows
      .map(
        (r) =>
          `| ${r.name} | ${formatCents(r.spent, false)} | ${formatCents(r.target, false)} | ${r.pct}% (${r.status}) |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_budget_status'],
      reply: [
        `### ${formatMonthLabel(currentMk)} Budget Status`,
        `You have **${overCount} ${overCount === 1 ? 'category' : 'categories'}** currently over target this month:`,
        `| Category | Spent | Budget | Usage |`,
        `| --- | ---: | ---: | ---: |`,
        table,
      ].join('\n\n'),
    };
  }

  // 5. Monthly trend / savings trend
  if (/(trend|month by month|monthly|recently|savings rate)/.test(q)) {
    const months = Array.from({ length: 6 }, (_, i) => shiftMonthKey(currentMk, -(5 - i)));
    const rows = months.map((mk) => {
      const cf = computeMonthlyCashFlow(transactions, mk);
      return `| ${formatMonthLabel(mk)} | ${formatCents(cf.incomeCents, false)} | ${formatCents(cf.expenseCents, false)} | ${formatSignedCents(cf.netCents, false)} | ${cf.savingsRate}% |`;
    });

    const total6In = months.reduce((s, mk) => s + computeMonthlyCashFlow(transactions, mk).incomeCents, 0);
    const total6Out = months.reduce((s, mk) => s + computeMonthlyCashFlow(transactions, mk).expenseCents, 0);
    const avgRate = total6In > 0 ? Math.round(((total6In - total6Out) / total6In) * 100) : 0;

    return {
      model: 'Interactive Demo',
      toolsUsed: ['get_cashflow_and_categories'],
      reply: [
        `### 6-Month Cash Flow & Savings Trend`,
        `Over the last 6 months, your household averaged a **${avgRate}% savings rate** with **${formatSignedCents(total6In - total6Out, false)}** in net savings (transfers excluded):`,
        `| Month | Income | Expenses | Net Savings | Rate |`,
        `| --- | ---: | ---: | ---: | ---: |`,
        ...rows,
      ].join('\n\n'),
    };
  }

  // 6. Specific category or merchant search
  const matchedCat = categories.find(
    (c) =>
      c.slug !== 'uncategorized' &&
      (q.includes(c.name.toLowerCase()) || q.includes(c.slug.replace('_', ' ')))
  );
  if (matchedCat) {
    const matchingTxs = transactions.filter((t) => t.categoryId === matchedCat.slug);
    const total = matchingTxs.reduce((s, t) => s + Math.abs(t.amountCents), 0);
    const recent = matchingTxs.slice(0, 6);
    const rows = recent
      .map(
        (t) =>
          `| ${t.date} | ${t.merchant} | ${accMap.get(t.accountId)?.name || 'Account'} | ${formatCents(Math.abs(t.amountCents))} |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['search_transactions', 'get_cashflow_and_categories'],
      reply: [
        `### ${matchedCat.name} Breakdown (Last 12 Months)`,
        `Across **${matchingTxs.length} transactions**, total **${matchedCat.name}** volume is **${formatCents(total, false)}** (avg **${formatCents(Math.round(total / 12), false)}/mo**).`,
        `Most recent entries:`,
        `| Date | Merchant | Account | Amount |`,
        `| --- | --- | --- | ---: |`,
        rows,
      ].join('\n\n'),
    };
  }

  // Check if question mentions a known merchant name
  const uniqueMerchants = [...new Set(transactions.map((t) => t.merchant))];
  const matchedMerchant = uniqueMerchants.find((m) => m.length >= 4 && q.includes(m.toLowerCase()));
  if (matchedMerchant) {
    const matches = transactions.filter((t) => t.merchant === matchedMerchant);
    const total = matches.reduce((s, t) => s + Math.abs(t.amountCents), 0);
    const rows = matches
      .slice(0, 8)
      .map(
        (t) =>
          `| ${t.date} | ${accMap.get(t.accountId)?.name || 'Account'} | ${catMap.get(t.categoryId)?.name || t.categoryId} | ${formatCents(Math.abs(t.amountCents))} |`
      )
      .join('\n');

    return {
      model: 'Interactive Demo',
      toolsUsed: ['search_transactions'],
      reply: [
        `### ${matchedMerchant} Transactions`,
        `Found **${matches.length} transactions** totaling **${formatCents(total)}**:`,
        `| Date | Account | Category | Amount |`,
        `| --- | --- | --- | ---: |`,
        rows,
      ].join('\n\n'),
    };
  }

  // 7. Default: Full Year / 12-Month Spending & Category Breakdown
  const yearTxs = transactions.filter((t) => t.date.startsWith(currentYear));
  const scopeTxs = yearTxs.length >= 15 ? yearTxs : transactions;
  const scopeLabel = yearTxs.length >= 15 ? `${currentYear} Year-to-Date` : 'Last 12 Months';
  const cf = computeMonthlyCashFlow(scopeTxs);

  const ranked = Object.entries(cf.spendByCategory)
    .map(([slug, cents]) => ({
      name: catMap.get(slug)?.name || slug,
      cents,
      pct: cf.expenseCents > 0 ? ((cents / cf.expenseCents) * 100).toFixed(1) : '0.0',
    }))
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 8);

  const rows = ranked
    .map((r) => `| ${r.name} | ${formatCents(r.cents, false)} | ${r.pct}% |`)
    .join('\n');

  return {
    model: 'Interactive Demo',
    toolsUsed: ['get_cashflow_and_categories'],
    reply: [
      `### ${scopeLabel} Spending & Cash Flow`,
      `- **Total Income:** **${formatCents(cf.incomeCents, false)}**`,
      `- **Total Expenses:** **${formatCents(cf.expenseCents, false)}** (transfers of ${formatCents(cf.transferCents, false)} excluded)`,
      `- **Net Savings:** **${formatSignedCents(cf.netCents, false)}** (**${cf.savingsRate}%** savings rate)`,
      `| Top Category | Total Spent | Share |`,
      `| --- | ---: | ---: |`,
      rows,
      `Tip: Try editing a transaction category in **Transactions**, then ask me again — I compute answers live from your browser session!`,
    ].join('\n\n'),
  };
}
