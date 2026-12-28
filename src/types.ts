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

export interface CategorizationRule {
  id: string;
  ownerId: string;
  pattern: string;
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
  itemId: string;
  institutionName: string;
  status: 'healthy' | 'needs_reauth';
  lastSyncedAt: string;
}

export interface PlaidStatusResponse {
  configured: boolean;
  env: string;
  connections: PlaidConnectionSummary[];
}

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export interface WorkspaceContext {
  authorized: boolean;
  email: string;
  role?: WorkspaceRole;
  workspaceOwnerId?: string;
  ownerEmail?: string;
  sharedWithEmails?: string[];
  editorEmails?: string[];
}

export type ActiveTab = 'overview' | 'transactions' | 'budgets' | 'accounts';
