import React, { useMemo, useState } from 'react';
import {
  Check,
  Filter,
  Plus,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  findTransferPairCandidates,
  formatCents,
  formatSignedCents,
  parseBankCsv,
  type ParsedCsvRow,
} from '../data/defaults';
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
  onChangeQuickFilter: (f: QuickFilter) => void;
  onChangeCategoryFilter: (cat: string) => void;
  onUpdateTxType: (tx: Transaction, type: TxType) => void;
  onUpdateTxCategory: (tx: Transaction, categoryId: string) => void;
  onUpdateTxMeta: (tx: Transaction, patch: { merchant?: string; notes?: string }) => void;
  onMarkReviewed: (tx: Transaction) => void;
  onDeleteTx: (txId: string) => void;
  onBulkUpdate: (ids: string[], patch: { type?: TxType; categoryId?: string; reviewed?: boolean }) => void;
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
  onDeleteRule: (ruleId: string) => void;
  onCleanupOrphans: () => Promise<void>;
  onOpenCategories?: (mode?: 'list' | 'create') => void;
}

export const TransactionsView: React.FC<TransactionsViewProps> = ({
  accounts,
  transactions,
  categories,
  rules,
  quickFilter,
  categoryFilter,
  onChangeQuickFilter,
  onChangeCategoryFilter,
  onUpdateTxType,
  onUpdateTxCategory,
  onUpdateTxMeta,
  onMarkReviewed,
  onDeleteTx,
  onBulkUpdate,
  onSplitTx,
  onAddManualTx,
  onImportCsv,
  onDeleteRule,
  onCleanupOrphans,
  onOpenCategories,
}) => {
  const [search, setSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState('all');
  const [showMobileFilters, setShowMobileFilters] = useState(false);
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

  const [showRulesModal, setShowRulesModal] = useState(false);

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

  const transferCandidates = useMemo(
    () => findTransferPairCandidates(transactions),
    [transactions]
  );

  const reviewCount = useMemo(
    () => transactions.filter((t) => !t.reviewed).length,
    [transactions]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...transactions]
      .filter((t) => {
        if (quickFilter === 'needs_review' && t.reviewed) return false;
        if (['expense', 'income', 'transfer'].includes(quickFilter) && t.type !== quickFilter) {
          return false;
        }
        if (categoryFilter !== 'all' && t.categoryId !== categoryFilter) return false;
        if (accountFilter !== 'all' && t.accountId !== accountFilter) return false;
        if (q) {
          const catName = categoryMap.get(t.categoryId)?.name || '';
          const hay = `${t.merchant} ${t.rawName} ${t.notes} ${catName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [transactions, quickFilter, categoryFilter, accountFilter, search, categoryMap]);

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

  function toggleRow(id: string, checked: boolean) {
    const next = new Set(selectedIds);
    if (checked) next.add(id);
    else next.delete(id);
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
              onClick={() => onOpenCategories('list')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] cursor-pointer transition"
            >
              <Tag className="w-3.5 h-3.5 text-[var(--primary)]" />
              Categories
            </button>
          )}
          <button
            onClick={() => setShowRulesModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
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

      {/* Filter Bar */}
      <div className="surface-card border rounded-2xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search merchant, bank memo, category, or notes..."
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
            <select
              value={categoryFilter}
              onChange={(e) => onChangeCategoryFilter(e.target.value)}
              className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <option value="all">All Categories</option>
              {groupedCategories.map(([grp, cats]) => (
                <optgroup key={grp} label={grp}>
                  {cats.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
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
                { id: 'transfer', label: 'Transfers' },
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
          </div>

          <div className="text-xs text-muted tabular-nums">
            Showing {filtered.length} · In{' '}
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
            <select
              value={bulkCat}
              onChange={(e) => setBulkCat(e.target.value)}
              className="input-theme rounded-lg px-2 py-1 text-xs"
            >
              <option value="">Set Category...</option>
              {groupedCategories.map(([grp, cats]) => (
                <optgroup key={grp} label={grp}>
                  {cats.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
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
          <table className="w-full text-left border-collapse min-w-[760px]">
            <thead>
              <tr className="border-b border-theme surface-bg text-xs text-muted">
                <th className="py-2.5 pl-4 pr-2 w-8">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={(e) => toggleAllVisible(e.target.checked)}
                    className="cursor-pointer accent-[var(--primary)]"
                  />
                </th>
                <th className="py-2.5 px-2 font-medium">Date</th>
                <th className="py-2.5 px-2 font-medium">Merchant</th>
                <th className="py-2.5 px-2 font-medium">Account</th>
                <th className="py-2.5 px-2 font-medium">Type</th>
                <th className="py-2.5 px-2 font-medium">Category</th>
                <th className="py-2.5 px-2 font-medium text-right">Amount</th>
                <th className="py-2.5 pl-2 pr-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-xs text-muted">
                    No transactions match your current filters.
                  </td>
                </tr>
              ) : (
                filtered.map((tx) => {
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
                  const maybeTransfer = transferCandidates.has(tx.id);

                  return (
                    <tr
                      key={tx.id}
                      className="hover:bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] transition"
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(tx.id)}
                          onChange={(e) => toggleRow(tx.id, e.target.checked)}
                          className="cursor-pointer accent-[var(--primary)]"
                        />
                      </td>
                      <td className="py-2.5 px-2 text-xs text-muted tabular-nums whitespace-nowrap">
                        {tx.date.slice(5)}
                      </td>
                      <td className="py-2.5 px-2 max-w-[240px]">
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
                            title="Double-click to edit merchant & notes"
                            className="cursor-text"
                          >
                            <div className="flex items-center gap-1.5">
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
                              {maybeTransfer && (
                                <button
                                  onClick={() => onUpdateTxType(tx, 'transfer')}
                                  title="Matching opposite amount detected in another account. Click to mark as Transfer."
                                  className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded soft-warning shrink-0 cursor-pointer"
                                >
                                  <Sparkles className="w-3 h-3" />
                                  Transfer?
                                </button>
                              )}
                            </div>
                            <div className="text-xs text-muted truncate">
                              {tx.notes || tx.rawName}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-xs text-muted whitespace-nowrap">
                        {acc?.name || '—'}
                      </td>
                      <td className="py-2.5 px-2">
                        <select
                          aria-label={`Type for ${tx.merchant}`}
                          value={tx.type}
                          onChange={(e) => onUpdateTxType(tx, e.target.value as TxType)}
                          className={`rounded-full px-2.5 py-1 text-xs font-medium border-0 cursor-pointer ${typeBadge}`}
                        >
                          <option value="expense">Expense</option>
                          <option value="income">Income</option>
                          <option value="transfer">Transfer</option>
                        </select>
                      </td>
                      <td className="py-2.5 px-2">
                        <select
                          aria-label={`Category for ${tx.merchant}`}
                          value={tx.categoryId}
                          onChange={(e) => onUpdateTxCategory(tx, e.target.value)}
                          className={`input-theme rounded-lg px-2 py-1 text-xs cursor-pointer ${
                            tx.categoryId === 'uncategorized' ? 'border-[var(--warning)]' : ''
                          }`}
                        >
                          {groupedCategories.map(([grp, cats]) => (
                            <optgroup key={grp} label={grp}>
                              {cats.map((c) => (
                                <option key={c.slug} value={c.slug}>
                                  {c.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-semibold tabular-nums whitespace-nowrap ${amtColor}`}
                      >
                        {tx.type === 'income'
                          ? formatSignedCents(Math.abs(tx.amountCents))
                          : formatCents(tx.amountCents)}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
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
                  <select
                    value={splitPart1Cat}
                    onChange={(e) => setSplitPart1Cat(e.target.value)}
                    className="input-theme flex-1 rounded-lg px-2.5 py-1.5"
                  >
                    {groupedCategories.map(([grp, cats]) => (
                      <optgroup key={grp} label={grp}>
                        {cats.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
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
                  <select
                    value={splitPart2Cat}
                    onChange={(e) => setSplitPart2Cat(e.target.value)}
                    className="input-theme flex-1 rounded-lg px-2.5 py-1.5"
                  >
                    {groupedCategories.map(([grp, cats]) => (
                      <optgroup key={grp} label={grp}>
                        {cats.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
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
                  <select
                    value={manualCat}
                    onChange={(e) => setManualCat(e.target.value)}
                    className="input-theme w-full rounded-lg px-2.5 py-1.5"
                  >
                    {groupedCategories.map(([grp, cats]) => (
                      <optgroup key={grp} label={grp}>
                        {cats.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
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

      {/* Rules Modal */}
      {showRulesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowRulesModal(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-base">Auto-Categorization Rules</h3>
                <p className="text-xs text-muted">
                  Applied automatically on new bank syncs and CSV imports
                </p>
              </div>
              <button
                onClick={() => setShowRulesModal(false)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2 overflow-y-auto text-xs">
              {rules.length === 0 ? (
                <div className="py-8 text-center text-muted">
                  No rules yet. Change any transaction's category and click{' '}
                  <strong>"Always apply"</strong> in the confirmation banner to create one.
                </div>
              ) : (
                rules.map((r) => (
                  <div
                    key={r.id}
                    className="p-3 rounded-xl surface-bg border border-theme flex items-center justify-between gap-2"
                  >
                    <div>
                      <div>
                        If merchant contains{' '}
                        <code className="px-1.5 py-0.5 rounded surface-card border border-theme">
                          {r.pattern}
                        </code>
                      </div>
                      <div className="text-muted mt-1">
                        → Set{' '}
                        <strong className="text-fg">
                          {categoryMap.get(r.setCategoryId)?.name || r.setCategoryId}
                        </strong>{' '}
                        ({r.setType}) · Matched {r.appliedCount}x
                      </div>
                    </div>
                    <button
                      onClick={() => onDeleteRule(r.id)}
                      className="text-[var(--error)] hover:underline cursor-pointer shrink-0"
                    >
                      Delete
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
