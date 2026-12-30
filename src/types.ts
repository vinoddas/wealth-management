export type TxType = 'expense' | 'income' | 'transfer';

export type AccountGroup =
  | 'Cash'
  | 'Investments'
  | 'Manual Assets'
  | 'Credit Cards'
  | 'Loans';

export type AccountClass = 'asset' | 'liability';

export interface Account {
  id: string;
  ownerId: string;
  name: string;
  institution: string;
  mask: string;
  group: AccountGroup;
  accountClass: AccountClass;
  balanceCents: number;
  source: 'plaid' | 'manual';
  status: 'healthy' | 'needs_reauth' | 'manual';
  includeInNetWorth: boolean;
  connectionId?: string;
  externalId?: string;
  lastSyncedAt: string;
  updatedAt: string;
}

export interface Transaction {
  id: string;
  ownerId: string;
  accountId: string;
  date: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  merchant: string;
  rawName: string;
  type: TxType;
  categoryId: string;
  amountCents: number; // negative outflow, positive inflow
  pending: boolean;
  reviewed: boolean;
  userModified: boolean;
  isSplit: boolean;
  parentTxId?: string;
  transferPairId?: string;
  externalId?: string;
  pendingTransactionId?: string;
  notes: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  ownerId: string;
  slug: string;
  name: string;
  group: string;
  defaultType: TxType;
  color: string;
  sortOrder: number;
}

export interface MonthlyBudget {
  id: string;
  ownerId: string;
  monthKey: string; // YYYY-MM
  targets: Record<string, number>; // categorySlug -> targetCents
  updatedAt: string;
}

export type RuleMatchType = 'exact' | 'starts_with' | 'contains';
export type RuleAmountDirection = 'any' | 'outflow' | 'inflow';

export interface CategorizationRule {
  id: string;
  ownerId: string;
  pattern: string;
  matchType?: RuleMatchType;
  accountId?: string;
  direction?: RuleAmountDirection;
  minAmountCents?: number;
  maxAmountCents?: number;
  setCategoryId: string;
  setType: TxType;
  appliedCount: number;
  createdAt: string;
}

export interface NetWorthSnapshot {
  id: string;
  ownerId: string;
  date: string; // YYYY-MM-DD
  netWorthCents: number;
  assetsCents: number;
  liabilitiesCents: number;
  cashCents: number;
  investmentsCents: number;
  manualCents: number;
  creditCents: number;
  loansCents: number;
  updatedAt: string;
}

export interface PlaidConnectionSummary {
  id: string;
  itemId?: string;
  institutionName: string;
  status: 'healthy' | 'needs_reauth';
  lastSyncedAt: string;
  historyDaysRequested?: number;
}

export interface PlaidStatusResponse {
  configured: boolean;
  source?: 'byok' | 'server_default' | 'none';
  env: string;
  connections: PlaidConnectionSummary[];
}

export interface PlaidConfigStatus {
  configured: boolean;
  source: 'byok' | 'server_default' | 'none';
  env: 'production' | 'sandbox';
  maskedClientId: string;
  redirectUri: string;
  redirectUriConfigured: boolean;
  verifiedAt: string | null;
  updatedAt: string | null;
  connectedBanksCount: number;
  hasServerFallback?: boolean;
  redirectUriWarning?: string | null;
}

export interface ApprovedUserEntry {
  email: string;
  isAdmin: boolean;
  status: 'active' | 'invited' | 'revoked';
  signupMethod?: 'admin' | 'invited' | 'self_service';
  workspaceName?: string;
  plaidConfigured: boolean;
  plaidSource: 'byok' | 'server_default' | 'none';
  plaidEnv: string | null;
  connectedBanksCount: number;
  sharedMembersCount: number;
}

export interface ApprovedUsersResponse {
  adminEmail: string;
  appUrl: string;
  allowSelfSignup: boolean;
  users: ApprovedUserEntry[];
}

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export interface WorkspaceContext {
  authorized: boolean;
  email: string;
  canCreateWorkspace?: boolean;
  revoked?: boolean;
  role?: WorkspaceRole;
  isPlatformAdmin?: boolean;
  workspaceOwnerId?: string;
  ownerEmail?: string;
  workspaceName?: string;
  sharedWithEmails?: string[];
  editorEmails?: string[];
}

export interface MonthlySummaryCategoryRow {
  slug: string;
  name: string;
  color: string;
  spentCents: number;
  budgetCents: number;
  overBudget: boolean;
}

export interface MonthlySummaryData {
  monthKey: string;
  monthLabel: string;
  year: number;
  isFullYearEnd: boolean;
  generatedAt: string;
  cashFlow: {
    incomeCents: number;
    expenseCents: number;
    transferCents: number;
    netGapCents: number;
    savingsRate: number;
    spendRatioPct: number;
    transactionCount: number;
    unreviewedCount: number;
  };
  topCategories: MonthlySummaryCategoryRow[];
  wealth: {
    hasSnapshot: boolean;
    endingDate: string | null;
    endingNetWorthCents: number;
    assetsCents: number;
    liabilitiesCents: number;
    cashCents: number;
    investmentsCents: number;
    manualCents: number;
    momDeltaCents: number | null;
    momPct: number | null;
    momComparedTo: string | null;
    ytdDeltaCents: number | null;
    ytdPct: number | null;
    yoyDeltaCents: number | null;
    yoyPct: number | null;
  };
}

export interface MonthlySummaryMemberStatus {
  email: string;
  isOwner: boolean;
  enabled: boolean;
  lastSentMonthKey: string | null;
}

export interface MonthlySummaryEmailSections {
  wealthGrowth: boolean;
  assetBreakdown: boolean;
  cashFlowGap: boolean;
  topCategories: boolean;
  needsReview: boolean;
}

export interface MonthlySummarySettings {
  myEmail: string;
  myEnabled: boolean;
  myLastSentMonthKey: string | null;
  mySections: MonthlySummaryEmailSections;
  sendDayOfMonth: number;
  emailConfigured: boolean;
  senderEmail: string;
  isOwner: boolean;
  memberStatuses?: MonthlySummaryMemberStatus[];
}

export type AlertSeverity = 'urgent' | 'warning' | 'info';

export type AlertRuleKey =
  | 'largeTransaction'
  | 'bankReauth'
  | 'lowCash'
  | 'duplicateCharge'
  | 'netWorthSwing'
  | 'highCreditCard'
  | 'needsReviewWeekly'
  | 'recurringHike';

export interface AlertRulesConfig {
  largeTransaction: { enabled: boolean; email: boolean; thresholdDollars: number };
  bankReauth: { enabled: boolean; email: boolean };
  lowCash: { enabled: boolean; email: boolean; thresholdDollars: number };
  duplicateCharge: { enabled: boolean; email: boolean };
  netWorthSwing: { enabled: boolean; email: boolean; thresholdPercent: number };
  highCreditCard: { enabled: boolean; email: boolean; thresholdDollars: number };
  needsReviewWeekly: { enabled: boolean; email: boolean; minCount: number };
  recurringHike: {
    enabled: boolean;
    email: boolean;
    minIncreasePercent: number;
    minIncreaseDollars: number;
  };
}

export interface AlertSettings {
  myEmail: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  rules: AlertRulesConfig;
  emailConfigured: boolean;
  senderEmail: string;
}

export interface AlertItem {
  id: string;
  ownerId: string;
  recipientEmail: string;
  type: AlertRuleKey;
  severity: AlertSeverity;
  title: string;
  message: string;
  actionTab: 'overview' | 'transactions' | 'accounts';
  actionFilter?: 'needs_review' | null;
  read: boolean;
  dismissed: boolean;
  emailed: boolean;
  createdAt: string;
}

export type HoldingSource = 'cash' | 'rsu';

export interface Holding {
  id: string;
  ownerId: string;
  accountId: string;
  connectionId?: string;
  securityId: string;
  ticker: string;
  name: string;
  securityType: 'etf' | 'mutual_fund' | 'equity' | 'fixed_income' | 'cash' | 'other';
  rawType?: string;
  quantity: number;
  priceCents: number;
  marketValueCents: number;
  costBasisCents: number | null;
  priceAsOf?: string | null;
  avgHoldingYears?: number | null;
  holdingPeriodCapped?: boolean;
  firstAcquiredDate?: string | null;
  fundingSource?: HoldingSource;
  updatedAt: string;
}

export type ActiveTab =
  | 'overview'
  | 'cashflow'
  | 'investments'
  | 'transactions'
  | 'budgets'
  | 'accounts'
  | 'settings';
