import React, { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  ExternalLink,
  PiggyBank,
  TrendingUp,
} from 'lucide-react';
import { formatCents } from '../data/defaults';
import type { Account, Category, Transaction } from '../types';

interface CashFlowViewProps {
  transactions: Transaction[];
  categories: Category[];
  accounts: Account[];
  monthKey: string; // e.g. '2026-12'
  onDrillDownCategory: (categorySlug: string, txType?: 'expense' | 'income') => void;
}

type PeriodMode = 'month' | 'year' | 'last12' | 'all';

interface SankeyItem {
  id: string;
  label: string;
  valueCents: number;
  txCount: number;
  color: string;
  categorySlug?: string;
  txType?: 'expense' | 'income';
}

interface SankeyGroup extends SankeyItem {
  children: SankeyItem[];
}

interface LayoutNode extends SankeyItem {
  x: number;
  y: number;
  h: number;
  parentId?: string;
}

interface SankeyLink {
  id: string;
  matchIds: string[];
  path: string;
  color: string;
  title: string;
  valueCents: number;
  txCount: number;
  categorySlug?: string;
  txType?: 'expense' | 'income';
}

const GROUP_FALLBACK_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  '#38bdf8',
  '#fb923c',
];

function ribbonPath(
  x0: number,
  y0Top: number,
  y0Bot: number,
  x1: number,
  y1Top: number,
  y1Bot: number
): string {
  const mx = (x0 + x1) / 2;
  return `M ${x0} ${y0Top} C ${mx} ${y0Top}, ${mx} ${y1Top}, ${x1} ${y1Top} L ${x1} ${y1Bot} C ${mx} ${y1Bot}, ${mx} ${y0Bot}, ${x0} ${y0Bot} Z`;
}

function formatMonthShort(mk: string): string {
  const [y, m] = mk.split('-').map(Number);
  if (!y || !m) return mk;
  const d = new Date(Date.UTC(y, m - 1, 15));
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function getLast12MonthsStart(anchorMonthKey: string): string {
  const [y, m] = anchorMonthKey.split('-').map(Number);
  if (!y || !m) return '2025-01';
  const d = new Date(Date.UTC(y, m - 12, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const CashFlowView: React.FC<CashFlowViewProps> = ({
  transactions,
  categories,
  accounts,
  monthKey,
  onDrillDownCategory,
}) => {
  const [periodMode, setPeriodMode] = useState<PeriodMode>('year');
  const [selectedMonth, setSelectedMonth] = useState<string>(monthKey);
  const [selectedYear, setSelectedYear] = useState<string>(monthKey.slice(0, 4));
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [hovered, setHovered] = useState<{
    id: string;
    title: string;
    valueCents: number;
    txCount: number;
  } | null>(null);

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.slug, c])), [categories]);

  const availableYears = useMemo(() => {
    const yrs = new Set<string>([monthKey.slice(0, 4)]);
    for (const t of transactions) {
      if (t.monthKey?.length >= 4) yrs.add(t.monthKey.slice(0, 4));
    }
    return Array.from(yrs).sort((a, b) => b.localeCompare(a));
  }, [transactions, monthKey]);

  const availableMonths = useMemo(() => {
    const months = new Set<string>([monthKey]);
    for (const t of transactions) {
      if (t.monthKey) months.add(t.monthKey);
    }
    return Array.from(months).sort((a, b) => b.localeCompare(a));
  }, [transactions, monthKey]);

  const effectivePeriodLabel = useMemo(() => {
    if (periodMode === 'month') return formatMonthShort(selectedMonth);
    if (periodMode === 'year') return `${selectedYear} Full Year`;
    if (periodMode === 'last12') return 'Last 12 Months';
    return 'All History';
  }, [periodMode, selectedMonth, selectedYear]);

  // Filter non-transfer transactions for the selected period & account
  const periodTransactions = useMemo(() => {
    const last12Start = getLast12MonthsStart(monthKey);
    return transactions.filter((t) => {
      if (t.type === 'transfer') return false;
      if (accountFilter !== 'all' && t.accountId !== accountFilter) return false;
      if (periodMode === 'month') return t.monthKey === selectedMonth;
      if (periodMode === 'year') return t.monthKey.startsWith(`${selectedYear}-`);
      if (periodMode === 'last12') return t.monthKey >= last12Start && t.monthKey <= monthKey;
      return true;
    });
  }, [transactions, accountFilter, periodMode, selectedMonth, selectedYear, monthKey]);

  // Compute Cash Flow totals + Sankey hierarchy
  const flow = useMemo(() => {
    const incomeByCat = new Map<string, { cents: number; count: number }>();
    const expenseByCat = new Map<string, { cents: number; count: number }>();
    let totalIncomeCents = 0;
    let totalExpenseCents = 0;

    for (const tx of periodTransactions) {
      const abs = Math.abs(tx.amountCents);
      if (abs === 0) continue;
      if (tx.type === 'income') {
        totalIncomeCents += abs;
        const cur = incomeByCat.get(tx.categoryId) || { cents: 0, count: 0 };
        cur.cents += abs;
        cur.count += 1;
        incomeByCat.set(tx.categoryId, cur);
      } else if (tx.type === 'expense') {
        totalExpenseCents += abs;
        const cur = expenseByCat.get(tx.categoryId) || { cents: 0, count: 0 };
        cur.cents += abs;
        cur.count += 1;
        expenseByCat.set(tx.categoryId, cur);
      }
    }

    const netSavingsCents = totalIncomeCents - totalExpenseCents;
    const savingsRate =
      totalIncomeCents > 0 ? Math.round((netSavingsCents / totalIncomeCents) * 100) : 0;
    const totalSpineCents = Math.max(totalIncomeCents, totalExpenseCents);

    // Left column: Income sources (+ Drawn from Savings if deficit)
    const rawIncomes: SankeyItem[] = Array.from(incomeByCat.entries())
      .map(([slug, v], idx) => {
        const cat = categoryMap.get(slug);
        return {
          id: `inc_${slug}`,
          label: cat?.name || slug,
          valueCents: v.cents,
          txCount: v.count,
          color: idx === 0 ? 'var(--success)' : cat?.color || 'var(--primary)',
          categorySlug: slug,
          txType: 'income' as const,
        };
      })
      .sort((a, b) => b.valueCents - a.valueCents);

    // Collapse tail income sources beyond top 5 into "Other Income"
    let incomes: SankeyItem[] = rawIncomes;
    if (rawIncomes.length > 5) {
      const top = rawIncomes.slice(0, 4);
      const rest = rawIncomes.slice(4);
      incomes = [
        ...top,
        {
          id: 'inc__other',
          label: 'Other Income',
          valueCents: rest.reduce((s, r) => s + r.valueCents, 0),
          txCount: rest.reduce((s, r) => s + r.txCount, 0),
          color: 'var(--chart-1)',
          txType: 'income',
        },
      ];
    }

    if (netSavingsCents < 0) {
      incomes.push({
        id: 'inc__deficit',
        label: 'Drawn from Savings',
        valueCents: Math.abs(netSavingsCents),
        txCount: 0,
        color: 'var(--warning)',
      });
    }

    // Group expenses by category.group
    const groupBuckets = new Map<string, SankeyItem[]>();
    for (const [slug, v] of expenseByCat.entries()) {
      const cat = categoryMap.get(slug);
      const grpName = cat?.group || 'Other';
      const list = groupBuckets.get(grpName) || [];
      list.push({
        id: `cat_${slug}`,
        label: cat?.name || slug,
        valueCents: v.cents,
        txCount: v.count,
        color: cat?.color || 'var(--chart-2)',
        categorySlug: slug,
        txType: 'expense',
      });
      groupBuckets.set(grpName, list);
    }

    const expenseGroups: SankeyGroup[] = Array.from(groupBuckets.entries())
      .map(([grpName, children], idx) => {
        const sortedKids = [...children].sort((a, b) => b.valueCents - a.valueCents);
        const sumCents = sortedKids.reduce((s, c) => s + c.valueCents, 0);
        const sumCount = sortedKids.reduce((s, c) => s + c.txCount, 0);
        // Keep top 4 categories per group; fold tiny tail into "Other <Group>"
        let compactKids = sortedKids;
        if (sortedKids.length > 4) {
          const head = sortedKids.slice(0, 3);
          const tail = sortedKids.slice(3);
          compactKids = [
            ...head,
            {
              id: `cat_${grpName}_other`,
              label: `Other ${grpName}`,
              valueCents: tail.reduce((s, c) => s + c.valueCents, 0),
              txCount: tail.reduce((s, c) => s + c.txCount, 0),
              color: GROUP_FALLBACK_COLORS[idx % GROUP_FALLBACK_COLORS.length],
            },
          ];
        }
        return {
          id: `grp_${grpName}`,
          label: grpName,
          valueCents: sumCents,
          txCount: sumCount,
          color: sortedKids[0]?.color || GROUP_FALLBACK_COLORS[idx % GROUP_FALLBACK_COLORS.length],
          children: compactKids,
        };
      })
      .sort((a, b) => b.valueCents - a.valueCents);

    // Keep top 6 groups max so chart stays crisp
    let groups: SankeyGroup[] = expenseGroups;
    if (expenseGroups.length > 6) {
      const top = expenseGroups.slice(0, 5);
      const rest = expenseGroups.slice(5);
      const restVal = rest.reduce((s, g) => s + g.valueCents, 0);
      const restCount = rest.reduce((s, g) => s + g.txCount, 0);
      groups = [
        ...top,
        {
          id: 'grp__other',
          label: 'Other Spending',
          valueCents: restVal,
          txCount: restCount,
          color: 'var(--chart-5)',
          children: [
            {
              id: 'cat__other_misc',
              label: 'Misc & Other',
              valueCents: restVal,
              txCount: restCount,
              color: 'var(--chart-5)',
            },
          ],
        },
      ];
    }

    // Prepend Net Savings group at the top when positive
    if (netSavingsCents > 0) {
      groups = [
        {
          id: 'grp__savings',
          label: 'Net Savings',
          valueCents: netSavingsCents,
          txCount: 0,
          color: 'var(--success)',
          children: [
            {
              id: 'cat__surplus',
              label: 'Saved / Surplus',
              valueCents: netSavingsCents,
              txCount: 0,
              color: 'var(--success)',
            },
          ],
        },
        ...groups,
      ];
    }

    // Top flat categories for breakdown table
    const topCategories = Array.from(expenseByCat.entries())
      .map(([slug, v]) => {
        const cat = categoryMap.get(slug);
        return {
          slug,
          name: cat?.name || slug,
          group: cat?.group || 'Other',
          color: cat?.color || 'var(--chart-2)',
          cents: v.cents,
          count: v.count,
        };
      })
      .sort((a, b) => b.cents - a.cents);

    return {
      totalIncomeCents,
      totalExpenseCents,
      netSavingsCents,
      savingsRate,
      totalSpineCents,
      incomes,
      groups,
      topCategories,
    };
  }, [periodTransactions, categoryMap]);

  // Monthly cashflow bar trend (respecting accountFilter & selectedYear or last 12 months)
  const monthlyTrend = useMemo(() => {
    const byMonth = new Map<string, { income: number; expense: number }>();
    for (const t of transactions) {
      if (t.type === 'transfer') continue;
      if (accountFilter !== 'all' && t.accountId !== accountFilter) continue;
      if (periodMode === 'year' && !t.monthKey.startsWith(`${selectedYear}-`)) continue;
      const cur = byMonth.get(t.monthKey) || { income: 0, expense: 0 };
      if (t.type === 'income') cur.income += Math.abs(t.amountCents);
      else if (t.type === 'expense') cur.expense += Math.abs(t.amountCents);
      byMonth.set(t.monthKey, cur);
    }
    const sortedKeys = Array.from(byMonth.keys()).sort();
    const trimmedKeys = sortedKeys.slice(-12);
    const maxVal = trimmedKeys.reduce((mx, k) => {
      const m = byMonth.get(k)!;
      return Math.max(mx, m.income, m.expense);
    }, 1);
    return {
      months: trimmedKeys.map((k) => ({
        monthKey: k,
        label: formatMonthShort(k).split(' ')[0],
        ...byMonth.get(k)!,
      })),
      maxVal,
    };
  }, [transactions, accountFilter, periodMode, selectedYear]);

  // Compute SVG Sankey geometry
  const sankeyGeometry = useMemo(() => {
    if (flow.totalSpineCents <= 0 || flow.incomes.length === 0 || flow.groups.length === 0) {
      return null;
    }

    const allCats: Array<SankeyItem & { parentId: string }> = flow.groups.flatMap((g) =>
      g.children.map((c) => ({ ...c, parentId: g.id }))
    );

    const viewW = 920;
    const minNeededH = Math.max(320, allCats.length * 36 + 56);
    const viewH = Math.min(620, minNeededH);
    const topPad = 30;
    const usableH = viewH - topPad - 18;
    const nodeW = 14;
    const xCol1 = 165;
    const xCol2 = 380;
    const xCol3 = 585;
    const xCol4 = 735;

    function layoutColumn<T extends SankeyItem>(
      items: T[],
      x: number,
      gap: number,
      minH: number
    ): Array<T & { x: number; y: number; h: number }> {
      const avail = Math.max(60, usableH - gap * Math.max(0, items.length - 1));
      const sumVal = items.reduce((s, it) => s + it.valueCents, 0) || 1;
      const raw = items.map((it) => Math.max(minH, (it.valueCents / sumVal) * avail));
      const rawSum = raw.reduce((s, h) => s + h, 0) || 1;
      const factor = rawSum > avail ? avail / rawSum : 1;
      let cy = topPad;
      return items.map((it, i) => {
        const h = Math.max(8, raw[i] * factor);
        const out = { ...it, x, y: cy, h };
        cy += h + gap;
        return out;
      });
    }

    const incNodes = layoutColumn(flow.incomes, xCol1, 12, 30);
    const totalNode: LayoutNode = {
      id: 'spine_total',
      label: flow.netSavingsCents < 0 ? 'Total Cash Out' : 'Total Income',
      valueCents: flow.totalSpineCents,
      txCount: periodTransactions.length,
      color: 'var(--primary)',
      x: xCol2,
      y: topPad,
      h: usableH,
    };
    const grpNodes = layoutColumn(flow.groups, xCol3, 10, 30);
    const catNodes = layoutColumn(allCats, xCol4, 7, 26);

    const links: SankeyLink[] = [];
    const totalInVal = flow.incomes.reduce((s, i) => s + i.valueCents, 0) || 1;
    let totalInCursor = totalNode.y;
    for (const inc of incNodes) {
      const targetH = (inc.valueCents / totalInVal) * totalNode.h;
      links.push({
        id: `l_${inc.id}_total`,
        matchIds: [inc.id, totalNode.id],
        path: ribbonPath(
          inc.x + nodeW,
          inc.y,
          inc.y + inc.h,
          totalNode.x,
          totalInCursor,
          totalInCursor + targetH
        ),
        color: inc.color,
        title: `${inc.label} → ${totalNode.label}`,
        valueCents: inc.valueCents,
        txCount: inc.txCount,
        categorySlug: inc.categorySlug,
        txType: inc.txType,
      });
      totalInCursor += targetH;
    }

    const totalOutVal = flow.groups.reduce((s, g) => s + g.valueCents, 0) || 1;
    let totalOutCursor = totalNode.y;
    for (const g of grpNodes) {
      const srcH = (g.valueCents / totalOutVal) * totalNode.h;
      links.push({
        id: `l_total_${g.id}`,
        matchIds: [totalNode.id, g.id],
        path: ribbonPath(
          totalNode.x + nodeW,
          totalOutCursor,
          totalOutCursor + srcH,
          g.x,
          g.y,
          g.y + g.h
        ),
        color: g.color,
        title: `${totalNode.label} → ${g.label}`,
        valueCents: g.valueCents,
        txCount: g.txCount,
      });
      totalOutCursor += srcH;

      let grpOutCursor = g.y;
      const kids = catNodes.filter((c) => c.parentId === g.id);
      const grpSum = kids.reduce((s, k) => s + k.valueCents, 0) || 1;
      for (const c of kids) {
        const chH = (c.valueCents / grpSum) * g.h;
        links.push({
          id: `l_${g.id}_${c.id}`,
          matchIds: [g.id, c.id],
          path: ribbonPath(
            g.x + nodeW,
            grpOutCursor,
            grpOutCursor + chH,
            c.x,
            c.y,
            c.y + c.h
          ),
          color: c.color,
          title: `${g.label} → ${c.label}`,
          valueCents: c.valueCents,
          txCount: c.txCount,
          categorySlug: c.categorySlug,
          txType: c.txType,
        });
        grpOutCursor += chH;
      }
    }

    return { viewW, viewH, nodeW, incNodes, totalNode, grpNodes, catNodes, links };
  }, [flow, periodTransactions.length]);

  const txAccounts = useMemo(
    () => accounts.filter((a) => a.group !== 'Manual Assets'),
    [accounts]
  );

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Cash Flow</h1>
          <p className="text-xs text-muted">
            Interactive Sankey breakdown of where every dollar comes from and goes · Transfers
            excluded automatically
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl border border-theme surface-card p-1 text-xs">
            {(
              [
                { id: 'month', label: 'Month' },
                { id: 'year', label: 'Year' },
                { id: 'last12', label: '12M' },
                { id: 'all', label: 'All' },
              ] as { id: PeriodMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriodMode(opt.id)}
                className={`px-2.5 py-1 rounded-lg font-medium cursor-pointer transition ${
                  periodMode === opt.id
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'text-muted hover:text-fg'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {periodMode === 'month' && (
            <select
              aria-label="Select cash flow month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              {availableMonths.map((mk) => (
                <option key={mk} value={mk}>
                  {formatMonthShort(mk)}
                </option>
              ))}
            </select>
          )}

          {periodMode === 'year' && (
            <select
              aria-label="Select cash flow year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          )}

          <select
            aria-label="Filter cash flow by account"
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer max-w-[170px]"
          >
            <option value="all">All Accounts</option>
            {txAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-card border rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Income ({effectivePeriodLabel})</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-[var(--success)]" />
          </div>
          <div className="text-xl font-bold tabular-nums text-[var(--success)] mt-1">
            {formatCents(flow.totalIncomeCents, false)}
          </div>
        </div>
        <div className="surface-card border rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Total Spending</span>
            <ArrowDownRight className="w-3.5 h-3.5 text-[var(--error)]" />
          </div>
          <div className="text-xl font-bold tabular-nums text-fg mt-1">
            {formatCents(flow.totalExpenseCents, false)}
          </div>
        </div>
        <div className="surface-card border rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>{flow.netSavingsCents >= 0 ? 'Net Savings' : 'Net Deficit'}</span>
            <PiggyBank
              className={`w-3.5 h-3.5 ${
                flow.netSavingsCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
              }`}
            />
          </div>
          <div
            className={`text-xl font-bold tabular-nums mt-1 ${
              flow.netSavingsCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
            }`}
          >
            {flow.netSavingsCents >= 0 ? '+' : '−'}
            {formatCents(Math.abs(flow.netSavingsCents), false)}
          </div>
        </div>
        <div className="surface-card border rounded-2xl p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Savings Rate</span>
            <TrendingUp className="w-3.5 h-3.5 text-[var(--primary)]" />
          </div>
          <div className="text-xl font-bold tabular-nums text-fg mt-1">
            {flow.totalIncomeCents > 0 ? `${flow.savingsRate}%` : '—'}
          </div>
        </div>
      </div>

      {/* Sankey Diagram Card */}
      <div className="surface-card border rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-sm">
              Income → Spending &amp; Savings Flow ({effectivePeriodLabel})
            </h2>
            <p className="text-xs text-muted">
              Hover any ribbon or bar to inspect · Click any category to filter Transactions
            </p>
          </div>
          {flow.netSavingsCents > 0 && flow.totalIncomeCents > 0 && (
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold soft-success tabular-nums">
              {flow.savingsRate}% saved ({formatCents(flow.netSavingsCents, false)})
            </span>
          )}
          {flow.netSavingsCents < 0 && (
            <span className="px-2.5 py-1 rounded-full text-xs font-semibold soft-warning tabular-nums">
              Deficit of {formatCents(Math.abs(flow.netSavingsCents), false)} drawn from savings
            </span>
          )}
        </div>

        {!sankeyGeometry ? (
          <div className="py-12 text-center text-xs text-muted">
            No income or expense transactions found for <strong>{effectivePeriodLabel}</strong>. Try
            switching to <strong>Year</strong> or <strong>All</strong> above.
          </div>
        ) : (
          <>
            <div className="w-full overflow-x-auto">
              <svg
                viewBox={`0 0 ${sankeyGeometry.viewW} ${sankeyGeometry.viewH}`}
                className="w-full min-w-[680px] h-auto block select-none"
                role="img"
                aria-label={`Cash flow Sankey diagram for ${effectivePeriodLabel}`}
              >
                {/* Ribbons */}
                {sankeyGeometry.links.map((l) => {
                  const active = !hovered || hovered.id === l.id || l.matchIds.includes(hovered.id);
                  return (
                    <path
                      key={l.id}
                      d={l.path}
                      fill={l.color}
                      fillOpacity={hovered ? (active ? 0.65 : 0.1) : 0.3}
                      className="transition-opacity duration-150 cursor-pointer"
                      onMouseEnter={() =>
                        setHovered({
                          id: l.id,
                          title: l.title,
                          valueCents: l.valueCents,
                          txCount: l.txCount,
                        })
                      }
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        if (l.categorySlug) onDrillDownCategory(l.categorySlug, l.txType);
                      }}
                    />
                  );
                })}

                {/* Column 1: Income sources */}
                {sankeyGeometry.incNodes.map((n) => {
                  const midY = n.y + n.h / 2;
                  const pct = Math.round((n.valueCents / flow.totalSpineCents) * 100);
                  return (
                    <g
                      key={n.id}
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setHovered({
                          id: n.id,
                          title: n.label,
                          valueCents: n.valueCents,
                          txCount: n.txCount,
                        })
                      }
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        if (n.categorySlug) onDrillDownCategory(n.categorySlug, 'income');
                      }}
                    >
                      <rect
                        x={n.x}
                        y={n.y}
                        width={sankeyGeometry.nodeW}
                        height={n.h}
                        rx={4}
                        fill={n.color}
                      />
                      <text
                        x={n.x - 9}
                        y={midY - 2}
                        textAnchor="end"
                        fill="var(--fg)"
                        fontSize={12}
                        fontWeight={600}
                      >
                        {n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}
                      </text>
                      <text
                        x={n.x - 9}
                        y={midY + 13}
                        textAnchor="end"
                        fill="var(--muted)"
                        fontSize={11}
                      >
                        {formatCents(n.valueCents, false)} ({pct}%)
                      </text>
                    </g>
                  );
                })}

                {/* Column 2: Center Total Spine */}
                <g
                  className="cursor-pointer"
                  onMouseEnter={() =>
                    setHovered({
                      id: sankeyGeometry.totalNode.id,
                      title: sankeyGeometry.totalNode.label,
                      valueCents: sankeyGeometry.totalNode.valueCents,
                      txCount: sankeyGeometry.totalNode.txCount,
                    })
                  }
                  onMouseLeave={() => setHovered(null)}
                >
                  <rect
                    x={sankeyGeometry.totalNode.x}
                    y={sankeyGeometry.totalNode.y}
                    width={sankeyGeometry.nodeW}
                    height={sankeyGeometry.totalNode.h}
                    rx={4}
                    fill={sankeyGeometry.totalNode.color}
                  />
                  <text
                    x={sankeyGeometry.totalNode.x + sankeyGeometry.nodeW / 2}
                    y={sankeyGeometry.totalNode.y - 8}
                    textAnchor="middle"
                    fill="var(--fg)"
                    fontSize={12}
                    fontWeight={700}
                  >
                    {sankeyGeometry.totalNode.label} · {formatCents(flow.totalSpineCents, false)}
                  </text>
                </g>

                {/* Column 3: Spending Groups & Net Savings */}
                {sankeyGeometry.grpNodes.map((n) => {
                  const midY = n.y + n.h / 2;
                  const pct = Math.round((n.valueCents / flow.totalSpineCents) * 100);
                  return (
                    <g
                      key={n.id}
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setHovered({
                          id: n.id,
                          title: n.label,
                          valueCents: n.valueCents,
                          txCount: n.txCount,
                        })
                      }
                      onMouseLeave={() => setHovered(null)}
                    >
                      <rect
                        x={n.x}
                        y={n.y}
                        width={sankeyGeometry.nodeW}
                        height={n.h}
                        rx={4}
                        fill={n.color}
                      />
                      <text
                        x={n.x - 9}
                        y={midY - 1}
                        textAnchor="end"
                        fill="var(--fg)"
                        fontSize={12}
                        fontWeight={600}
                      >
                        {n.label}
                      </text>
                      <text
                        x={n.x - 9}
                        y={midY + 13}
                        textAnchor="end"
                        fill="var(--muted)"
                        fontSize={11}
                      >
                        {formatCents(n.valueCents, false)} · {pct}%
                      </text>
                    </g>
                  );
                })}

                {/* Column 4: Individual Categories */}
                {sankeyGeometry.catNodes.map((n) => {
                  const midY = n.y + n.h / 2;
                  const pct = Math.round((n.valueCents / flow.totalSpineCents) * 100);
                  return (
                    <g
                      key={n.id}
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setHovered({
                          id: n.id,
                          title: n.label,
                          valueCents: n.valueCents,
                          txCount: n.txCount,
                        })
                      }
                      onMouseLeave={() => setHovered(null)}
                      onClick={() => {
                        if (n.categorySlug) onDrillDownCategory(n.categorySlug, n.txType);
                      }}
                    >
                      <rect
                        x={n.x}
                        y={n.y}
                        width={sankeyGeometry.nodeW}
                        height={n.h}
                        rx={4}
                        fill={n.color}
                      />
                      <text
                        x={n.x + sankeyGeometry.nodeW + 9}
                        y={midY - 1}
                        textAnchor="start"
                        fill="var(--fg)"
                        fontSize={12}
                        fontWeight={600}
                      >
                        {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                      </text>
                      <text
                        x={n.x + sankeyGeometry.nodeW + 9}
                        y={midY + 13}
                        textAnchor="start"
                        fill="var(--muted)"
                        fontSize={11}
                      >
                        {formatCents(n.valueCents, false)} ({pct}%)
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Live Hover Detail Bar */}
            <div className="surface-bg border border-theme rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              {hovered ? (
                <>
                  <span className="font-semibold text-fg">{hovered.title}</span>
                  <span className="tabular-nums font-semibold text-[var(--primary)]">
                    {formatCents(hovered.valueCents)} ·{' '}
                    {((hovered.valueCents / flow.totalSpineCents) * 100).toFixed(1)}% of cash flow
                    {hovered.txCount > 0
                      ? ` · ${hovered.txCount} transaction${hovered.txCount === 1 ? '' : 's'}`
                      : ''}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-muted">
                    Hover any ribbon or node to inspect exact totals and percentage share
                  </span>
                  <span className="text-[var(--primary)] font-medium">
                    Click any category to open filtered Transactions →
                  </span>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Bottom Grid: Monthly Income vs Spend + Top Categories */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Monthly Income vs Spending Bars */}
        <div className="surface-card border rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[var(--primary)]" />
              <h3 className="font-semibold text-sm">Monthly Cash Flow</h3>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[var(--success)]" /> Income
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[var(--error)]" /> Spending
              </span>
            </div>
          </div>
          {monthlyTrend.months.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted">No monthly trend data yet.</div>
          ) : (
            <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5 items-end h-36 pt-3">
              {monthlyTrend.months.map((m) => {
                const incPct = Math.max(4, Math.round((m.income / monthlyTrend.maxVal) * 100));
                const expPct = Math.max(4, Math.round((m.expense / monthlyTrend.maxVal) * 100));
                const isSelected = periodMode === 'month' && selectedMonth === m.monthKey;
                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => {
                      setSelectedMonth(m.monthKey);
                      setPeriodMode('month');
                    }}
                    title={`${formatMonthShort(m.monthKey)} — Income ${formatCents(m.income, false)} · Spend ${formatCents(m.expense, false)} (Click to view Sankey)`}
                    className={`flex flex-col items-center gap-1 h-full justify-end p-1 rounded-lg cursor-pointer transition ${
                      isSelected
                        ? 'bg-[var(--primary)]/15 ring-1 ring-[var(--primary)]'
                        : 'hover:bg-[color-mix(in_srgb,var(--fg)_4%,transparent)]'
                    }`}
                  >
                    <div className="flex items-end gap-0.5 h-24 w-full justify-center">
                      <div
                        className="w-2 rounded-t bg-[var(--success)]/85"
                        style={{ height: `${m.income > 0 ? incPct : 0}%` }}
                      />
                      <div
                        className="w-2 rounded-t bg-[var(--error)]/85"
                        style={{ height: `${m.expense > 0 ? expPct : 0}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted">{m.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Top Spending Categories */}
        <div className="surface-card border rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-sm">Top Spending Categories</h3>
            <span className="text-xs text-muted">{effectivePeriodLabel}</span>
          </div>
          {flow.topCategories.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted">
              No spending recorded for this period.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
              {flow.topCategories.slice(0, 10).map((cat) => {
                const share =
                  flow.totalExpenseCents > 0
                    ? Math.round((cat.cents / flow.totalExpenseCents) * 100)
                    : 0;
                return (
                  <button
                    key={cat.slug}
                    type="button"
                    onClick={() => onDrillDownCategory(cat.slug, 'expense')}
                    className="w-full text-left group cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="font-medium text-fg group-hover:text-[var(--primary)] truncate transition">
                          {cat.name}
                        </span>
                        <span className="text-muted text-[11px] shrink-0">({cat.count})</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        <span className="text-muted">{share}%</span>
                        <span className="font-semibold text-fg">
                          {formatCents(cat.cents, false)}
                        </span>
                        <ExternalLink className="w-3 h-3 text-muted opacity-0 group-hover:opacity-100 transition" />
                      </div>
                    </div>
                    <div className="h-1.5 w-full rounded-full surface-bg overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(2, share)}%`,
                          backgroundColor: cat.color,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
