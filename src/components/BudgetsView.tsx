import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight, Pencil, Plus, Tag } from 'lucide-react';
import {
  computeMonthlyCashFlow,
  DEFAULT_BUDGET_TARGETS_CENTS,
  formatCents,
  formatMonthLabel,
  shiftMonthKey,
} from '../data/defaults';
import type { Category, MonthlyBudget, Transaction } from '../types';

interface BudgetsViewProps {
  monthKey: string;
  onChangeMonthKey: (mk: string) => void;
  transactions: Transaction[];
  categories: Category[];
  budget: MonthlyBudget | undefined;
  canEdit?: boolean;
  onUpdateBudgetTarget: (categorySlug: string, targetCents: number) => void;
  onOpenCategories: (mode?: 'list' | 'create', editCategory?: Category) => void;
  onInspectCategory: (categorySlug: string) => void;
}

export const BudgetsView: React.FC<BudgetsViewProps> = ({
  monthKey,
  onChangeMonthKey,
  transactions,
  categories,
  budget,
  canEdit = true,
  onUpdateBudgetTarget,
  onOpenCategories,
  onInspectCategory,
}) => {
  const cashFlow = useMemo(
    () => computeMonthlyCashFlow(transactions, monthKey),
    [transactions, monthKey]
  );

  const targets = budget?.targets || DEFAULT_BUDGET_TARGETS_CENTS;

  const expenseCategories = useMemo(
    () =>
      categories
        .filter((c) => c.defaultType === 'expense' && c.slug !== 'uncategorized')
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categories]
  );

  const groups = useMemo(() => {
    const map = new Map<string, Category[]>();
    for (const c of expenseCategories) {
      if (!map.has(c.group)) map.set(c.group, []);
      map.get(c.group)!.push(c);
    }
    return Array.from(map.entries());
  }, [expenseCategories]);

  const totalBudgeted = useMemo(
    () =>
      expenseCategories.reduce((sum, c) => sum + (targets[c.slug] ?? 0), 0),
    [expenseCategories, targets]
  );

  const totalSpentBudgeted = useMemo(
    () =>
      expenseCategories.reduce(
        (sum, c) => sum + (cashFlow.spendByCategory[c.slug] || 0),
        0
      ),
    [expenseCategories, cashFlow.spendByCategory]
  );

  const remaining = totalBudgeted - totalSpentBudgeted;
  const projectedSavings = cashFlow.incomeCents - totalBudgeted;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Monthly Budget</h1>
          <p className="text-xs text-muted">
            Edit any target inline · Click a category name to view its transactions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg surface-card border border-theme">
            <button
              onClick={() => onChangeMonthKey(shiftMonthKey(monthKey, -1))}
              className="p-1.5 hover:opacity-80 cursor-pointer"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-3 text-xs font-semibold tabular-nums">
              {formatMonthLabel(monthKey)}
            </span>
            <button
              onClick={() => onChangeMonthKey(shiftMonthKey(monthKey, 1))}
              className="p-1.5 hover:opacity-80 cursor-pointer"
              aria-label="Next month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <button
            onClick={() => onOpenCategories('list')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] cursor-pointer transition"
          >
            <Tag className="w-3.5 h-3.5 text-[var(--primary)]" />
            Manage Categories
          </button>
          {canEdit && (
            <button
              onClick={() => onOpenCategories('create')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New Category
            </button>
          )}
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Total Budgeted</div>
          <div className="text-xl font-bold tabular-nums mt-1">
            {formatCents(totalBudgeted, false)}
          </div>
        </div>
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Actual Spent</div>
          <div className="text-xl font-bold tabular-nums mt-1">
            {formatCents(totalSpentBudgeted, false)}
          </div>
        </div>
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Remaining</div>
          <div
            className={`text-xl font-bold tabular-nums mt-1 ${
              remaining >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
            }`}
          >
            {formatCents(remaining, false)}
          </div>
        </div>
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Left to Save (Income − Budget)</div>
          <div className="text-xl font-bold tabular-nums mt-1 text-[var(--primary)]">
            {formatCents(projectedSavings, false)}
          </div>
        </div>
      </div>

      {/* Category Budget Groups */}
      <div className="space-y-4">
        {groups.map(([groupName, cats]) => {
          const grpBudget = cats.reduce((s, c) => s + (targets[c.slug] ?? 0), 0);
          const grpSpent = cats.reduce(
            (s, c) => s + (cashFlow.spendByCategory[c.slug] || 0),
            0
          );
          return (
            <div key={groupName} className="surface-card border rounded-2xl overflow-hidden">
              <div className="px-4 py-3 surface-bg border-b border-theme flex items-center justify-between">
                <span className="font-semibold text-sm">{groupName}</span>
                <span className="text-xs text-muted tabular-nums">
                  Spent <strong className="text-fg">{formatCents(grpSpent, false)}</strong> of{' '}
                  {formatCents(grpBudget, false)}
                </span>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {cats.map((cat) => {
                  const targetCents = targets[cat.slug] ?? 0;
                  const spentCents = cashFlow.spendByCategory[cat.slug] || 0;
                  const remCents = targetCents - spentCents;
                  const pct =
                    targetCents > 0 ? Math.round((spentCents / targetCents) * 100) : 0;
                  const barColor =
                    pct > 100
                      ? 'var(--error)'
                      : pct >= 85
                        ? 'var(--warning)'
                        : 'var(--primary)';

                  return (
                    <div
                      key={cat.slug}
                      className="p-4 flex flex-col sm:flex-row sm:items-center gap-3"
                    >
                      <div className="sm:w-48 shrink-0">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => onInspectCategory(cat.slug)}
                            className="font-medium text-sm hover:text-[var(--primary)] hover:underline text-left cursor-pointer flex items-center gap-2 min-w-0"
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: cat.color }}
                            />
                            <span className="truncate">{cat.name}</span>
                          </button>
                          {canEdit && (
                            <button
                              onClick={() => onOpenCategories('list', cat)}
                              title={`Edit ${cat.name} category`}
                              className="p-1 rounded text-muted hover:text-fg cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <div className="text-xs text-muted tabular-nums mt-0.5">
                          {targetCents > 0 ? `${pct}% used` : 'No budget set'}
                        </div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="h-2.5 w-full rounded-full surface-bg overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.min(pct, 100)}%`,
                              backgroundColor: barColor,
                            }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-4 sm:w-72 shrink-0 text-xs tabular-nums">
                        <div className="text-right">
                          <div className="text-muted">Spent</div>
                          <div className="font-semibold text-sm">
                            {formatCents(spentCents, false)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-muted">Budget ($)</div>
                          <input
                            type="number"
                            min="0"
                            step="25"
                            disabled={!canEdit}
                            defaultValue={Math.round(targetCents / 100)}
                            key={`${monthKey}-${cat.slug}-${targetCents}`}
                            onBlur={(e) => {
                              const dollars = Math.max(0, Number(e.target.value) || 0);
                              if (Math.round(dollars * 100) !== targetCents) {
                                onUpdateBudgetTarget(cat.slug, Math.round(dollars * 100));
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            }}
                            className="input-theme w-20 rounded-md px-2 py-0.5 text-right text-sm font-semibold tabular-nums disabled:opacity-60"
                          />
                        </div>
                        <div className="text-right w-16">
                          <div className="text-muted">Left</div>
                          <div
                            className={`font-semibold text-sm ${
                              remCents < 0 ? 'text-[var(--error)]' : 'text-[var(--success)]'
                            }`}
                          >
                            {formatCents(remCents, false)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
