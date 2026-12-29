import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Filter,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { formatCents } from '../data/defaults';
import {
  formatRuleMatchTypeLabel,
  matchesRule,
  resolveRuleMatchType,
  ruleSpecificityScore,
  type RuleInput,
} from '../data/ruleMatcher';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { CategorySelect, type OpenCategoriesOptions } from './CategorySelect';
import type {
  Account,
  CategorizationRule,
  Category,
  RuleAmountDirection,
  RuleMatchType,
  Transaction,
  TxType,
} from '../types';

export interface RuleDraft {
  pattern: string;
  matchType?: RuleMatchType;
  accountId?: string;
  direction?: RuleAmountDirection;
  minAmountCents?: number;
  maxAmountCents?: number;
  setCategoryId: string;
  setType: TxType;
}

interface RulesModalProps {
  open: boolean;
  initialDraft?: RuleDraft | null;
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  rules: CategorizationRule[];
  canEdit: boolean;
  onClose: () => void;
  onSaveRule: (
    input: RuleInput,
    options: { editRuleId?: string; applyToExisting: boolean }
  ) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void> | void;
  onOpenCategories?: (options: OpenCategoriesOptions) => void;
}

export const RulesModal: React.FC<RulesModalProps> = ({
  open,
  initialDraft = null,
  accounts,
  categories,
  transactions,
  rules,
  canEdit,
  onClose,
  onSaveRule,
  onDeleteRule,
  onOpenCategories,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const patternInputRef = useRef<HTMLInputElement | null>(null);

  // Rule form fields
  const [pattern, setPattern] = useState('');
  const [matchType, setMatchType] = useState<RuleMatchType>('exact');
  const [accountId, setAccountId] = useState('');
  const [direction, setDirection] = useState<RuleAmountDirection>('any');
  const [minDollars, setMinDollars] = useState('');
  const [maxDollars, setMaxDollars] = useState('');
  const [setCategoryId, setSetCategoryId] = useState('groceries');
  const [setType, setSetType] = useState<TxType>('expense');
  const [applyToExisting, setApplyToExisting] = useState(true);

  useEscapeKey(open, onClose);

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.slug, c])), [categories]);

  const sortedRules = useMemo(
    () => [...rules].sort((a, b) => ruleSpecificityScore(b) - ruleSpecificityScore(a)),
    [rules]
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (initialDraft && canEdit) {
      setEditingRuleId(null);
      setPattern(initialDraft.pattern || '');
      setMatchType(initialDraft.matchType || 'exact');
      setAccountId(initialDraft.accountId || '');
      setDirection(initialDraft.direction || 'any');
      setMinDollars(
        typeof initialDraft.minAmountCents === 'number'
          ? (initialDraft.minAmountCents / 100).toString()
          : ''
      );
      setMaxDollars(
        typeof initialDraft.maxAmountCents === 'number'
          ? (initialDraft.maxAmountCents / 100).toString()
          : ''
      );
      setSetCategoryId(initialDraft.setCategoryId || 'uncategorized');
      setSetType(initialDraft.setType || 'expense');
      setApplyToExisting(true);
      setFormOpen(true);
    } else {
      setFormOpen(false);
      setEditingRuleId(null);
    }
  }, [open, initialDraft, canEdit]);

  function startNewRule() {
    setError(null);
    setEditingRuleId(null);
    setPattern('');
    setMatchType('exact');
    setAccountId('');
    setDirection('any');
    setMinDollars('');
    setMaxDollars('');
    setSetCategoryId(categories[0]?.slug || 'groceries');
    setSetType(categories[0]?.defaultType || 'expense');
    setApplyToExisting(true);
    setFormOpen(true);
    requestAnimationFrame(() => {
      bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      patternInputRef.current?.focus();
    });
  }

  function startEditRule(rule: CategorizationRule) {
    setError(null);
    setEditingRuleId(rule.id);
    setPattern(rule.pattern);
    setMatchType(resolveRuleMatchType(rule));
    setAccountId(rule.accountId || '');
    setDirection(rule.direction || 'any');
    setMinDollars(
      typeof rule.minAmountCents === 'number' ? (rule.minAmountCents / 100).toString() : ''
    );
    setMaxDollars(
      typeof rule.maxAmountCents === 'number' ? (rule.maxAmountCents / 100).toString() : ''
    );
    setSetCategoryId(rule.setCategoryId);
    setSetType(rule.setType);
    setApplyToExisting(true);
    setFormOpen(true);
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      patternInputRef.current?.focus();
    });
  }

  const parsedMinCents = useMemo(() => {
    const trimmed = minDollars.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
  }, [minDollars]);

  const parsedMaxCents = useMemo(() => {
    const trimmed = maxDollars.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
  }, [maxDollars]);

  const liveMatches = useMemo(() => {
    if (!formOpen || !pattern.trim()) return [];
    const criteria = {
      pattern: pattern.trim(),
      matchType,
      accountId: accountId || undefined,
      direction,
      minAmountCents: parsedMinCents,
      maxAmountCents: parsedMaxCents,
    };
    return transactions
      .filter((t) => matchesRule(criteria, t))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [
    formOpen,
    pattern,
    matchType,
    accountId,
    direction,
    parsedMinCents,
    parsedMaxCents,
    transactions,
  ]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedPattern = pattern.trim();
    if (!trimmedPattern) {
      setError('Enter merchant or description text to match.');
      return;
    }
    if (
      parsedMinCents !== undefined &&
      parsedMaxCents !== undefined &&
      parsedMinCents > parsedMaxCents
    ) {
      setError('Minimum amount cannot be greater than maximum amount.');
      return;
    }

    setError(null);
    setSaving(true);
    try {
      await onSaveRule(
        {
          pattern: trimmedPattern,
          matchType,
          accountId: accountId || undefined,
          direction,
          minAmountCents: parsedMinCents,
          maxAmountCents: parsedMaxCents,
          setCategoryId,
          setType,
        },
        {
          editRuleId: editingRuleId || undefined,
          applyToExisting,
        }
      );
      setFormOpen(false);
      setEditingRuleId(null);
      if (initialDraft) {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  }

  function formatAmountRange(minCents?: number, maxCents?: number): string | null {
    if (typeof minCents === 'number' && typeof maxCents === 'number') {
      return `${formatCents(minCents, false)}–${formatCents(maxCents, false)}`;
    }
    if (typeof minCents === 'number') return `≥ ${formatCents(minCents, false)}`;
    if (typeof maxCents === 'number') return `≤ ${formatCents(maxCents, false)}`;
    return null;
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        className="surface-card border rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-theme flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg soft-primary flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-base leading-tight">Auto-Categorization Rules</h3>
              <p className="text-xs text-muted">
                Tighter rules (Exact match, Account, Amount) automatically take priority over broad
                ones
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canEdit && (!formOpen || Boolean(editingRuleId)) && (
              <button
                type="button"
                onClick={startNewRule}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New Rule
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close rules modal"
              className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {(() => {
          const ruleFormElement = (
            <form
              ref={formRef}
              onSubmit={handleSubmit}
              className="surface-bg border-2 border-[var(--primary)] rounded-xl p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold text-sm text-fg">
                  {editingRuleId ? 'Edit Rule' : 'Create Auto-Categorization Rule'}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingRuleId(null);
                  }}
                  className="text-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              {/* Row 1: Match Type + Pattern */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Title Match Mode</label>
                  <select
                    value={matchType}
                    onChange={(e) => setMatchType(e.target.value as RuleMatchType)}
                    className="input-theme w-full rounded-lg px-2.5 py-2 cursor-pointer"
                  >
                    <option value="exact">Exact match (strict)</option>
                    <option value="starts_with">Starts with</option>
                    <option value="contains">Contains anywhere</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="text-muted block mb-1">Merchant / Description</label>
                  <input
                    ref={patternInputRef}
                    required
                    maxLength={120}
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value)}
                    placeholder="e.g., Payment, Monthly Payment, Costco"
                    className="input-theme w-full rounded-lg px-3 py-2"
                  />
                </div>
              </div>

              {/* Row 2: Account + Direction */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Account (optional)</label>
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="input-theme w-full rounded-lg px-2.5 py-2 cursor-pointer"
                  >
                    <option value="">Any Account</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.institution} — {a.name}
                        {a.mask && a.mask !== '----' ? ` (••${a.mask})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-muted block mb-1">Money Direction (optional)</label>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as RuleAmountDirection)}
                    className="input-theme w-full rounded-lg px-2.5 py-2 cursor-pointer"
                  >
                    <option value="any">Any direction (Inflow or Outflow)</option>
                    <option value="outflow">Outflow / Charge only (−)</option>
                    <option value="inflow">Inflow / Credit only (+)</option>
                  </select>
                </div>
              </div>

              {/* Row 3: Amount Range */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Min Amount $ (optional)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={minDollars}
                    onChange={(e) => setMinDollars(e.target.value)}
                    placeholder="No min"
                    className="input-theme w-full rounded-lg px-3 py-2 tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-muted block mb-1">Max Amount $ (optional)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={maxDollars}
                    onChange={(e) => setMaxDollars(e.target.value)}
                    placeholder="No max"
                    className="input-theme w-full rounded-lg px-3 py-2 tabular-nums"
                  />
                </div>
              </div>

              {/* Row 4: Action (Category + Type) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-theme">
                <div>
                  <label className="text-muted block mb-1">Then Set Category</label>
                  <CategorySelect
                    ariaLabel="Rule target category"
                    value={setCategoryId}
                    categories={categories}
                    canEdit={canEdit}
                    onOpenCategories={onOpenCategories}
                    onChange={(slug) => {
                      setSetCategoryId(slug);
                      const c = categoryMap.get(slug);
                      if (c) setSetType(c.defaultType);
                    }}
                    className="input-theme w-full rounded-lg px-2.5 py-2 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="text-muted block mb-1">And Set Type</label>
                  <select
                    value={setType}
                    onChange={(e) => setSetType(e.target.value as TxType)}
                    className="input-theme w-full rounded-lg px-2.5 py-2 cursor-pointer"
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </div>
              </div>

              {/* Live Match Preview */}
              <div className="surface-card border border-theme rounded-xl p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium text-fg">
                    <Filter className="w-3.5 h-3.5 text-[var(--primary)]" />
                    Live Preview:{' '}
                    <span className="tabular-nums">
                      {liveMatches.length} matching existing{' '}
                      {liveMatches.length === 1 ? 'transaction' : 'transactions'}
                    </span>
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyToExisting}
                      onChange={(e) => setApplyToExisting(e.target.checked)}
                      className="accent-[var(--primary)] cursor-pointer"
                    />
                    Apply to existing matches
                  </label>
                </div>
                {liveMatches.length > 0 ? (
                  <div className="divide-y divide-[var(--border)] border border-theme rounded-lg overflow-hidden surface-bg">
                    {liveMatches.slice(0, 4).map((t) => (
                      <div
                        key={t.id}
                        className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0 flex-1 truncate">
                          <span className="text-muted tabular-nums mr-2">{t.date}</span>
                          <span className="font-medium text-fg">{t.merchant}</span>
                          <span className="text-muted ml-1.5">
                            · {accountMap.get(t.accountId)?.name || 'Account'}
                          </span>
                        </div>
                        <span className="tabular-nums font-medium shrink-0">
                          {formatCents(t.amountCents)}
                        </span>
                      </div>
                    ))}
                    {liveMatches.length > 4 && (
                      <div className="px-2.5 py-1 text-[11px] text-muted text-center">
                        + {liveMatches.length - 4} more matching transactions
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[11px] text-muted">
                    {pattern.trim()
                      ? 'No existing transactions match these exact conditions — rule will still apply to future syncs.'
                      : 'Enter merchant text above to preview matching transactions.'}
                  </div>
                )}
              </div>

              {error && (
                <div role="alert" className="text-[var(--error)] font-medium">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingRuleId(null);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-theme surface-card cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !pattern.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : editingRuleId ? 'Update Rule' : 'Save Rule'}
                </button>
              </div>
            </form>
          );

          return (
            <div ref={bodyRef} className="p-4 space-y-4 overflow-y-auto text-xs">
              {/* Create New Rule Form (shown at top) */}
              {formOpen && canEdit && !editingRuleId && ruleFormElement}

              {/* Rules List */}
              {sortedRules.length === 0 ? (
                <div className="py-8 text-center text-muted">
                  No rules yet. Click <strong>New Rule</strong> above or edit any transaction&apos;s
                  category to create one.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-muted font-medium">
                    Active Rules ({sortedRules.length}) — ordered highest priority first
                  </div>
                  {sortedRules.map((r) => {
                    if (formOpen && canEdit && editingRuleId === r.id) {
                      return <React.Fragment key={r.id}>{ruleFormElement}</React.Fragment>;
                    }
                    const effMatch = resolveRuleMatchType(r);
                    const acc = r.accountId ? accountMap.get(r.accountId) : null;
                    const amtRange = formatAmountRange(r.minAmountCents, r.maxAmountCents);
                    return (
                      <div
                        key={r.id}
                        className="p-3.5 rounded-xl surface-bg border border-theme flex flex-wrap items-start justify-between gap-3"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                effMatch === 'exact'
                                  ? 'soft-success'
                                  : effMatch === 'starts_with'
                                    ? 'soft-primary'
                                    : 'soft-warning'
                              }`}
                            >
                              {formatRuleMatchTypeLabel(effMatch)}
                            </span>
                            <code className="px-1.5 py-0.5 rounded surface-card border border-theme font-mono text-fg">
                              {r.pattern}
                            </code>
                            {acc && (
                              <span className="px-2 py-0.5 rounded-full soft-primary text-[11px]">
                                Account: {acc.name}
                              </span>
                            )}
                            {r.direction && r.direction !== 'any' && (
                              <span className="px-2 py-0.5 rounded-full soft-muted text-[11px]">
                                {r.direction === 'outflow' ? 'Outflow only' : 'Inflow only'}
                              </span>
                            )}
                            {amtRange && (
                              <span className="px-2 py-0.5 rounded-full soft-muted text-[11px] tabular-nums">
                                {amtRange}
                              </span>
                            )}
                          </div>
                          <div className="text-muted">
                            → Set{' '}
                            <strong className="text-fg">
                              {categoryMap.get(r.setCategoryId)?.name || r.setCategoryId}
                            </strong>{' '}
                            ({r.setType}) · Matched {r.appliedCount}x
                          </div>
                        </div>

                        {canEdit && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditRule(r)}
                              title="Edit or tighten this rule"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-theme surface-card hover:border-[var(--primary)] text-fg cursor-pointer transition"
                            >
                              <Pencil className="w-3 h-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteRule(r.id)}
                              title="Delete rule"
                              className="p-1.5 rounded-lg text-muted hover:text-[var(--error)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};
