import React, { useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Briefcase,
  PieChart,
  RefreshCw,
  Search,
  Star,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  computeWealthSummary,
  formatCents,
  formatSignedCents,
} from '../data/defaults';
import type { Account, Holding, HoldingSource, NetWorthSnapshot, Transaction } from '../types';

interface InvestmentsViewProps {
  accounts: Account[];
  holdings: Holding[];
  snapshots: NetWorthSnapshot[];
  transactions: Transaction[];
  canEdit: boolean;
  syncing: boolean;
  onSyncAccounts?: () => Promise<void>;
  onGoToAccounts?: () => void;
  onUpdateHoldingSource?: (holding: Holding, nextSource: HoldingSource) => Promise<void>;
}

type RangeKey = '1M' | '3M' | '6M' | '1Y' | 'ALL' | `YEAR:${number}`;
type SortKey = 'value' | 'growth' | 'cost' | 'held' | 'ticker';
type SourceFilter = 'all' | 'cash' | 'rsu';

const SECURITY_TYPE_META: Record<
  Holding['securityType'],
  { label: string; shortLabel: string; color: string }
> = {
  etf: { label: 'ETFs', shortLabel: 'ETF', color: '#22d3ee' },
  mutual_fund: { label: 'Mutual Funds', shortLabel: 'Mutual Fund', color: '#38bdf8' },
  equity: { label: 'Individual Stocks', shortLabel: 'Stock', color: '#a78bfa' },
  fixed_income: { label: 'Bonds & Fixed Income', shortLabel: 'Bond', color: '#34d399' },
  cash: { label: 'Cash & Money Market', shortLabel: 'Cash', color: '#f59e0b' },
  other: { label: 'Other Securities', shortLabel: 'Other', color: '#94a3b8' },
};

const ACCOUNT_BAR_COLORS = ['#22d3ee', '#38bdf8', '#a78bfa', '#34d399', '#f59e0b', '#fb7185'];

function fmtShortMonth(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
}

function fmtShortMonthOnly(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'short' });
}

function fmtCompactK(cents: number): string {
  const absDollars = Math.abs(cents) / 100;
  const sign = cents < 0 ? '-' : '';
  if (absDollars >= 1_000_000) return `${sign}$${(absDollars / 1_000_000).toFixed(2)}M`;
  if (absDollars >= 1_000) return `${sign}$${(absDollars / 1_000).toFixed(absDollars >= 100_000 ? 0 : 1)}k`;
  return `${sign}$${Math.round(absDollars)}`;
}

function formatHoldingDuration(years?: number | null, capped?: boolean): string {
  if (years === null || years === undefined || !Number.isFinite(years)) return '—';
  if (capped && years >= 1.95) return '2+ yrs';
  if (years < 1) {
    const mos = Math.max(1, Math.round(years * 12));
    return `${mos} ${mos === 1 ? 'mo' : 'mos'}`;
  }
  const rounded = years.toFixed(1);
  return `${rounded}${capped ? '+' : ''} yrs`;
}

export const InvestmentsView: React.FC<InvestmentsViewProps> = ({
  accounts,
  holdings,
  snapshots,
  transactions,
  canEdit,
  syncing,
  onSyncAccounts,
  onGoToAccounts,
  onUpdateHoldingSource,
}) => {
  const [range, setRange] = useState<RangeKey>('1Y');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [monthlyBarsWindow, setMonthlyBarsWindow] = useState<6 | 12>(6);
  const [searchQuery, setSearchQuery] = useState('');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('value');

  const wealth = useMemo(() => computeWealthSummary(accounts), [accounts]);
  const investmentAccounts = useMemo(
    () =>
      accounts
        .filter((a) => a.group === 'Investments' && a.includeInNetWorth)
        .sort((a, b) => b.balanceCents - a.balanceCents),
    [accounts]
  );
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const totalInvestmentsCents = wealth.investmentsCents;
  const invShareOfAssets =
    wealth.assetsCents > 0 ? Math.round((totalInvestmentsCents / wealth.assetsCents) * 1000) / 10 : 0;

  // Build chronologically sorted daily/snapshot series for investmentsCents (always ending with live balance)
  const fullSeries = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const byDate = new Map<string, number>();
    for (const s of snapshots) {
      if (s.date && Number.isFinite(s.investmentsCents)) {
        byDate.set(s.date, s.investmentsCents);
      }
    }
    if (totalInvestmentsCents > 0 || byDate.size > 0) {
      byDate.set(today, totalInvestmentsCents);
    }
    return [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, cents]) => ({ date, cents }));
  }, [snapshots, totalInvestmentsCents]);

  // Available calendar years from snapshots
  const availableYears = useMemo(() => {
    const yrs = new Set<number>([new Date().getFullYear()]);
    for (const pt of fullSeries) {
      const y = Number(pt.date.slice(0, 4));
      if (y >= 2000 && y <= 2100) yrs.add(y);
    }
    return [...yrs].sort((a, b) => b - a);
  }, [fullSeries]);

  // Filter series to selected timeframe
  const visibleSeries = useMemo(() => {
    if (fullSeries.length === 0) return [];
    if (range === 'ALL') return fullSeries;
    if (range.startsWith('YEAR:')) {
      const yr = range.slice(5);
      const pts = fullSeries.filter((p) => p.date.startsWith(`${yr}-`));
      return pts.length > 0 ? pts : fullSeries;
    }
    const daysMap: Record<string, number> = {
      '1M': 31,
      '3M': 93,
      '6M': 185,
      '1Y': 366,
    };
    const cutoff = new Date(Date.now() - (daysMap[range] ?? 366) * 86400000).toISOString().slice(0, 10);
    const pts = fullSeries.filter((p) => p.date >= cutoff);
    return pts.length >= 2 ? pts : fullSeries.slice(-Math.min(fullSeries.length, 6));
  }, [fullSeries, range]);

  const periodStart = visibleSeries[0] || null;
  const periodEnd = visibleSeries[visibleSeries.length - 1] || null;
  const periodDeltaCents =
    periodStart && periodEnd ? periodEnd.cents - periodStart.cents : 0;
  const periodDeltaPct =
    periodStart && periodStart.cents > 0
      ? Math.round((periodDeltaCents / periodStart.cents) * 1000) / 10
      : null;

  // Estimate net contributions over the visible period from investment transfers (`inv_transfer`)
  // Avoid double-counting paired transfers by counting outflows (or unpaired inflows into investment accounts)
  const periodContributionsCents = useMemo(() => {
    if (!periodStart || !periodEnd) return 0;
    const invAccIds = new Set(investmentAccounts.map((a) => a.id));
    const seenPairs = new Set<string>();
    let total = 0;

    for (const tx of transactions) {
      if (tx.date < periodStart.date || tx.date > periodEnd.date) continue;
      if (tx.categoryId !== 'inv_transfer') continue;

      if (tx.transferPairId) {
        if (seenPairs.has(tx.transferPairId)) continue;
        seenPairs.add(tx.transferPairId);
        // Positive contribution if inflow leg is into an investment account or outflow leg is leaving non-investment account
        if (invAccIds.has(tx.accountId)) {
          total += tx.amountCents > 0 ? tx.amountCents : -Math.abs(tx.amountCents);
        } else {
          total += tx.amountCents < 0 ? Math.abs(tx.amountCents) : -Math.abs(tx.amountCents);
        }
      } else if (invAccIds.has(tx.accountId)) {
        total += tx.amountCents;
      } else if (tx.amountCents < 0) {
        total += Math.abs(tx.amountCents);
      }
    }
    return Math.max(0, total);
  }, [transactions, investmentAccounts, periodStart, periodEnd]);

  const estimatedMarketGainCents = periodDeltaCents - periodContributionsCents;

  // Build month-end series for Monthly Portfolio Change bar chart (requested alongside 2B!)
  const monthlyChanges = useMemo(() => {
    const byMonth = new Map<string, { date: string; cents: number }>();
    for (const pt of fullSeries) {
      const mk = pt.date.slice(0, 7);
      const prev = byMonth.get(mk);
      if (!prev || pt.date >= prev.date) {
        byMonth.set(mk, pt);
      }
    }
    const sorted = [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([monthKey, pt]) => ({ monthKey, cents: pt.cents }));

    const deltas: { monthKey: string; endingCents: number; deltaCents: number; deltaPct: number | null }[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      const deltaCents = cur.cents - prev.cents;
      const deltaPct =
        prev.cents > 0 ? Math.round((deltaCents / prev.cents) * 1000) / 10 : null;
      deltas.push({
        monthKey: cur.monthKey,
        endingCents: cur.cents,
        deltaCents,
        deltaPct,
      });
    }
    return deltas;
  }, [fullSeries]);

  const visibleMonthlyChanges = useMemo(
    () => monthlyChanges.slice(-monthlyBarsWindow),
    [monthlyChanges, monthlyBarsWindow]
  );

  const avgMonthlyChangeCents = useMemo(() => {
    if (visibleMonthlyChanges.length === 0) return 0;
    const sum = visibleMonthlyChanges.reduce((s, m) => s + m.deltaCents, 0);
    return Math.round(sum / visibleMonthlyChanges.length);
  }, [visibleMonthlyChanges]);

  const latestMom = monthlyChanges[monthlyChanges.length - 1] || null;

  // Holdings aggregates & Unrealized Gain (where costBasisCents is tracked)
  const holdingsStats = useMemo(() => {
    let totalMarketValueCents = 0;
    let trackedValueCents = 0;
    let trackedBasisCents = 0;
    let trackedCount = 0;

    for (const h of holdings) {
      totalMarketValueCents += h.marketValueCents;
      if (h.costBasisCents !== null && h.costBasisCents !== undefined && h.costBasisCents > 0) {
        trackedValueCents += h.marketValueCents;
        trackedBasisCents += h.costBasisCents;
        trackedCount++;
      }
    }

    const unrealizedGainCents =
      trackedCount > 0 ? trackedValueCents - trackedBasisCents : null;
    const unrealizedGainPct =
      unrealizedGainCents !== null && trackedBasisCents > 0
        ? Math.round((unrealizedGainCents / trackedBasisCents) * 1000) / 10
        : null;

    return {
      totalMarketValueCents,
      trackedCount,
      unrealizedGainCents,
      unrealizedGainPct,
    };
  }, [holdings]);

  // Asset Allocation slices (from synced holdings; falls back cleanly to investment account mix if 0 holdings)
  const allocationSlices = useMemo(() => {
    if (holdings.length > 0 && holdingsStats.totalMarketValueCents > 0) {
      const byType = new Map<Holding['securityType'], number>();
      for (const h of holdings) {
        byType.set(h.securityType, (byType.get(h.securityType) || 0) + Math.max(0, h.marketValueCents));
      }
      const total = [...byType.values()].reduce((s, v) => s + v, 0) || 1;
      return [...byType.entries()]
        .filter(([, cents]) => cents > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([type, cents]) => ({
          key: type,
          label: SECURITY_TYPE_META[type]?.label || 'Other',
          cents,
          pct: Math.round((cents / total) * 1000) / 10,
          color: SECURITY_TYPE_META[type]?.color || '#94a3b8',
        }));
    }

    if (investmentAccounts.length > 0 && totalInvestmentsCents > 0) {
      return investmentAccounts.slice(0, 6).map((acc, idx) => ({
        key: acc.id,
        label: acc.name,
        cents: acc.balanceCents,
        pct: Math.round((acc.balanceCents / totalInvestmentsCents) * 1000) / 10,
        color: ACCOUNT_BAR_COLORS[idx % ACCOUNT_BAR_COLORS.length],
      }));
    }
    return [];
  }, [holdings, holdingsStats.totalMarketValueCents, investmentAccounts, totalInvestmentsCents]);

  // Wealth Origin breakdown: Cash Invested vs. Equity Grants (RSU) across all synced holdings
  const wealthOrigin = useMemo(() => {
    let cashValueCents = 0;
    let cashBasisCents = 0;
    let cashTrackedValueCents = 0;
    let cashUntrackedValueCents = 0;
    let cashCount = 0;

    let rsuValueCents = 0;
    let rsuBasisCents = 0;
    let rsuTrackedValueCents = 0;
    let rsuUntrackedValueCents = 0;
    let rsuCount = 0;

    for (const h of holdings) {
      const src: HoldingSource = h.fundingSource === 'rsu' ? 'rsu' : 'cash';
      const hasBasis =
        h.costBasisCents !== null && h.costBasisCents !== undefined && h.costBasisCents > 0;
      if (src === 'rsu') {
        rsuValueCents += h.marketValueCents;
        rsuCount++;
        if (hasBasis) {
          rsuBasisCents += h.costBasisCents as number;
          rsuTrackedValueCents += h.marketValueCents;
        } else {
          rsuUntrackedValueCents += h.marketValueCents;
        }
      } else {
        cashValueCents += h.marketValueCents;
        cashCount++;
        if (hasBasis) {
          cashBasisCents += h.costBasisCents as number;
          cashTrackedValueCents += h.marketValueCents;
        } else {
          cashUntrackedValueCents += h.marketValueCents;
        }
      }
    }

    const totalValueCents = cashValueCents + rsuValueCents;
    const cashGainCents = cashBasisCents > 0 ? cashTrackedValueCents - cashBasisCents : null;
    const cashGrowthPct =
      cashGainCents !== null && cashBasisCents > 0
        ? Math.round((cashGainCents / cashBasisCents) * 1000) / 10
        : null;
    const rsuGainCents = rsuBasisCents > 0 ? rsuTrackedValueCents - rsuBasisCents : null;
    const rsuGrowthPct =
      rsuGainCents !== null && rsuBasisCents > 0
        ? Math.round((rsuGainCents / rsuBasisCents) * 1000) / 10
        : null;
    const totalTrackedGainCents = (cashGainCents || 0) + (rsuGainCents || 0);
    const totalUntrackedCents = cashUntrackedValueCents + rsuUntrackedValueCents;

    const segments = [
      {
        key: 'cash_basis',
        label: 'Cash Put In (Out-of-Pocket)',
        cents: Math.max(0, cashBasisCents),
        color: '#22d3ee',
      },
      {
        key: 'rsu_basis',
        label: 'Equity Grants (Vest Value)',
        cents: Math.max(0, rsuBasisCents),
        color: '#a78bfa',
      },
      {
        key: 'market_growth',
        label: 'Market Growth (Tracked)',
        cents: Math.max(0, totalTrackedGainCents),
        color: '#34d399',
      },
      {
        key: 'untracked',
        label: 'Untracked Basis (e.g., 401k)',
        cents: Math.max(0, totalUntrackedCents),
        color: '#38bdf8',
      },
    ].filter((s) => s.cents > 0);

    const segmentTotalCents = segments.reduce((s, x) => s + x.cents, 0) || 1;

    return {
      totalValueCents,
      cashValueCents,
      cashBasisCents,
      cashUntrackedValueCents,
      cashCount,
      cashGainCents,
      cashGrowthPct,
      cashSharePct:
        totalValueCents > 0 ? Math.round((cashValueCents / totalValueCents) * 1000) / 10 : 0,
      rsuValueCents,
      rsuBasisCents,
      rsuUntrackedValueCents,
      rsuCount,
      rsuGainCents,
      rsuGrowthPct,
      rsuSharePct:
        totalValueCents > 0 ? Math.round((rsuValueCents / totalValueCents) * 1000) / 10 : 0,
      totalUntrackedCents,
      segments,
      segmentTotalCents,
    };
  }, [holdings]);

  // Filtered & sorted holdings table rows
  const filteredHoldings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const rows = holdings.filter((h) => {
      const src: HoldingSource = h.fundingSource === 'rsu' ? 'rsu' : 'cash';
      if (sourceFilter !== 'all' && src !== sourceFilter) return false;
      if (accountFilter !== 'all' && h.accountId !== accountFilter) return false;
      if (typeFilter !== 'all' && h.securityType !== typeFilter) return false;
      if (q) {
        const acc = accountMap.get(h.accountId);
        const hay = `${h.ticker} ${h.name} ${acc?.name || ''} ${acc?.institution || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    rows.sort((a, b) => {
      if (sortKey === 'ticker') return a.ticker.localeCompare(b.ticker);
      if (sortKey === 'cost') {
        const ca = a.costBasisCents !== null && a.costBasisCents !== undefined ? a.costBasisCents : -1;
        const cb = b.costBasisCents !== null && b.costBasisCents !== undefined ? b.costBasisCents : -1;
        return cb - ca;
      }
      if (sortKey === 'growth') {
        const pa =
          a.costBasisCents && a.costBasisCents > 0
            ? (a.marketValueCents - a.costBasisCents) / a.costBasisCents
            : -Infinity;
        const pb =
          b.costBasisCents && b.costBasisCents > 0
            ? (b.marketValueCents - b.costBasisCents) / b.costBasisCents
            : -Infinity;
        return pb - pa;
      }
      if (sortKey === 'held') {
        const ha =
          a.avgHoldingYears !== null && a.avgHoldingYears !== undefined ? a.avgHoldingYears : -1;
        const hb =
          b.avgHoldingYears !== null && b.avgHoldingYears !== undefined ? b.avgHoldingYears : -1;
        return hb - ha;
      }
      return b.marketValueCents - a.marketValueCents;
    });
    return rows;
  }, [holdings, searchQuery, sourceFilter, accountFilter, typeFilter, sortKey, accountMap]);

  const filteredTotals = useMemo(() => {
    let totalValueCents = 0;
    let trackedCostCents = 0;
    let trackedValueCents = 0;
    let trackedCount = 0;
    let weightedYearsSum = 0;
    let weightedYearsDenom = 0;
    let anyCapped = false;

    for (const h of filteredHoldings) {
      totalValueCents += h.marketValueCents;
      if (h.costBasisCents !== null && h.costBasisCents !== undefined && h.costBasisCents > 0) {
        trackedCostCents += h.costBasisCents;
        trackedValueCents += h.marketValueCents;
        trackedCount++;
      }
      if (h.avgHoldingYears !== null && h.avgHoldingYears !== undefined && h.marketValueCents > 0) {
        weightedYearsSum += h.avgHoldingYears * h.marketValueCents;
        weightedYearsDenom += h.marketValueCents;
        if (h.holdingPeriodCapped) anyCapped = true;
      }
    }

    const gainCents = trackedCount > 0 ? trackedValueCents - trackedCostCents : null;
    const growthPct =
      gainCents !== null && trackedCostCents > 0
        ? Math.round((gainCents / trackedCostCents) * 1000) / 10
        : null;
    const avgHeldYears =
      weightedYearsDenom > 0 ? Math.round((weightedYearsSum / weightedYearsDenom) * 10) / 10 : null;

    return {
      totalValueCents,
      trackedCostCents: trackedCount > 0 ? trackedCostCents : null,
      trackedCount,
      gainCents,
      growthPct,
      avgHeldYears,
      anyCapped,
    };
  }, [filteredHoldings]);

  // SVG Geometry for Portfolio Value Over Time
  const chartData = useMemo(() => {
    const W = 860;
    const H = 240;
    const padL = 62;
    const padR = 20;
    const padT = 18;
    const padB = 34;

    if (visibleSeries.length === 0) return null;
    const vals = visibleSeries.map((p) => p.cents);
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const spread = Math.max(maxVal - minVal, Math.max(maxVal * 0.08, 10000));
    const yMin = Math.max(0, minVal - spread * 0.15);
    const yMax = maxVal + spread * 0.1;

    const spanX = W - padL - padR;
    const spanY = H - padT - padB;
    const xFor = (i: number) =>
      padL + (visibleSeries.length === 1 ? spanX / 2 : (i / (visibleSeries.length - 1)) * spanX);
    const yFor = (c: number) => padT + spanY - ((c - yMin) / (yMax - yMin || 1)) * spanY;

    const points = visibleSeries.map((p, i) => ({
      ...p,
      x: xFor(i),
      y: yFor(p.cents),
      deltaCents: i > 0 ? p.cents - visibleSeries[i - 1].cents : 0,
    }));

    const lineD = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const areaD =
      points.length >= 2
        ? `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${(H - padB).toFixed(1)} L ${points[0].x.toFixed(1)} ${(H - padB).toFixed(1)} Z`
        : '';

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
      const c = yMin + (yMax - yMin) * frac;
      return { y: yFor(c), label: fmtCompactK(c) };
    });

    // Pick up to 8 evenly spaced x-axis labels so they never overlap
    const maxLabels = 8;
    const labelStep = Math.max(1, Math.ceil(points.length / maxLabels));
    const xLabels = points.filter(
      (_, i) => i === 0 || i === points.length - 1 || i % labelStep === 0
    );

    return { W, H, padL, padR, padT, padB, points, lineD, areaD, gridLines, xLabels };
  }, [visibleSeries]);

  const activePoint =
    chartData && hoverIdx !== null && chartData.points[hoverIdx]
      ? chartData.points[hoverIdx]
      : chartData?.points[chartData.points.length - 1] || null;

  const rangeLabel = range.startsWith('YEAR:') ? range.slice(5) : range;

  // Contributions vs Market bar split
  const contribAbs = Math.max(0, periodContributionsCents);
  const marketAbs = Math.max(0, estimatedMarketGainCents);
  const splitDenom = contribAbs + marketAbs;
  const contribPctBar = splitDenom > 0 ? Math.round((contribAbs / splitDenom) * 100) : 0;

  // Empty state if user has no investment accounts yet
  if (investmentAccounts.length === 0 && holdings.length === 0) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="text-xl font-bold">Investments</h1>
          <p className="text-xs text-muted">
            Track portfolio growth over time, monthly gains, asset allocation, and holdings
          </p>
        </div>

        <div className="surface-card border rounded-2xl p-8 text-center space-y-4">
          <div className="w-11 h-11 rounded-2xl soft-primary flex items-center justify-center mx-auto">
            <Briefcase className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-base font-bold">No investment accounts linked yet</h2>
            <p className="text-xs text-muted leading-relaxed">
              Connect a brokerage or retirement institution (Vanguard, Schwab, Fidelity, Robinhood)
              or add a manual investment account to start tracking portfolio growth and holdings.
            </p>
          </div>
          {onGoToAccounts && (
            <button
              type="button"
              onClick={onGoToAccounts}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
            >
              Go to Accounts
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Investments</h1>
          <p className="text-xs text-muted">
            Portfolio growth over time, monthly changes, asset allocation, and synced holdings
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && onSyncAccounts && (
            <button
              type="button"
              disabled={syncing}
              onClick={() => onSyncAccounts()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] disabled:opacity-50 cursor-pointer transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[var(--primary)] ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing Holdings...' : 'Refresh Holdings'}
            </button>
          )}
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* 1. Total Investments */}
        <div className="surface-card border rounded-2xl p-4 space-y-1">
          <div className="text-xs text-muted font-medium">Total Investments</div>
          <div className="text-2xl font-bold tabular-nums">
            {formatCents(totalInvestmentsCents, false)}
          </div>
          <div className="text-xs text-muted tabular-nums">
            {invShareOfAssets}% of total assets · {investmentAccounts.length}{' '}
            {investmentAccounts.length === 1 ? 'account' : 'accounts'}
          </div>
        </div>

        {/* 2. Period Growth */}
        <div className="surface-card border rounded-2xl p-4 space-y-1">
          <div className="text-xs text-muted font-medium">Period Growth ({rangeLabel})</div>
          <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
            <span
              className={`text-2xl font-bold ${
                periodDeltaCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
              }`}
            >
              {formatSignedCents(periodDeltaCents, false)}
            </span>
            {periodDeltaPct !== null && (
              <span
                className={`inline-flex items-center gap-0.5 text-xs font-semibold px-2 py-0.5 rounded-full ${
                  periodDeltaCents >= 0 ? 'soft-success' : 'soft-error'
                }`}
              >
                {periodDeltaCents >= 0 ? (
                  <TrendingUp className="w-3 h-3" />
                ) : (
                  <TrendingDown className="w-3 h-3" />
                )}
                {periodDeltaPct >= 0 ? '+' : ''}
                {periodDeltaPct}%
              </span>
            )}
          </div>
          <div className="text-xs text-muted tabular-nums">
            {periodStart
              ? `From ${formatCents(periodStart.cents, false)} (${periodStart.date})`
              : 'Building snapshot history'}
          </div>
        </div>

        {/* 3. Contributions vs. Market Gain */}
        <div className="surface-card border rounded-2xl p-4 space-y-1.5">
          <div className="text-xs text-muted font-medium">
            Contributions vs. Market ({rangeLabel})
          </div>
          <div className="flex flex-wrap items-baseline gap-1.5 tabular-nums text-xs">
            <span className="text-base font-bold text-fg">
              {formatCents(periodContributionsCents, false)}
            </span>
            <span className="text-muted">added ·</span>
            <span
              className={`text-base font-bold ${
                estimatedMarketGainCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
              }`}
            >
              {formatSignedCents(estimatedMarketGainCents, false)}
            </span>
            <span className="text-muted">market</span>
          </div>
          <div className="w-full h-2 rounded-full surface-bg overflow-hidden flex">
            {splitDenom > 0 ? (
              <>
                <div
                  className="h-full"
                  style={{ width: `${contribPctBar}%`, backgroundColor: '#38bdf8' }}
                />
                <div
                  className="h-full"
                  style={{
                    width: `${100 - contribPctBar}%`,
                    backgroundColor: estimatedMarketGainCents >= 0 ? '#22d3ee' : 'var(--error)',
                  }}
                />
              </>
            ) : (
              <div className="h-full w-full bg-[var(--border)]/50" />
            )}
          </div>
        </div>

        {/* 4. Unrealized Gain (Tracked Basis) or Month-over-Month Fallback */}
        <div className="surface-card border rounded-2xl p-4 space-y-1">
          {holdingsStats.unrealizedGainCents !== null ? (
            <>
              <div className="text-xs text-muted font-medium">Unrealized Gain (Tracked Basis)</div>
              <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
                <span
                  className={`text-2xl font-bold ${
                    holdingsStats.unrealizedGainCents >= 0
                      ? 'text-[var(--success)]'
                      : 'text-[var(--error)]'
                  }`}
                >
                  {formatSignedCents(holdingsStats.unrealizedGainCents, false)}
                </span>
                {holdingsStats.unrealizedGainPct !== null && (
                  <span
                    className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                      holdingsStats.unrealizedGainCents >= 0 ? 'soft-success' : 'soft-error'
                    }`}
                  >
                    {holdingsStats.unrealizedGainPct >= 0 ? '+' : ''}
                    {holdingsStats.unrealizedGainPct}%
                  </span>
                )}
              </div>
              <div className="text-xs text-muted tabular-nums">
                Across {holdingsStats.trackedCount} of {holdings.length} holdings with cost basis
              </div>
            </>
          ) : (
            <>
              <div className="text-xs text-muted font-medium">Latest Monthly Change</div>
              {latestMom ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
                    <span
                      className={`text-2xl font-bold ${
                        latestMom.deltaCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                      }`}
                    >
                      {formatSignedCents(latestMom.deltaCents, false)}
                    </span>
                    {latestMom.deltaPct !== null && (
                      <span
                        className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                          latestMom.deltaCents >= 0 ? 'soft-success' : 'soft-error'
                        }`}
                      >
                        {latestMom.deltaPct >= 0 ? '+' : ''}
                        {latestMom.deltaPct}%
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted">
                    {fmtShortMonth(latestMom.monthKey)} · refresh holdings for cost basis
                  </div>
                </>
              ) : (
                <>
                  <div className="text-2xl font-bold tabular-nums text-muted">—</div>
                  <div className="text-xs text-muted">Tracks automatically after 2+ snapshots</div>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Main Chart: Portfolio Value Over Time */}
      <section className="surface-card border rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Portfolio Value Over Time</h2>
            <p className="text-xs text-muted">
              Tracks your combined investment accounts independently from cash &amp; debt
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex p-0.5 rounded-lg surface-bg border border-theme">
              {(['1M', '3M', '6M', '1Y', 'ALL'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => {
                    setRange(r);
                    setHoverIdx(null);
                  }}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                    range === r
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                      : 'text-muted hover:text-fg font-medium'
                  }`}
                >
                  {r === 'ALL' ? 'All' : r}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter by calendar year"
              value={range.startsWith('YEAR:') ? range : ''}
              onChange={(e) => {
                if (e.target.value) {
                  setRange(e.target.value as RangeKey);
                  setHoverIdx(null);
                }
              }}
              className="input-theme rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer"
            >
              <option value="">Year...</option>
              {availableYears.map((yr) => (
                <option key={yr} value={`YEAR:${yr}`}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Hover Readout Bar */}
        {activePoint && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl surface-bg border border-theme text-xs tabular-nums">
            <div>
              <span className="text-muted">Snapshot: </span>
              <strong className="text-fg">{activePoint.date}</strong>
              <span className="text-muted mx-2">·</span>
              <span className="text-muted">Portfolio Value: </span>
              <strong className="text-fg">{formatCents(activePoint.cents, false)}</strong>
            </div>
            <div>
              {hoverIdx === 0 || (hoverIdx === null && visibleSeries.length <= 1) ? (
                <span className="text-muted">Range start</span>
              ) : (
                <span
                  className={`font-semibold ${
                    activePoint.deltaCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                  }`}
                >
                  {formatSignedCents(activePoint.deltaCents, false)} vs. prior snapshot
                </span>
              )}
            </div>
          </div>
        )}

        {chartData && chartData.points.length >= 2 ? (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${chartData.W} ${chartData.H}`}
              className="w-full min-w-[520px] h-auto block"
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                <linearGradient id="sampatInvAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {chartData.gridLines.map((gl, idx) => (
                <g key={idx}>
                  <line
                    x1={chartData.padL}
                    y1={gl.y}
                    x2={chartData.W - chartData.padR}
                    y2={gl.y}
                    stroke="var(--border)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={chartData.padL - 8}
                    y={gl.y + 4}
                    textAnchor="end"
                    fill="var(--muted)"
                    fontSize="11"
                  >
                    {gl.label}
                  </text>
                </g>
              ))}

              <path d={chartData.areaD} fill="url(#sampatInvAreaGrad)" />
              <path
                d={chartData.lineD}
                fill="none"
                stroke="var(--primary)"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {chartData.points.map((pt, i) => {
                const isActive = hoverIdx === i || (hoverIdx === null && i === chartData.points.length - 1);
                return (
                  <g
                    key={pt.date}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoverIdx(i)}
                    onClick={() => setHoverIdx(i)}
                  >
                    <circle cx={pt.x} cy={pt.y} r="14" fill="transparent" />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isActive ? 5.5 : 3.5}
                      fill="var(--card)"
                      stroke="var(--primary)"
                      strokeWidth={isActive ? 3 : 2}
                    />
                  </g>
                );
              })}

              {chartData.xLabels.map((pt) => (
                <text
                  key={pt.date}
                  x={pt.x}
                  y={chartData.H - 10}
                  textAnchor="middle"
                  fill="var(--muted)"
                  fontSize="11"
                >
                  {fmtShortMonth(pt.date.slice(0, 7))}
                </text>
              ))}
            </svg>
          </div>
        ) : (
          <div className="py-10 text-center text-xs text-muted">
            Portfolio history will plot automatically as daily snapshots accumulate (you can also
            log past snapshots on the Overview tab).
          </div>
        )}
      </section>

      {/* Row 2: Monthly Portfolio Change (2A) + Asset Allocation Donut (2B) side-by-side */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Monthly Portfolio Change Bar Chart */}
        <section className="lg:col-span-3 surface-card border rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Monthly Portfolio Change</h3>
              <p className="text-xs text-muted">
                Net month-over-month dollar change across all investment accounts
              </p>
            </div>
            <div className="inline-flex p-0.5 rounded-lg surface-bg border border-theme text-xs">
              {([6, 12] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setMonthlyBarsWindow(n)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                    monthlyBarsWindow === n
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                      : 'text-muted hover:text-fg font-medium'
                  }`}
                >
                  {n}M
                </button>
              ))}
            </div>
          </div>

          {visibleMonthlyChanges.length > 0 ? (
            <>
              <div className="flex items-end gap-2 pt-3 pb-1 h-48 overflow-x-auto">
                {(() => {
                  const maxAbs = Math.max(
                    ...visibleMonthlyChanges.map((m) => Math.abs(m.deltaCents)),
                    100
                  );
                  return visibleMonthlyChanges.map((m) => {
                    const pos = m.deltaCents >= 0;
                    const barHeight = Math.max(
                      12,
                      Math.round((Math.abs(m.deltaCents) / maxAbs) * 124)
                    );
                    return (
                      <div
                        key={m.monthKey}
                        title={`${fmtShortMonth(m.monthKey)}: ${formatSignedCents(m.deltaCents, false)} (${
                          m.deltaPct !== null ? `${m.deltaPct >= 0 ? '+' : ''}${m.deltaPct}%` : '—'
                        }) · Ending ${formatCents(m.endingCents, false)}`}
                        className="flex-1 min-w-[36px] flex flex-col items-center justify-end gap-1.5"
                      >
                        <span
                          className={`text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                            pos ? 'text-[var(--success)]' : 'text-[var(--error)]'
                          }`}
                        >
                          {pos ? '+' : ''}
                          {fmtCompactK(m.deltaCents)}
                        </span>
                        <div
                          className="w-full max-w-[38px] rounded-t-lg transition-all"
                          style={{
                            height: `${barHeight}px`,
                            backgroundColor: pos ? 'var(--primary)' : 'var(--error)',
                            opacity: pos ? 0.9 : 0.85,
                          }}
                        />
                        <span className="text-[11px] text-muted whitespace-nowrap">
                          {fmtShortMonthOnly(m.monthKey)}
                        </span>
                      </div>
                    );
                  });
                })()}
              </div>

              <div className="pt-3 border-t border-theme flex flex-wrap items-center justify-between gap-2 text-xs text-muted tabular-nums">
                <span>Average monthly change ({visibleMonthlyChanges.length}M)</span>
                <span
                  className={`font-semibold ${
                    avgMonthlyChangeCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                  }`}
                >
                  {formatSignedCents(avgMonthlyChangeCents, false)} / mo
                </span>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-muted">
              Monthly portfolio bars appear once snapshots span at least two calendar months.
            </div>
          )}
        </section>

        {/* Asset Allocation Donut */}
        <section className="lg:col-span-2 surface-card border rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">
                {holdings.length > 0 ? 'Asset Allocation' : 'Account Allocation'}
              </h3>
              <p className="text-xs text-muted">
                {holdings.length > 0
                  ? 'Computed live from synced brokerage holdings'
                  : 'Refresh accounts to break down by ETFs, stocks & funds'}
              </p>
            </div>
            <PieChart className="w-4 h-4 text-[var(--primary)] shrink-0" />
          </div>

          {allocationSlices.length > 0 ? (
            <>
              <div className="flex items-center justify-center py-1">
                {(() => {
                  const r = 58;
                  const circ = 2 * Math.PI * r;
                  let offset = 0;
                  return (
                    <svg width="156" height="156" viewBox="0 0 156 156" className="overflow-visible">
                      {allocationSlices.map((s) => {
                        const dash = (s.pct / 100) * circ;
                        const el = (
                          <circle
                            key={s.key}
                            cx="78"
                            cy="78"
                            r={r}
                            fill="none"
                            stroke={s.color}
                            strokeWidth="20"
                            strokeDasharray={`${dash} ${Math.max(0, circ - dash)}`}
                            strokeDashoffset={-offset}
                            transform="rotate(-90 78 78)"
                          />
                        );
                        offset += dash;
                        return el;
                      })}
                      <text
                        x="78"
                        y="74"
                        textAnchor="middle"
                        fill="var(--fg)"
                        fontSize="16"
                        fontWeight="700"
                      >
                        {holdings.length > 0 ? holdings.length : investmentAccounts.length}
                      </text>
                      <text
                        x="78"
                        y="92"
                        textAnchor="middle"
                        fill="var(--muted)"
                        fontSize="11"
                      >
                        {holdings.length > 0 ? 'Holdings' : 'Accounts'}
                      </text>
                    </svg>
                  );
                })()}
              </div>

              <div className="space-y-2 text-xs">
                {allocationSlices.map((s) => (
                  <div key={s.key} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="truncate text-fg">{s.label}</span>
                    </div>
                    <div className="shrink-0 tabular-nums text-right">
                      <span className="font-semibold text-fg">{s.pct.toFixed(1)}%</span>
                      <span className="text-muted ml-1.5">{formatCents(s.cents, false)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-xs text-muted">No allocation data yet.</div>
          )}
        </section>
      </div>

      {/* Row 3: Investment Accounts List */}
      <section className="surface-card border rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-theme flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Investment Accounts</h3>
            <p className="text-xs text-muted">Portfolio balance and weight by account</p>
          </div>
          <span className="text-xs font-semibold tabular-nums">
            {formatCents(totalInvestmentsCents, false)}
          </span>
        </div>

        <div className="divide-y divide-[var(--border)] text-xs">
          {investmentAccounts.map((acc, idx) => {
            const pct =
              totalInvestmentsCents > 0
                ? Math.round((acc.balanceCents / totalInvestmentsCents) * 1000) / 10
                : 0;
            const accHoldingCount = holdings.filter((h) => h.accountId === acc.id).length;
            return (
              <div key={acc.id} className="p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-fg truncate">
                      {acc.name}{' '}
                      {acc.mask && acc.mask !== '----' && (
                        <span className="text-muted font-normal">··{acc.mask}</span>
                      )}
                    </div>
                    <div className="text-muted">
                      {acc.institution}
                      {accHoldingCount > 0
                        ? ` · ${accHoldingCount} ${accHoldingCount === 1 ? 'holding' : 'holdings'}`
                        : acc.source === 'manual'
                          ? ' · Manual account'
                          : ''}
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-bold text-sm text-fg">
                      {formatCents(acc.balanceCents, false)}
                    </div>
                    <div className="text-muted">{pct.toFixed(1)}%</div>
                  </div>
                </div>
                <div className="h-1.5 rounded-full surface-bg overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, pct)}%`,
                      backgroundColor: ACCOUNT_BAR_COLORS[idx % ACCOUNT_BAR_COLORS.length],
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Row 4: Wealth Origin (Cash Invested vs. Equity Grants / RSU) */}
      {holdings.length > 0 && (
        <section className="surface-card border rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold">
                Wealth Origin: Cash Invested vs. Equity Grants
              </h3>
              <p className="text-xs text-muted">
                Separates out-of-pocket cash you invested from employer stock grants (RSUs) and
                market growth — click any Source tag below to re-classify
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full surface-bg border border-theme text-xs text-muted tabular-nums">
              {wealthOrigin.totalUntrackedCents > 0
                ? `${formatCents(wealthOrigin.totalUntrackedCents, false)} without custodian basis`
                : '100% cost basis tracked'}
            </span>
          </div>

          {/* Stacked Composition Bar */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted">Synced Holdings Composition</span>
              <span className="font-bold text-sm text-fg tabular-nums">
                {formatCents(wealthOrigin.totalValueCents, false)}
              </span>
            </div>
            <div className="w-full h-3 rounded-full surface-bg border border-theme overflow-hidden flex">
              {wealthOrigin.segments.map((seg) => (
                <div
                  key={seg.key}
                  style={{
                    width: `${(seg.cents / wealthOrigin.segmentTotalCents) * 100}%`,
                    backgroundColor: seg.color,
                  }}
                  title={`${seg.label}: ${formatCents(seg.cents, false)}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular-nums">
              {wealthOrigin.segments.map((seg) => {
                const pct = ((seg.cents / wealthOrigin.segmentTotalCents) * 100).toFixed(1);
                return (
                  <span key={seg.key} className="inline-flex items-center gap-1.5">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: seg.color }}
                    />
                    <span className="text-muted">{seg.label}:</span>
                    <strong className="text-fg">{formatCents(seg.cents, false)}</strong>
                    <span className="text-muted">({pct}%)</span>
                  </span>
                );
              })}
            </div>
          </div>

          {/* Side-by-Side Comparison Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-1">
            {/* Cash Invested */}
            <div className="rounded-xl surface-bg border border-theme p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: '#22d3ee' }}
                  />
                  <span className="text-sm font-semibold text-fg">Cash Invested</span>
                </div>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full surface-card border border-theme tabular-nums">
                  {wealthOrigin.cashSharePct.toFixed(1)}% of holdings
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-xs tabular-nums">
                <div>
                  <div className="text-muted">Cash Put In</div>
                  <div className="text-sm font-bold text-fg mt-0.5">
                    {wealthOrigin.cashBasisCents > 0
                      ? formatCents(wealthOrigin.cashBasisCents, false)
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-muted">Value Now</div>
                  <div className="text-sm font-bold text-fg mt-0.5">
                    {formatCents(wealthOrigin.cashValueCents, false)}
                  </div>
                </div>
                <div>
                  <div className="text-muted">Market Gain</div>
                  <div className="text-sm font-bold mt-0.5">
                    {wealthOrigin.cashGainCents !== null ? (
                      <span
                        className={
                          wealthOrigin.cashGainCents >= 0
                            ? 'text-[var(--success)]'
                            : 'text-[var(--error)]'
                        }
                      >
                        {formatSignedCents(wealthOrigin.cashGainCents, false)}
                        {wealthOrigin.cashGrowthPct !== null && (
                          <span className="text-[11px] font-medium ml-1">
                            ({wealthOrigin.cashGrowthPct >= 0 ? '+' : ''}
                            {wealthOrigin.cashGrowthPct}%)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </div>
                </div>
              </div>
              <div className="text-xs text-muted pt-2 border-t border-theme">
                {wealthOrigin.cashCount}{' '}
                {wealthOrigin.cashCount === 1 ? 'holding' : 'holdings'} funded from personal cash /
                paycheck contributions
                {wealthOrigin.cashUntrackedValueCents > 0
                  ? ` · includes ${formatCents(wealthOrigin.cashUntrackedValueCents, false)} without basis`
                  : ''}
              </div>
            </div>

            {/* Equity Grants (RSU) */}
            <div className="rounded-xl surface-bg border border-theme p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: '#a78bfa' }}
                  />
                  <span className="text-sm font-semibold text-fg">Equity Grants (RSU)</span>
                </div>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full surface-card border border-theme tabular-nums">
                  {wealthOrigin.rsuSharePct.toFixed(1)}% of holdings
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 text-xs tabular-nums">
                <div>
                  <div className="text-muted">Vest-Date Value</div>
                  <div className="text-sm font-bold text-fg mt-0.5">
                    {wealthOrigin.rsuBasisCents > 0
                      ? formatCents(wealthOrigin.rsuBasisCents, false)
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-muted">Value Now</div>
                  <div className="text-sm font-bold text-fg mt-0.5">
                    {formatCents(wealthOrigin.rsuValueCents, false)}
                  </div>
                </div>
                <div>
                  <div className="text-muted">Post-Vest Gain</div>
                  <div className="text-sm font-bold mt-0.5">
                    {wealthOrigin.rsuGainCents !== null ? (
                      <span
                        className={
                          wealthOrigin.rsuGainCents >= 0
                            ? 'text-[var(--success)]'
                            : 'text-[var(--error)]'
                        }
                      >
                        {formatSignedCents(wealthOrigin.rsuGainCents, false)}
                        {wealthOrigin.rsuGrowthPct !== null && (
                          <span className="text-[11px] font-medium ml-1">
                            ({wealthOrigin.rsuGrowthPct >= 0 ? '+' : ''}
                            {wealthOrigin.rsuGrowthPct}%)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </div>
                </div>
              </div>
              <div className="text-xs text-muted pt-2 border-t border-theme">
                {wealthOrigin.rsuCount > 0
                  ? `${wealthOrigin.rsuCount} ${
                      wealthOrigin.rsuCount === 1 ? 'holding' : 'holdings'
                    } from employer stock grants · $0 out-of-pocket cash`
                  : 'No holdings tagged as RSU Grant yet — click any Source pill in the table below to tag company stock.'}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Row 5: Full Holdings Breakdown Table */}
      <section className="surface-card border rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-theme flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Holdings Breakdown</h3>
            <p className="text-xs text-muted">
              Tag any position as <strong>Cash Invested</strong> or <strong>RSU Grant</strong> in 1
              click — tags are preserved across bank syncs
            </p>
          </div>

          {holdings.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {/* Source Filter Pills */}
              <div className="inline-flex p-0.5 rounded-lg surface-bg border border-theme">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'cash', label: 'Cash Invested' },
                    { id: 'rsu', label: 'RSU / Grants' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSourceFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                      sourceFilter === opt.id
                        ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                        : 'text-muted hover:text-fg font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search ticker..."
                  className="input-theme rounded-lg pl-8 pr-3 py-1.5 text-xs w-36"
                />
              </div>

              <select
                aria-label="Filter holdings by account"
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
              >
                <option value="all">All Accounts</option>
                {investmentAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter holdings by security type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="input-theme rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
              >
                <option value="all">All Types</option>
                {Object.entries(SECURITY_TYPE_META).map(([k, meta]) => (
                  <option key={k} value={k}>
                    {meta.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() =>
                  setSortKey((prev) =>
                    prev === 'value'
                      ? 'growth'
                      : prev === 'growth'
                        ? 'cost'
                        : prev === 'cost'
                          ? 'held'
                          : prev === 'held'
                            ? 'ticker'
                            : 'value'
                  )
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer"
                title="Cycle sort order"
              >
                <ArrowDownUp className="w-3.5 h-3.5 text-[var(--primary)]" />
                Sort:{' '}
                {sortKey === 'value'
                  ? 'Value Now'
                  : sortKey === 'growth'
                    ? '% Growth'
                    : sortKey === 'cost'
                      ? 'Cost Basis'
                      : sortKey === 'held'
                        ? 'Years Held'
                        : 'Ticker'}
              </button>
            </div>
          )}
        </div>

        {holdings.length === 0 ? (
          <div className="p-6 text-center space-y-3 text-xs">
            <p className="text-muted max-w-md mx-auto leading-relaxed">
              No individual ticker positions have been synced yet. Click{' '}
              <strong className="text-fg">Refresh Holdings</strong> to pull your latest ETFs, funds,
              and stocks from your linked investment accounts.
            </p>
            {canEdit && onSyncAccounts && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => onSyncAccounts()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing Holdings...' : 'Refresh Holdings Now'}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="surface-bg border-b border-theme text-muted">
                    <th className="px-4 py-2.5 font-semibold">Ticker / Security</th>
                    <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Source Tag</th>
                    <th className="px-3 py-2.5 font-semibold">Account</th>
                    <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap">
                      Shares / Price
                    </th>
                    <th
                      className="px-3 py-2.5 font-semibold text-right whitespace-nowrap"
                      title="Purchase cost for Cash Invested, or vest-date fair market value for RSU / Equity Grants"
                    >
                      Cost Basis
                    </th>
                    <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap">
                      Value Now
                    </th>
                    <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap">
                      % Growth
                    </th>
                    <th
                      className="px-3 py-2.5 font-semibold text-right whitespace-nowrap"
                      title="Share-weighted average holding duration from up to 24 months of Plaid investment history"
                    >
                      Held (Avg)
                    </th>
                    <th className="px-4 py-2.5 font-semibold text-right">Weight</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredHoldings.map((h) => {
                    const acc = accountMap.get(h.accountId);
                    const typeMeta = SECURITY_TYPE_META[h.securityType] || SECURITY_TYPE_META.other;
                    const isRsu = h.fundingSource === 'rsu';
                    const weight =
                      holdingsStats.totalMarketValueCents > 0
                        ? (h.marketValueCents / holdingsStats.totalMarketValueCents) * 100
                        : 0;
                    const hasBasis =
                      h.costBasisCents !== null &&
                      h.costBasisCents !== undefined &&
                      h.costBasisCents > 0;
                    const gainCents = hasBasis
                      ? h.marketValueCents - (h.costBasisCents as number)
                      : null;
                    const gainPct =
                      gainCents !== null && h.costBasisCents
                        ? Math.round((gainCents / h.costBasisCents) * 1000) / 10
                        : null;
                    const heldLabel = formatHoldingDuration(
                      h.avgHoldingYears,
                      h.holdingPeriodCapped
                    );
                    const heldTooltip =
                      h.avgHoldingYears === null || h.avgHoldingYears === undefined
                        ? h.securityType === 'cash'
                          ? 'Cash / money market position'
                          : 'Click Refresh Holdings to compute holding duration from Plaid investment history'
                        : h.holdingPeriodCapped
                          ? h.firstAcquiredDate
                            ? `Weighted avg across recent buys (earliest in 24-mo window: ${h.firstAcquiredDate}) plus older shares held 2+ years`
                            : 'Held 2+ years (no purchases in Plaid’s 24-month investment transaction window)'
                          : h.firstAcquiredDate
                            ? `Share-weighted average holding period (earliest buy: ${h.firstAcquiredDate})`
                            : 'Share-weighted average holding period';

                    return (
                      <tr
                        key={h.id}
                        className="hover:bg-[color-mix(in_srgb,var(--fg)_4%,transparent)] transition"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: typeMeta.color }}
                              title={typeMeta.label}
                            />
                            <span className="font-bold text-fg">{h.ticker}</span>
                            <span className="text-[10px] text-muted px-1.5 py-0.2 rounded-full surface-bg border border-theme">
                              {typeMeta.shortLabel}
                            </span>
                          </div>
                          <div className="text-muted truncate max-w-[190px] mt-0.5" title={h.name}>
                            {h.name}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {canEdit && onUpdateHoldingSource ? (
                            <button
                              type="button"
                              onClick={() => onUpdateHoldingSource(h, isRsu ? 'cash' : 'rsu')}
                              title={
                                isRsu
                                  ? 'Tagged as RSU / Equity Grant — click to switch to Cash Invested'
                                  : 'Tagged as Cash Invested — click to tag as RSU / Equity Grant'
                              }
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] transition cursor-pointer border ${
                                isRsu
                                  ? 'font-semibold border-[#a78bfa]/60 text-[#a78bfa] bg-[#a78bfa]/15 hover:bg-[#a78bfa]/25'
                                  : 'font-medium surface-bg border-theme text-muted hover:text-fg hover:border-[var(--primary)]'
                              }`}
                            >
                              {isRsu && <Star className="w-3 h-3 fill-current shrink-0" />}
                              {isRsu ? 'RSU Grant' : 'Cash Invested'}
                            </button>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] border ${
                                isRsu
                                  ? 'font-semibold border-[#a78bfa]/60 text-[#a78bfa] bg-[#a78bfa]/15'
                                  : 'font-medium surface-bg border-theme text-muted'
                              }`}
                            >
                              {isRsu && <Star className="w-3 h-3 fill-current shrink-0" />}
                              {isRsu ? 'RSU Grant' : 'Cash Invested'}
                            </span>
                          )}
                        </td>
                        <td
                          className="px-3 py-2.5 whitespace-nowrap text-fg max-w-[135px] truncate"
                          title={acc?.name || 'Investment Account'}
                        >
                          {acc?.name || 'Investment Account'}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                          <div className="text-fg">
                            {h.quantity.toLocaleString('en-US', { maximumFractionDigits: 3 })}
                          </div>
                          <div className="text-[11px] text-muted">
                            @ {formatCents(h.priceCents, true)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                          {hasBasis ? (
                            <div>
                              <div className="text-fg font-medium">
                                {formatCents(h.costBasisCents as number, false)}
                              </div>
                              <div className="text-[10px] text-muted">
                                {isRsu ? 'vest value' : 'paid'}
                              </div>
                            </div>
                          ) : (
                            <span
                              className="text-muted"
                              title="Cost basis not reported by institution"
                            >
                              —
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-fg whitespace-nowrap">
                          {formatCents(h.marketValueCents, false)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                          {gainCents !== null && gainPct !== null ? (
                            <div>
                              <div
                                className={`font-semibold ${
                                  gainCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                                }`}
                              >
                                {gainPct >= 0 ? '+' : ''}
                                {gainPct}%
                              </div>
                              <div className="text-[11px] text-muted">
                                {formatSignedCents(gainCents, false)}
                              </div>
                            </div>
                          ) : (
                            <span
                              className="text-muted"
                              title="Cost basis not reported by institution"
                            >
                              —
                            </span>
                          )}
                        </td>
                        <td
                          className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap text-fg"
                          title={heldTooltip}
                        >
                          <span className={heldLabel === '—' ? 'text-muted' : 'font-medium'}>
                            {heldLabel}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-muted">
                          {weight.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {filteredHoldings.length > 0 && (
                  <tfoot>
                    <tr className="surface-bg border-t-2 border-theme font-semibold text-xs tabular-nums">
                      <td colSpan={4} className="px-4 py-2.5 text-fg">
                        Total ({filteredHoldings.length}{' '}
                        {filteredHoldings.length === 1 ? 'holding' : 'holdings'})
                      </td>
                      <td
                        className="px-3 py-2.5 text-right text-fg whitespace-nowrap"
                        title={
                          filteredTotals.trackedCount < filteredHoldings.length
                            ? `Sum of cost basis across ${filteredTotals.trackedCount} of ${filteredHoldings.length} holdings reporting cost basis`
                            : 'Total cost basis'
                        }
                      >
                        {filteredTotals.trackedCostCents !== null
                          ? formatCents(filteredTotals.trackedCostCents, false)
                          : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-fg whitespace-nowrap">
                        {formatCents(filteredTotals.totalValueCents, false)}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {filteredTotals.gainCents !== null && filteredTotals.growthPct !== null ? (
                          <div>
                            <div
                              className={
                                filteredTotals.gainCents >= 0
                                  ? 'text-[var(--success)]'
                                  : 'text-[var(--error)]'
                              }
                            >
                              {filteredTotals.growthPct >= 0 ? '+' : ''}
                              {filteredTotals.growthPct}%
                            </div>
                            <div className="text-[11px] font-normal text-muted">
                              {formatSignedCents(filteredTotals.gainCents, false)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td
                        className="px-3 py-2.5 text-right text-fg whitespace-nowrap"
                        title="Value-weighted average holding duration across displayed holdings"
                      >
                        {formatHoldingDuration(
                          filteredTotals.avgHeldYears,
                          filteredTotals.anyCapped
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right text-muted">
                        {holdingsStats.totalMarketValueCents > 0
                          ? `${(
                              (filteredTotals.totalValueCents /
                                holdingsStats.totalMarketValueCents) *
                              100
                            ).toFixed(1)}%`
                          : '—'}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            <div className="px-4 py-2.5 surface-bg border-t border-theme text-xs text-muted flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Cost Basis</strong> shows purchase cost (Cash Invested) or vest-date value
                (RSU Grant); “—” when omitted by 401(k) plans. Held (Avg) is share-weighted from up
                to 24 months of Plaid trade history (“2+ yrs” for older positions).
              </span>
              <span className="font-semibold text-fg tabular-nums shrink-0">
                Showing {filteredHoldings.length} of {holdings.length} holdings
              </span>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
