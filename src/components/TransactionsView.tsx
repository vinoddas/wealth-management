import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Filter,
  Link2,
  Plus,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Unlink,
  Upload,
  X,
} from 'lucide-react';
import {
  formatCents,
  formatSignedCents,
  parseBankCsv,
  type ParsedCsvRow,
} from '../data/defaults';
import { analyzeTransferPairs, type TransferPairMatch } from '../data/transferMatcher';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { CategorySelect, type OpenCategoriesOptions } from './CategorySelect';
import type {
  Account,
  CategorizationRule,
  Category,
  Transaction,
  TxType,
} from '../types';

export type QuickFilter = 'all' | 'needs_review' | 'expense' | 'income' | 'transfer';

interface TransactionsViewProps {
  accounts: Account[];
  transactions: Transaction[];
  categories: Category[];
  rules: CategorizationRule[];
  quickFilter: QuickFilter;
  categoryFilter: string;
  canEdit?: boolean;
  onChangeQuickFilter: (f: QuickFilter) => void;
  onChangeCategoryFilter: (cat: string) => void;
  onUpdateTxType: (tx: Transaction, type: TxType) => void;
  onUpdateTxCategory: (tx: Transaction, categoryId: string) => void;
  onUpdateTxMeta: (tx: Transaction, patch: { merchant?: string; notes?: string }) => void;
  onMarkReviewed: (tx: Transaction) => void;
  onDeleteTx: (txId: string) => void;
  onBulkUpdate: (ids: string[], patch: { type?: TxType; categoryId?: string; reviewed?: boolean }) => void;
  onPairTransfers: (pairs: TransferPairMatch[]) => Promise<void>;
  onUnpairTransfer: (pair: TransferPairMatch) => Promise<void>;
  onSplitTx: (original: Transaction, parts: { categoryId: string; amountCents: number }[]) => void;
  onAddManualTx: (input: {
    accountId: string;
    date: string;
    merchant: string;
    type: TxType;
    categoryId: string;
    amountDollars: number;
    notes: string;
  }) => void;
  onImportCsv: (accountId: string, rows: ParsedCsvRow[]) => Promise<void>;
  onCleanupOrphans: () => Promise<void>;
  onOpenRules: () => void;
  onOpenCategories?: (options: OpenCategoriesOptions) => void;
}

type DisplayRow =
  | { kind: 'single'; tx: Transaction }
  | { kind: 'pair'; pair: TransferPairMatch };

export const TransactionsView: React.FC<TransactionsViewProps> = ({
  accounts,
  transactions,
  categories,
  rules,
  quickFilter,
  categoryFilter,
  canEdit = true,
  onChangeQuickFilter,
  onChangeCategoryFilter,
  onUpdateTxType,
  onUpdateTxCategory,
  onUpdateTxMeta,
  onMarkReviewed,
  onDeleteTx,
  onBulkUpdate,
  onPairTransfers,
  onUnpairTransfer,
  onSplitTx,
  onAddManualTx,
  onImportCsv,
  onCleanupOrphans,
  onOpenRules,
  onOpenCategories,
}) => {
  const [search, setSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState('all');
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [hideTransfers, setHideTransfers] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sampat_hide_transfers') === 'true';
    } catch {
      return false;
    }
  });
  const [expandedPairKeys, setExpandedPairKeys] = useState<Set<string>>(new Set());
  const [showSuggestedPreview, setShowSuggestedPreview] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkType, setBulkType] = useState<string>('');
  const [bulkCat, setBulkCat] = useState<string>('');
  const [cleaningOrphans, setCleaningOrphans] = useState(false);

  // Inline note/merchant editing state
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [editMerchant, setEditMerchant] = useState('');
  const [editNotes, setEditNotes] = useState('');

  // Modals
  const [splitTarget, setSplitTarget] = useState<Transaction | null>(null);
  const [splitPart1Cat, setSplitPart1Cat] = useState('groceries');
  const [splitPart1Amt, setSplitPart1Amt] = useState('');
  const [splitPart2Cat, setSplitPart2Cat] = useState('shopping');
  const [splitPart2Amt, setSplitPart2Amt] = useState('');

  const [showManualModal, setShowManualModal] = useState(false);
  const [manualMerchant, setManualMerchant] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualType, setManualType] = useState<TxType>('expense');
  const [manualCat, setManualCat] = useState('groceries');
  const [manualDate, setManualDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [manualAccountId, setManualAccountId] = useState('');
  const [manualNotes, setManualNotes] = useState('');

  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvAccountId, setCsvAccountId] = useState('');
  const [csvText, setCsvText] = useState('');
  const [csvBusy, setCsvBusy] = useState(false);

  useEscapeKey(Boolean(splitTarget), () => setSplitTarget(null));
  useEscapeKey(showManualModal, () => setShowManualModal(false));
  useEscapeKey(showCsvModal, () => setShowCsvModal(false));

  function toggleHideTransfers() {
    setHideTransfers((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sampat_hide_transfers', String(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }

  function togglePairExpanded(pairKey: string) {
    setExpandedPairKeys((prev) => {
      const next = new Set(prev);
      if (next.has(pairKey)) next.delete(pairKey);
      else next.add(pairKey);
      return next;
    });
  }

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.slug, c])), [categories]);

  const orphanCount = useMemo(
    () => transactions.filter((t) => !accountMap.has(t.accountId)).length,
    [transactions, accountMap]
  );

  const groupedCategories = useMemo(() => {
    const sorted = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
    const groups: Record<string, Category[]> = {};
    for (const c of sorted) {
      if (!groups[c.group]) groups[c.group] = [];
      groups[c.group].push(c);
    }
    return Object.entries(groups);
  }, [categories]);

  const transferAnalysis = useMemo(
    () => analyzeTransferPairs(transactions, accounts),
    [transactions, accounts]
  );

  const reviewCount = useMemo(
    () => transactions.filter((t) => !t.reviewed).length,
    [transactions]
  );

  const transferCount = useMemo(
    () => transactions.filter((t) => t.type === 'transfer').length,
    [transactions]
  );

  const effectiveHideTransfers = hideTransfers && quickFilter !== 'transfer';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...transactions]
      .filter((t) => {
        if (effectiveHideTransfers && t.type === 'transfer') return false;
        if (quickFilter === 'needs_review' && t.reviewed) return false;
        if (['expense', 'income', 'transfer'].includes(quickFilter) && t.type !== quickFilter) {
          return false;
        }
        if (categoryFilter !== 'all' && t.categoryId !== categoryFilter) return false;
        if (accountFilter !== 'all' && t.accountId !== accountFilter) return false;
        if (q) {
          const catName = categoryMap.get(t.categoryId)?.name || '';
          const accName = accountMap.get(t.accountId)?.name || '';
          const hay = `${t.merchant} ${t.rawName} ${t.notes} ${catName} ${accName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [
    transactions,
    effectiveHideTransfers,
    quickFilter,
    categoryFilter,
    accountFilter,
    search,
    categoryMap,
    accountMap,
  ]);

  // Collapse confirmed/already-transfer pairs into single From -> To rows when viewing All Accounts
  const { displayRows, collapsedPairCount } = useMemo(() => {
    if (accountFilter !== 'all') {
      return {
        displayRows: filtered.map((tx): DisplayRow => ({ kind: 'single', tx })),
        collapsedPairCount: 0,
      };
    }
    const visibleIds = new Set(filtered.map((t) => t.id));
    const emittedPairs = new Set<string>();
    const rows: DisplayRow[] = [];
    let pairCount = 0;

    for (const tx of filtered) {
      const pair = transferAnalysis.collapsedPairByTxId.get(tx.id);
      if (pair && visibleIds.has(pair.outflow.id) && visibleIds.has(pair.inflow.id)) {
        if (!emittedPairs.has(pair.pairKey)) {
          emittedPairs.add(pair.pairKey);
          rows.push({ kind: 'pair', pair });
          pairCount++;
        }
      } else {
        rows.push({ kind: 'single', tx });
      }
    }
    return { displayRows: rows, collapsedPairCount: pairCount };
  }, [filtered, accountFilter, transferAnalysis]);

  const { inflowCents, outflowCents } = useMemo(() => {
    let inflow = 0;
    let outflow = 0;
    for (const t of filtered) {
      if (t.type === 'income') inflow += Math.abs(t.amountCents);
      else if (t.type === 'expense') outflow += Math.abs(t.amountCents);
    }
    return { inflowCents: inflow, outflowCents: outflow };
  }, [filtered]);

  const csvPreviewRows = useMemo(() => parseBankCsv(csvText), [csvText]);

  const txAccounts = useMemo(
    () => accounts.filter((a) => a.group !== 'Manual Assets'),
    [accounts]
  );

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((t) => selectedIds.has(t.id));

  function toggleAllVisible(checked: boolean) {
    if (checked) {
      setSelectedIds(new Set(filtered.map((t) => t.id)));
    } else {
      setSelectedIds(new Set());
    }
  }

  function toggleIds(ids: string[], checked: boolean) {
    const next = new Set(selectedIds);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    setSelectedIds(next);
  }

  function openSplit(tx: Transaction) {
    const total = Math.abs(tx.amountCents) / 100;
    const p1 = +(total * 0.6).toFixed(2);
    const p2 = +(total - p1).toFixed(2);
    setSplitTarget(tx);
    setSplitPart1Cat('groceries');
    setSplitPart2Cat(tx.categoryId || 'shopping');
    setSplitPart1Amt(p1.toFixed(2));
    setSplitPart2Amt(p2.toFixed(2));
  }

  const splitTotalCents = splitTarget ? Math.abs(splitTarget.amountCents) : 0;
  const split1Cents = Math.round((Number(splitPart1Amt) || 0) * 100);
  const split2Cents = Math.round((Number(splitPart2Amt) || 0) * 100);
  const splitDiffCents = splitTotalCents - (split1Cents + split2Cents);
  const splitValid = splitDiffCents === 0 && split1Cents > 0 && split2Cents > 0;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Transactions</h1>
          <p className="text-xs text-muted">
            Click any <strong>Type</strong> or <strong>Category</strong> cell to edit inline ·
            Double-click merchant to rename or add notes
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenCategories && (
            <button
              onClick={() => onOpenCategories({ mode: 'list' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] cursor-pointer transition"
            >
              <Tag className="w-3.5 h-3.5 text-[var(--primary)]" />
              Categories
            </button>
          )}
          <button
            onClick={onOpenRules}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] cursor-pointer transition"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--primary)]" />
            Rules ({rules.length})
          </button>
          <button
            onClick={() => {
              setCsvAccountId(txAccounts[0]?.id || accounts[0]?.id || '');
              setShowCsvModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Import CSV
          </button>
          <button
            onClick={() => {
              setManualAccountId(txAccounts[0]?.id || accounts[0]?.id || '');
              setShowManualModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Transaction
          </button>
        </div>
      </div>

      {/* Orphaned Transactions Cleanup Banner */}
      {orphanCount > 0 && (
        <div className="p-3.5 rounded-xl border border-[var(--warning)] soft-warning flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <strong>
              {orphanCount} transaction{orphanCount === 1 ? '' : 's'} without an account
              (showing &ldquo;—&rdquo;):
            </strong>{' '}
            These came from a previously removed or re-linked bank account.
          </div>
          <button
            disabled={cleaningOrphans}
            onClick={async () => {
              setCleaningOrphans(true);
              try {
                await onCleanupOrphans();
              } finally {
                setCleaningOrphans(false);
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-[var(--warning)] text-slate-950 font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
          >
            {cleaningOrphans ? 'Cleaning up...' : 'Clean Up Orphaned Transactions'}
          </button>
        </div>
      )}

      {/* Smart Transfer Pair Detection Banner */}
      {canEdit && transferAnalysis.suggestedPairs.length > 0 && (
        <div className="p-3.5 rounded-xl border border-[var(--primary)]/40 bg-[color-mix(in_srgb,var(--primary)_7%,var(--card))] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="p-1.5 rounded-lg bg-[var(--primary)]/15 text-[var(--primary)] shrink-0 mt-0.5">
                <ArrowRightLeft className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-fg">
                  {transferAnalysis.suggestedPairs.length} matching transfer pair
                  {transferAnalysis.suggestedPairs.length === 1 ? '' : 's'} detected across accounts
                </div>
                <p className="text-muted mt-0.5">
                  Opposite-sign transactions within 5 days (e.g., bank outflow + credit card or
                  brokerage inflow). Pairing marks both legs as <strong>Transfer</strong> and
                  collapses them into one row so they don&apos;t double-count.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowSuggestedPreview((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-theme surface-card text-fg hover:border-[var(--primary)] cursor-pointer transition"
              >
                {showSuggestedPreview ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                {showSuggestedPreview ? 'Hide preview' : `Preview (${transferAnalysis.suggestedPairs.length})`}
              </button>
              <button
                type="button"
                disabled={pairingBusy}
                onClick={async () => {
                  setPairingBusy(true);
                  try {
                    await onPairTransfers(transferAnalysis.suggestedPairs);
                    setShowSuggestedPreview(false);
                  } finally {
                    setPairingBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer transition"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {pairingBusy
                  ? 'Pairing...'
                  : `Pair All (${transferAnalysis.suggestedPairs.length}) as Transfers`}
              </button>
            </div>
          </div>

          {showSuggestedPreview && (
            <div className="border-t border-theme pt-2.5 space-y-1.5 max-h-60 overflow-y-auto">
              {transferAnalysis.suggestedPairs.map((pair) => {
                const fromAcc = accountMap.get(pair.outflow.accountId)?.name || 'Account';
                const toAcc = accountMap.get(pair.inflow.accountId)?.name || 'Account';
                return (
                  <div
                    key={pair.pairKey}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg surface-card border border-theme"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-muted tabular-nums whitespace-nowrap">
                        {pair.outflow.date === pair.inflow.date
                          ? pair.outflow.date.slice(5)
                          : `${pair.outflow.date.slice(5)} → ${pair.inflow.date.slice(5)}`}
                      </span>
                      <span className="font-medium text-fg truncate">
                        {fromAcc} <span className="text-muted">→</span> {toAcc}
                      </span>
                      <span className="text-muted truncate max-w-[220px]">
                        ({pair.outflow.merchant} ↔ {pair.inflow.merchant})
                      </span>
                      {pair.isOneSided && (
                        <span className="px-1.5 py-0.5 rounded soft-warning text-[11px]">
                          1-sided transfer
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-semibold tabular-nums text-fg">
                        {formatCents(pair.amountCents)}
                      </span>
                      <button
                        type="button"
                        disabled={pairingBusy}
                        onClick={async () => {
                          setPairingBusy(true);
                          try {
                            await onPairTransfers([pair]);
                          } finally {
                            setPairingBusy(false);
                          }
                        }}
                        className="px-2.5 py-1 rounded-md bg-[var(--primary)]/15 text-[var(--primary)] font-medium hover:bg-[var(--primary)] hover:text-[var(--primary-fg)] cursor-pointer transition"
                      >
                        Pair
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Filter Bar */}
      <div className="surface-card border rounded-2xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search merchant, bank memo, account, category, or notes..."
              className="input-theme w-full rounded-lg pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <button
            onClick={() => setShowMobileFilters((v) => !v)}
            className="sm:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border border-theme surface-bg cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5" />
            Filters
          </button>
          <div
            className={`${
              showMobileFilters ? 'flex' : 'hidden'
            } sm:flex flex-wrap items-center gap-2 w-full sm:w-auto`}
          >
            <select
              value={accountFilter}
              onChange={(e) => setAccountFilter(e.target.value)}
              className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="all">All Accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <CategorySelect
              ariaLabel="Filter by category"
              value={categoryFilter}
              categories={categories}
              groupedCategories={groupedCategories}
              canEdit={canEdit}
              onOpenCategories={onOpenCategories}
              leadingOption={{ value: 'all', label: 'All Categories' }}
              onChange={(slug) => onChangeCategoryFilter(slug)}
              className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap">
            {(
              [
                { id: 'all', label: `All (${transactions.length})` },
                { id: 'needs_review', label: `Needs Review (${reviewCount})` },
                { id: 'expense', label: 'Expenses' },
                { id: 'income', label: 'Income' },
                { id: 'transfer', label: `Transfers (${transferCount})` },
              ] as { id: QuickFilter; label: string }[]
            ).map((p) => (
              <button
                key={p.id}
                onClick={() => onChangeQuickFilter(p.id)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition ${
                  quickFilter === p.id
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'surface-bg border border-theme text-muted hover:text-fg'
                }`}
              >
                {p.label}
              </button>
            ))}

            {quickFilter !== 'transfer' && transferCount > 0 && (
              <button
                type="button"
                onClick={toggleHideTransfers}
                title={
                  hideTransfers
                    ? 'Transfers are hidden in this view. Click to show transfers.'
                    : 'Hide internal transfers & credit card payments from this view.'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition ml-1 ${
                  hideTransfers
                    ? 'border border-[var(--primary)] bg-[var(--primary)]/12 text-[var(--primary)]'
                    : 'surface-bg border border-theme text-muted hover:text-fg'
                }`}
              >
                {hideTransfers ? (
                  <>
                    <Eye className="w-3 h-3" />
                    Transfers Hidden
                  </>
                ) : (
                  <>
                    <EyeOff className="w-3 h-3" />
                    Hide Transfers
                  </>
                )}
              </button>
            )}
          </div>

          <div className="text-xs text-muted tabular-nums">
            Showing {displayRows.length}
            {collapsedPairCount > 0 ? ` (${collapsedPairCount} paired)` : ''} · In{' '}
            <strong className="text-[var(--success)]">{formatCents(inflowCents, false)}</strong> ·
            Out <strong className="text-fg">{formatCents(outflowCents, false)}</strong>
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="surface-card border-2 border-[var(--primary)] rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-semibold">
            {selectedIds.size} transaction{selectedIds.size > 1 ? 's' : ''} selected
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={bulkType}
              onChange={(e) => setBulkType(e.target.value)}
              className="input-theme rounded-lg px-2 py-1 text-xs"
            >
              <option value="">Set Type...</option>
              <option value="expense">Expense</option>
              <option value="income">Income</option>
              <option value="transfer">Transfer</option>
            </select>
            <CategorySelect
              ariaLabel="Bulk set category"
              value={bulkCat}
              categories={categories}
              groupedCategories={groupedCategories}
              canEdit={canEdit}
              onOpenCategories={onOpenCategories}
              leadingOption={{ value: '', label: 'Set Category...' }}
              onChange={(slug) => setBulkCat(slug)}
              className="input-theme rounded-lg px-2 py-1 text-xs cursor-pointer"
            />
            <button
              onClick={() => {
                onBulkUpdate(Array.from(selectedIds), {
                  type: (bulkType || undefined) as TxType | undefined,
                  categoryId: bulkCat || undefined,
                  reviewed: true,
                });
                setSelectedIds(new Set());
                setBulkType('');
                setBulkCat('');
              }}
              className="px-3 py-1 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
            >
              Apply
            </button>
            <button
              onClick={() => {
                onBulkUpdate(Array.from(selectedIds), { reviewed: true });
                setSelectedIds(new Set());
              }}
              className="px-3 py-1 rounded-lg text-xs font-medium soft-success cursor-pointer"
            >
              Mark Reviewed
            </button>
            <button
              onClick={() => setSelectedIds(new Set())}
              className="px-2 py-1 text-xs text-muted hover:text-fg cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Ledger Table */}
      <div className="surface-card border rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-theme surface-bg text-xs text-muted">
                <th className="py-2.5 pl-3 pr-1.5 w-8">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={(e) => toggleAllVisible(e.target.checked)}
                    className="cursor-pointer accent-[var(--primary)]"
                  />
                </th>
                <th className="py-2.5 px-1.5 font-medium whitespace-nowrap">Date</th>
                <th className="py-2.5 px-1.5 font-medium">Merchant</th>
                <th className="py-2.5 px-1.5 font-medium whitespace-nowrap">Account</th>
                <th className="py-2.5 px-1.5 font-medium whitespace-nowrap">Type</th>
                <th className="py-2.5 px-1.5 font-medium whitespace-nowrap">Category</th>
                <th className="py-2.5 px-1.5 font-medium text-right whitespace-nowrap">Amount</th>
                <th className="py-2.5 pl-1.5 pr-3 font-medium text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] text-sm">
              {displayRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-muted">
                    No transactions match your current filters.
                  </td>
                </tr>
              ) : (
                displayRows.map((row) => {
                  const renderSingleRow = (
                    tx: Transaction,
                    nestedRole?: 'outflow' | 'inflow'
                  ) => {
                    const acc = accountMap.get(tx.accountId);
                    const typeBadge =
                      tx.type === 'income'
                        ? 'soft-success'
                        : tx.type === 'transfer'
                          ? 'soft-muted'
                          : 'soft-primary';
                    const amtColor =
                      tx.type === 'income'
                        ? 'text-[var(--success)]'
                        : tx.type === 'transfer'
                          ? 'text-muted'
                          : 'text-fg';
                    const isEditing = editingTxId === tx.id;
                    const suggestedPair = transferAnalysis.suggestedPairByTxId.get(tx.id);
                    const collapsedPair =
                      !nestedRole && accountFilter !== 'all'
                        ? transferAnalysis.collapsedPairByTxId.get(tx.id)
                        : undefined;
                    const counterpartyAccName = collapsedPair
                      ? accountMap.get(
                          collapsedPair.outflow.id === tx.id
                            ? collapsedPair.inflow.accountId
                            : collapsedPair.outflow.accountId
                        )?.name
                      : undefined;
                    const suggestedPartnerAcc = suggestedPair
                      ? accountMap.get(
                          suggestedPair.outflow.id === tx.id
                            ? suggestedPair.inflow.accountId
                            : suggestedPair.outflow.accountId
                        )?.name || 'another account'
                      : undefined;
                    const suggestedPartnerDate = suggestedPair
                      ? (suggestedPair.outflow.id === tx.id
                          ? suggestedPair.inflow.date
                          : suggestedPair.outflow.date
                        ).slice(5)
                      : undefined;

                    return (
                      <tr
                        key={nestedRole ? `nested_${tx.id}` : tx.id}
                        className={
                          nestedRole
                            ? 'bg-[color-mix(in_srgb,var(--primary)_4%,transparent)] hover:bg-[color-mix(in_srgb,var(--primary)_8%,transparent)] transition'
                            : 'hover:bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] transition'
                        }
                      >
                        <td className="py-2.5 pl-3 pr-1.5">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(tx.id)}
                            onChange={(e) => toggleIds([tx.id], e.target.checked)}
                            className="cursor-pointer accent-[var(--primary)]"
                          />
                        </td>
                        <td className="py-2.5 px-1.5 text-xs text-muted tabular-nums whitespace-nowrap">
                          {nestedRole ? (
                            <span className="inline-flex items-center gap-1 pl-1">
                              <span className="text-[10px] opacity-60">↳</span>
                              {tx.date.slice(5)}
                            </span>
                          ) : (
                            tx.date.slice(5)
                          )}
                        </td>
                        <td className="py-2.5 px-1.5">
                          <div className="min-w-0 max-w-[200px] lg:max-w-[230px] xl:max-w-[280px] overflow-hidden">
                            {isEditing ? (
                              <div className="space-y-1">
                                <input
                                  value={editMerchant}
                                  onChange={(e) => setEditMerchant(e.target.value)}
                                  className="input-theme w-full rounded px-2 py-0.5 text-xs"
                                  placeholder="Merchant name"
                                />
                                <div className="flex gap-1">
                                  <input
                                    value={editNotes}
                                    onChange={(e) => setEditNotes(e.target.value)}
                                    className="input-theme flex-1 rounded px-2 py-0.5 text-xs"
                                    placeholder="Add note..."
                                  />
                                  <button
                                    onClick={() => {
                                      onUpdateTxMeta(tx, {
                                        merchant: editMerchant.trim() || tx.merchant,
                                        notes: editNotes,
                                      });
                                      setEditingTxId(null);
                                    }}
                                    className="px-2 py-0.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-xs cursor-pointer"
                                  >
                                    Save
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div
                                onDoubleClick={() => {
                                  setEditingTxId(tx.id);
                                  setEditMerchant(tx.merchant);
                                  setEditNotes(tx.notes);
                                }}
                                title={`${tx.merchant}${tx.notes ? ` · ${tx.notes}` : ''} (Double-click to edit)`}
                                className={`cursor-text ${nestedRole ? 'pl-2' : ''}`}
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {nestedRole && (
                                    <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded soft-muted shrink-0">
                                      {nestedRole === 'outflow' ? 'From' : 'To'}
                                    </span>
                                  )}
                                  <span className="font-medium truncate">{tx.merchant}</span>
                                  {tx.pending && (
                                    <span className="text-xs px-1.5 py-0.5 rounded soft-muted shrink-0">
                                      Pending
                                    </span>
                                  )}
                                  {tx.isSplit && (
                                    <span className="text-xs px-1.5 py-0.5 rounded soft-primary shrink-0">
                                      Split
                                    </span>
                                  )}
                                  {counterpartyAccName && (
                                    <span
                                      title={`Paired transfer with ${counterpartyAccName}`}
                                      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded soft-muted shrink-0 max-w-[110px] truncate"
                                    >
                                      <ArrowRightLeft className="w-2.5 h-2.5 shrink-0" />
                                      <span className="truncate">
                                        {tx.amountCents < 0 ? 'To' : 'From'} {counterpartyAccName}
                                      </span>
                                    </span>
                                  )}
                                  {suggestedPair && canEdit && (
                                    <button
                                      onClick={() => onPairTransfers([suggestedPair])}
                                      title={`Matches opposite amount in ${suggestedPartnerAcc} on ${suggestedPartnerDate}. Click to pair both legs as Transfer.`}
                                      className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded soft-warning shrink-0 cursor-pointer hover:opacity-90"
                                    >
                                      <Sparkles className="w-3 h-3" />
                                      Pair?
                                    </button>
                                  )}
                                </div>
                                <div className="text-xs text-muted truncate">
                                  {tx.notes || tx.rawName}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-1.5 text-xs text-muted">
                          <div
                            className="max-w-[125px] truncate"
                            title={acc?.name || '—'}
                          >
                            {acc?.name || '—'}
                          </div>
                        </td>
                        <td className="py-2.5 px-1.5">
                          <select
                            aria-label={`Type for ${tx.merchant}`}
                            value={tx.type}
                            onChange={(e) => onUpdateTxType(tx, e.target.value as TxType)}
                            className={`rounded-full px-2 py-1 text-xs font-medium border-0 cursor-pointer ${typeBadge}`}
                          >
                            <option value="expense">Expense</option>
                            <option value="income">Income</option>
                            <option value="transfer">Transfer</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-1.5">
                          <CategorySelect
                            ariaLabel={`Category for ${tx.merchant}`}
                            value={tx.categoryId}
                            categories={categories}
                            groupedCategories={groupedCategories}
                            canEdit={canEdit}
                            onOpenCategories={onOpenCategories}
                            onChange={(slug) => onUpdateTxCategory(tx, slug)}
                            className={`input-theme rounded-lg px-2 py-1 text-xs cursor-pointer w-[136px] max-w-[136px] truncate ${
                              tx.categoryId === 'uncategorized' ? 'border-[var(--warning)]' : ''
                            }`}
                          />
                        </td>
                        <td
                          className={`py-2.5 px-1.5 text-right font-semibold tabular-nums whitespace-nowrap ${amtColor}`}
                        >
                          {tx.type === 'income'
                            ? formatSignedCents(Math.abs(tx.amountCents))
                            : formatCents(tx.amountCents)}
                        </td>
                        <td className="py-2.5 pl-1.5 pr-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => openSplit(tx)}
                              title="Split transaction"
                              className="p-1.5 rounded-md text-xs border border-theme surface-bg hover:opacity-80 cursor-pointer"
                            >
                              <Scissors className="w-3.5 h-3.5" />
                            </button>
                            {tx.reviewed ? (
                              <span title="Reviewed" className="px-1.5 text-xs text-muted">
                                ✓
                              </span>
                            ) : (
                              <button
                                onClick={() => onMarkReviewed(tx)}
                                title="Approve & mark reviewed"
                                className="px-2 py-1 rounded-md text-xs font-medium soft-success cursor-pointer"
                              >
                                Review
                              </button>
                            )}
                            <button
                              onClick={() => onDeleteTx(tx.id)}
                              title="Delete transaction"
                              className="p-1.5 rounded-md text-muted hover:text-[var(--error)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  };

                  if (row.kind === 'single') {
                    return renderSingleRow(row.tx);
                  }

                  const { pair } = row;
                  const { outflow, inflow } = pair;
                  const isExpanded = expandedPairKeys.has(pair.pairKey);
                  const fromAcc = accountMap.get(outflow.accountId)?.name || 'Account';
                  const toAcc = accountMap.get(inflow.accountId)?.name || 'Account';
                  const bothSelected =
                    selectedIds.has(outflow.id) && selectedIds.has(inflow.id);
                  const bothReviewed = outflow.reviewed && inflow.reviewed;

                  return (
                    <React.Fragment key={pair.pairKey}>
                      <tr className="hover:bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] transition">
                        <td className="py-2.5 pl-3 pr-1.5">
                          <input
                            type="checkbox"
                            checked={bothSelected}
                            onChange={(e) =>
                              toggleIds([outflow.id, inflow.id], e.target.checked)
                            }
                            className="cursor-pointer accent-[var(--primary)]"
                          />
                        </td>
                        <td
                          className="py-2.5 px-1.5 text-xs text-muted tabular-nums whitespace-nowrap"
                          title={`Outflow ${outflow.date} · Inflow ${inflow.date}`}
                        >
                          <div>{outflow.date.slice(5)}</div>
                          {inflow.date !== outflow.date && (
                            <div className="text-[10px] opacity-75">→ {inflow.date.slice(5)}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-1.5">
                          <div className="min-w-0 max-w-[200px] lg:max-w-[230px] xl:max-w-[280px] overflow-hidden">
                            <button
                              type="button"
                              onClick={() => togglePairExpanded(pair.pairKey)}
                              className="text-left w-full group cursor-pointer"
                              title={`${fromAcc} → ${toAcc} (Click to inspect or edit both legs)`}
                            >
                              <div className="flex items-center gap-1 min-w-0">
                                <span className="text-muted group-hover:text-fg transition shrink-0">
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                </span>
                                <ArrowRightLeft className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
                                <span className="font-medium text-fg truncate">
                                  {fromAcc}
                                </span>
                                <ArrowRight className="w-3 h-3 text-muted shrink-0" />
                                <span className="font-medium text-fg truncate">
                                  {toAcc}
                                </span>
                              </div>
                              <div className="text-xs text-muted truncate pl-5">
                                {outflow.merchant === inflow.merchant
                                  ? outflow.merchant
                                  : `${outflow.merchant} ↔ ${inflow.merchant}`}
                              </div>
                            </button>
                          </div>
                        </td>
                        <td className="py-2.5 px-1.5 text-xs text-muted whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded soft-muted text-[11px]">
                            2 legs
                          </span>
                        </td>
                        <td className="py-2.5 px-1.5">
                          <span
                            title={
                              pair.status === 'linked'
                                ? 'Linked internal transfer (excluded from income & spending)'
                                : 'Matched transfer pair (excluded from income & spending)'
                            }
                            className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium soft-muted whitespace-nowrap"
                          >
                            <Link2 className="w-3 h-3" />
                            Transfer
                          </span>
                        </td>
                        <td className="py-2.5 px-1.5">
                          <CategorySelect
                            ariaLabel={`Category for transfer ${fromAcc} to ${toAcc}`}
                            value={outflow.categoryId}
                            categories={categories}
                            groupedCategories={groupedCategories}
                            canEdit={canEdit}
                            onOpenCategories={onOpenCategories}
                            onChange={(slug) =>
                              onBulkUpdate([outflow.id, inflow.id], {
                                categoryId: slug,
                                reviewed: true,
                              })
                            }
                            className="input-theme rounded-lg px-2 py-1 text-xs cursor-pointer w-[136px] max-w-[136px] truncate"
                          />
                        </td>
                        <td className="py-2.5 px-1.5 text-right font-semibold tabular-nums whitespace-nowrap text-muted">
                          {formatCents(pair.amountCents)}
                        </td>
                        <td className="py-2.5 pl-1.5 pr-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {bothReviewed ? (
                              <span title="Both legs reviewed" className="px-1.5 text-xs text-muted">
                                ✓
                              </span>
                            ) : (
                              <button
                                onClick={() =>
                                  onBulkUpdate([outflow.id, inflow.id], { reviewed: true })
                                }
                                title="Approve & mark both legs reviewed"
                                className="px-2 py-1 rounded-md text-xs font-medium soft-success cursor-pointer"
                              >
                                Review
                              </button>
                            )}
                            {canEdit && (
                              <button
                                onClick={() => onUnpairTransfer(pair)}
                                title="Not a transfer? Unpair into separate Expense & Income rows"
                                className="p-1.5 rounded-md text-muted hover:text-[var(--warning)] cursor-pointer"
                              >
                                <Unlink className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <>
                          {renderSingleRow(outflow, 'outflow')}
                          {renderSingleRow(inflow, 'inflow')}
                        </>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Split Modal */}
      {splitTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setSplitTarget(null)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-base">Split Transaction</h3>
                <p className="text-xs text-muted">
                  {splitTarget.merchant} · Total {formatCents(splitTotalCents)}
                </p>
              </div>
              <button
                onClick={() => setSplitTarget(null)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="space-y-1.5">
                <label className="text-muted block">Split 1</label>
                <div className="flex gap-2">
                  <CategorySelect
                    ariaLabel="Split 1 category"
                    value={splitPart1Cat}
                    categories={categories}
                    groupedCategories={groupedCategories}
                    canEdit={canEdit}
                    onOpenCategories={onOpenCategories}
                    onChange={(slug) => setSplitPart1Cat(slug)}
                    className="input-theme flex-1 rounded-lg px-2.5 py-1.5 cursor-pointer"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={splitPart1Amt}
                    onChange={(e) => setSplitPart1Amt(e.target.value)}
                    className="input-theme w-28 rounded-lg px-2.5 py-1.5 text-right tabular-nums"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-muted block">Split 2</label>
                <div className="flex gap-2">
                  <CategorySelect
                    ariaLabel="Split 2 category"
                    value={splitPart2Cat}
                    categories={categories}
                    groupedCategories={groupedCategories}
                    canEdit={canEdit}
                    onOpenCategories={onOpenCategories}
                    onChange={(slug) => setSplitPart2Cat(slug)}
                    className="input-theme flex-1 rounded-lg px-2.5 py-1.5 cursor-pointer"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={splitPart2Amt}
                    onChange={(e) => setSplitPart2Amt(e.target.value)}
                    className="input-theme w-28 rounded-lg px-2.5 py-1.5 text-right tabular-nums"
                  />
                </div>
              </div>
              <div
                className={`px-3 py-2 rounded-lg tabular-nums ${
                  splitValid ? 'soft-success' : 'soft-warning'
                }`}
              >
                {splitValid
                  ? 'Balanced · $0.00 left to allocate'
                  : `${formatCents(splitDiffCents)} remaining to match ${formatCents(splitTotalCents)}`}
              </div>
            </div>
            <div className="p-4 border-t border-theme flex justify-end gap-2">
              <button
                onClick={() => setSplitTarget(null)}
                className="px-3 py-1.5 rounded-lg text-xs border border-theme cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={!splitValid}
                onClick={() => {
                  onSplitTx(splitTarget, [
                    { categoryId: splitPart1Cat, amountCents: split1Cents },
                    { categoryId: splitPart2Cat, amountCents: split2Cents },
                  ]);
                  setSplitTarget(null);
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] disabled:opacity-40 cursor-pointer"
              >
                Save Split
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Transaction Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowManualModal(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <h3 className="font-semibold text-base">Add Manual Transaction</h3>
              <button
                onClick={() => setShowManualModal(false)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const amt = Number(manualAmount);
                if (!manualMerchant.trim() || !amt || !manualAccountId) return;
                onAddManualTx({
                  accountId: manualAccountId,
                  date: manualDate,
                  merchant: manualMerchant,
                  type: manualType,
                  categoryId: manualCat,
                  amountDollars: amt,
                  notes: manualNotes,
                });
                setManualMerchant('');
                setManualAmount('');
                setManualNotes('');
                setShowManualModal(false);
              }}
              className="p-4 space-y-3 text-xs"
            >
              <div>
                <label className="text-muted block mb-1">Merchant</label>
                <input
                  required
                  value={manualMerchant}
                  onChange={(e) => setManualMerchant(e.target.value)}
                  placeholder="e.g., Local Farmers Market"
                  className="input-theme w-full rounded-lg px-3 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Amount ($)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={manualAmount}
                    onChange={(e) => setManualAmount(e.target.value)}
                    placeholder="45.00"
                    className="input-theme w-full rounded-lg px-3 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-muted block mb-1">Date</label>
                  <input
                    required
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="input-theme w-full rounded-lg px-2.5 py-1.5"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Type</label>
                  <select
                    value={manualType}
                    onChange={(e) => setManualType(e.target.value as TxType)}
                    className="input-theme w-full rounded-lg px-2.5 py-1.5"
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </div>
                <div>
                  <label className="text-muted block mb-1">Category</label>
                  <CategorySelect
                    ariaLabel="Manual transaction category"
                    value={manualCat}
                    categories={categories}
                    groupedCategories={groupedCategories}
                    canEdit={canEdit}
                    onOpenCategories={onOpenCategories}
                    onChange={(slug) => setManualCat(slug)}
                    className="input-theme w-full rounded-lg px-2.5 py-1.5 cursor-pointer"
                  />
                </div>
              </div>
              <div>
                <label className="text-muted block mb-1">Account</label>
                <select
                  required
                  value={manualAccountId}
                  onChange={(e) => setManualAccountId(e.target.value)}
                  className="input-theme w-full rounded-lg px-2.5 py-1.5"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-muted block mb-1">Notes (optional)</label>
                <input
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="Optional details"
                  className="input-theme w-full rounded-lg px-3 py-1.5"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-theme cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
                >
                  Save Transaction
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showCsvModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowCsvModal(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-base">Import Bank CSV</h3>
                <p className="text-xs text-muted">
                  Auto-detects Date, Description/Merchant, and Amount columns with duplicate protection
                </p>
              </div>
              <button
                onClick={() => setShowCsvModal(false)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="text-muted block mb-1">Target Account</label>
                <select
                  value={csvAccountId}
                  onChange={(e) => setCsvAccountId(e.target.value)}
                  className="input-theme w-full rounded-lg px-2.5 py-1.5"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-muted block mb-1">Upload .csv file or paste below</label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => setCsvText(String(reader.result || ''));
                    reader.readAsText(file);
                  }}
                  className="block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-[var(--primary)] file:text-[var(--primary-fg)] cursor-pointer"
                />
              </div>
              <textarea
                rows={5}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'Date,Description,Amount\n2026-12-19,WHOLE FOODS MARKET,-94.50\n2026-12-18,ACME PAYROLL,4650.00'}
                className="input-theme w-full rounded-lg p-2.5 font-mono text-xs"
              />
              <div className="text-muted">
                Detected <strong className="text-fg">{csvPreviewRows.length}</strong> valid
                transaction{csvPreviewRows.length === 1 ? '' : 's'}
              </div>
            </div>
            <div className="p-4 border-t border-theme flex justify-end gap-2">
              <button
                onClick={() => setShowCsvModal(false)}
                className="px-3 py-1.5 rounded-lg text-xs border border-theme cursor-pointer"
              >
                Cancel
              </button>
              <button
                disabled={csvBusy || csvPreviewRows.length === 0 || !csvAccountId}
                onClick={async () => {
                  setCsvBusy(true);
                  try {
                    await onImportCsv(csvAccountId, csvPreviewRows);
                    setCsvText('');
                    setShowCsvModal(false);
                  } finally {
                    setCsvBusy(false);
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] disabled:opacity-40 cursor-pointer"
              >
                {csvBusy ? 'Importing...' : `Import ${csvPreviewRows.length} Rows`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
