import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  ChevronDown,
  Mail,
  Pencil,
  Plus,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  computeMonthlyCashFlow,
  computeWealthSummary,
  DEFAULT_BUDGET_TARGETS_CENTS,
  formatCents,
  formatMonthLabel,
  formatSignedCents,
} from '../data/defaults';
import { useEscapeKey } from '../hooks/useEscapeKey';
import { CategorySelect, type OpenCategoriesOptions } from './CategorySelect';
import type {
  Account,
  Category,
  MonthlyBudget,
  NetWorthSnapshot,
  Transaction,
} from '../types';

type RollingRangeKey = '1M' | '3M' | '6M' | '1Y' | 'ALL';
type TimeframeMode = RollingRangeKey | 'year';
type GrowthTab = 'mom' | 'yoy';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface OverviewViewProps {
  accounts: Account[];
  transactions: Transaction[];
  categories: Category[];
  budget: MonthlyBudget | undefined;
  snapshots: NetWorthSnapshot[];
  monthKey: string;
  canEdit?: boolean;
  onUpdateTxCategory: (tx: Transaction, categoryId: string) => void;
  onMarkReviewed: (tx: Transaction) => void;
  onOpenNeedsReview: () => void;
  onOpenBudgets: () => void;
  onOpenCategories?: (options: OpenCategoriesOptions) => void;
  onOpenMonthlySummary?: (tab?: 'preview' | 'settings') => void;
  onSaveHistoricalSnapshot?: (input: {
    date: string;
    assetsDollars: number;
    liabilitiesDollars: number;
  }) => Promise<void>;
  onDeleteHistoricalSnapshot?: (snapshotId: string) => Promise<void>;
}

interface TimelinePoint {
  id?: string;
  date: string; // YYYY-MM-DD
  label: string;
  fullLabel: string;
  nw: number;
  assets: number;
  liab: number;
  isLiveToday?: boolean;
}

interface MomRow {
  monthKey: string; // YYYY-MM
  monthIdx: number;
  shortLabel: string;
  fullLabel: string;
  snapshotId?: string;
  date: string;
  isLiveToday?: boolean;
  startNw: number | null;
  endNw: number;
  assets: number;
  liab: number;
  delta: number | null;
  pct: number | null;
}

interface YoyRow {
  year: number;
  date: string;
  startNw: number | null;
  priorYear: number | null;
  endNw: number;
  assets: number;
  liab: number;
  delta: number | null;
  pct: number | null;
}

function monthEndDate(monthStr: string, todayStr: string): string {
  const [y, m] = monthStr.split('-').map(Number);
  if (!y || !m) return todayStr;
  const lastDay = new Date(y, m, 0).getDate();
  const candidate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return candidate > todayStr ? todayStr : candidate;
}

function fmtSignedPct(val: number): string {
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)}%`;
}

function fmtCompactDollars(cents: number): string {
  const dollars = cents / 100;
  const abs = Math.abs(dollars);
  const sign = dollars < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}k`;
  return `${sign}$${Math.round(abs)}`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  accounts,
  transactions,
  categories,
  budget,
  snapshots,
  monthKey,
  canEdit = true,
  onUpdateTxCategory,
  onMarkReviewed,
  onOpenNeedsReview,
  onOpenBudgets,
  onOpenCategories,
  onOpenMonthlySummary,
  onSaveHistoricalSnapshot,
  onDeleteHistoricalSnapshot,
}) => {
  const currentYear = new Date().getFullYear();
  const todayStr = new Date().toISOString().slice(0, 10);

  const [timeframe, setTimeframe] = useState<TimeframeMode>('year');
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [growthTab, setGrowthTab] = useState<GrowthTab>('mom');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [growthHoverIdx, setGrowthHoverIdx] = useState<number | null>(null);

  // Historical Snapshot Modal state
  const [showSnapModal, setShowSnapModal] = useState(false);
  const [snapMonth, setSnapMonth] = useState(`${currentYear - 1}-12`);
  const [snapAssets, setSnapAssets] = useState('');
  const [snapLiabs, setSnapLiabs] = useState('');
  const [savingSnap, setSavingSnap] = useState(false);

  useEscapeKey(showSnapModal, () => setShowSnapModal(false));

  const wealth = useMemo(() => computeWealthSummary(accounts), [accounts]);
  const cashFlow = useMemo(
    () => computeMonthlyCashFlow(transactions, monthKey),
    [transactions, monthKey]
  );

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts]
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.slug, c])),
    [categories]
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

  // Unified daily timeline (all saved snapshots + today's live net worth)
  const allDailyPoints = useMemo<TimelinePoint[]>(() => {
    const byDate = new Map<string, TimelinePoint>();
    for (const s of snapshots) {
      if (!s.date) continue;
      const dObj = new Date(`${s.date}T12:00:00`);
      byDate.set(s.date, {
        id: s.id,
        date: s.date,
        label: dObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        fullLabel: dObj.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }),
        nw: s.netWorthCents,
        assets: s.assetsCents,
        liab: s.liabilitiesCents,
        isLiveToday: s.date === todayStr,
      });
    }

    // Always reflect live balance at Today
    byDate.set(todayStr, {
      id: byDate.get(todayStr)?.id,
      date: todayStr,
      label: 'Today',
      fullLabel: `Today (${new Date(`${todayStr}T12:00:00`).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })})`,
      nw: wealth.netWorthCents,
      assets: wealth.assetsCents,
      liab: wealth.liabilitiesCents,
      isLiveToday: true,
    });

    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [snapshots, todayStr, wealth]);

  // Available years for the top-right dropdown (currentYear down to currentYear-3, plus any earlier data years)
  const availableYears = useMemo(() => {
    const set = new Set<number>([
      currentYear,
      currentYear - 1,
      currentYear - 2,
      currentYear - 3,
    ]);
    for (const p of allDailyPoints) {
      const y = Number(p.date.slice(0, 4));
      if (y >= 2000 && y <= currentYear) set.add(y);
    }
    for (const t of transactions) {
      const y = Number(t.date.slice(0, 4));
      if (y >= 2000 && y <= currentYear) set.add(y);
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [allDailyPoints, transactions, currentYear]);

  // Month-end closing point for every YYYY-MM that has at least one snapshot
  const monthEndPoints = useMemo(() => {
    const byMonth = new Map<string, TimelinePoint>();
    for (const p of allDailyPoints) {
      const mk = p.date.slice(0, 7);
      // allDailyPoints is sorted ascending, so later dates overwrite earlier ones
      byMonth.set(mk, p);
    }
    return Array.from(byMonth.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([mk, pt]) => ({ monthKey: mk, point: pt }));
  }, [allDailyPoints]);

  // Hero chart series + baseline based on selected timeframe (rolling or calendar year)
  const heroSeries = useMemo(() => {
    if (timeframe === 'year') {
      const yStr = String(selectedYear);
      // Use monthly closing points inside the selected year (or daily points if <= 1 month recorded so far)
      const dailyInYear = allDailyPoints.filter((p) => p.date.startsWith(`${yStr}-`));
      const monthlyInYear = monthEndPoints
        .filter((m) => m.monthKey.startsWith(`${yStr}-`))
        .map((m) => ({
          ...m.point,
          label:
            m.point.isLiveToday && selectedYear === currentYear
              ? 'Today'
              : MONTH_SHORT[Number(m.monthKey.slice(5, 7)) - 1] || m.monthKey,
        }));

      // Find prior year-end (latest snapshot strictly before Jan 1 of selectedYear) for true YTD / full-year baseline
      const priorPoints = allDailyPoints.filter((p) => p.date < `${yStr}-01-01`);
      const priorPoint = priorPoints.length > 0 ? priorPoints[priorPoints.length - 1] : null;

      if (dailyInYear.length === 0) {
        return {
          points: [] as TimelinePoint[],
          baselineNw: priorPoint?.nw ?? null,
          tag: yStr,
          hasData: false,
        };
      }

      // If only 1 month exists in this year but multiple daily points exist, show the daily progression
      const rawPoints =
        monthlyInYear.length <= 1 && dailyInYear.length > 1
          ? dailyInYear
          : monthlyInYear;

      const points =
        rawPoints.length === 1
          ? [{ ...rawPoints[0], label: priorPoint ? `Dec ${selectedYear - 1}` : 'Start', nw: priorPoint ? priorPoint.nw : rawPoints[0].nw, assets: priorPoint ? priorPoint.assets : rawPoints[0].assets, liab: priorPoint ? priorPoint.liab : rawPoints[0].liab }, rawPoints[0]]
          : rawPoints;

      return {
        points,
        baselineNw: priorPoint ? priorPoint.nw : points[0].nw,
        tag: selectedYear === currentYear ? `${yStr} YTD` : yStr,
        hasData: true,
      };
    }

    // Rolling windows: 1M, 3M, 6M, 1Y, ALL
    let filtered = allDailyPoints;
    if (timeframe !== 'ALL') {
      const daysMap: Record<Exclude<RollingRangeKey, 'ALL'>, number> = {
        '1M': 32,
        '3M': 95,
        '6M': 185,
        '1Y': 370,
      };
      const cutoff = Date.now() - daysMap[timeframe] * 86400000;
      filtered = allDailyPoints.filter(
        (p) => p.isLiveToday || new Date(`${p.date}T12:00:00`).getTime() >= cutoff
      );
    }

    // For longer windows (6M / 1Y / ALL), collapse to month-end points if > 24 daily points to keep chart sleek
    let pts: TimelinePoint[] = filtered;
    if ((timeframe === '6M' || timeframe === '1Y' || timeframe === 'ALL') && filtered.length > 24) {
      const byM = new Map<string, TimelinePoint>();
      for (const p of filtered) {
        byM.set(p.date.slice(0, 7), p);
      }
      pts = Array.from(byM.values()).map((p) => ({
        ...p,
        label: p.isLiveToday
          ? 'Today'
          : timeframe === 'ALL'
            ? `${MONTH_SHORT[Number(p.date.slice(5, 7)) - 1]} '${p.date.slice(2, 4)}`
            : MONTH_SHORT[Number(p.date.slice(5, 7)) - 1],
      }));
    } else {
      pts = filtered.map((p) => ({
        ...p,
        label: p.isLiveToday
          ? 'Today'
          : new Date(`${p.date}T12:00:00`).toLocaleDateString('en-US', {
              month: 'short',
              day: timeframe === '1M' || filtered.length <= 10 ? 'numeric' : undefined,
            }),
      }));
    }

    if (pts.length === 1) {
      pts = [{ ...pts[0], label: 'Start' }, pts[0]];
    }

    return {
      points: pts,
      baselineNw: pts[0]?.nw ?? wealth.netWorthCents,
      tag: timeframe === 'ALL' ? 'All Time' : timeframe,
      hasData: pts.length > 0,
    };
  }, [timeframe, selectedYear, currentYear, allDailyPoints, monthEndPoints, wealth.netWorthCents]);

  // Month-over-Month rows for selectedYear
  const momRows = useMemo<MomRow[]>(() => {
    const yStr = String(selectedYear);
    const inYear = monthEndPoints.filter((m) => m.monthKey.startsWith(`${yStr}-`));
    if (inYear.length === 0) return [];

    // Find latest month-end strictly before selectedYear to serve as Jan (or first month) baseline
    const priorBeforeYear = monthEndPoints.filter((m) => m.monthKey < `${yStr}-01`);
    let prevNw: number | null =
      priorBeforeYear.length > 0 ? priorBeforeYear[priorBeforeYear.length - 1].point.nw : null;

    return inYear.map(({ monthKey: mk, point }) => {
      const mIdx = Number(mk.slice(5, 7)) - 1;
      const delta = prevNw !== null ? point.nw - prevNw : null;
      const pct =
        prevNw !== null && prevNw !== 0 && delta !== null
          ? (delta / Math.abs(prevNw)) * 100
          : null;
      const row: MomRow = {
        monthKey: mk,
        monthIdx: mIdx,
        shortLabel: MONTH_SHORT[mIdx] || mk,
        fullLabel: `${MONTH_SHORT[mIdx] || mk} ${selectedYear}`,
        snapshotId: point.id,
        date: point.date,
        isLiveToday: point.isLiveToday,
        startNw: prevNw,
        endNw: point.nw,
        assets: point.assets,
        liab: point.liab,
        delta,
        pct,
      };
      prevNw = point.nw;
      return row;
    });
  }, [monthEndPoints, selectedYear]);

  // Year-over-Year rows across all years that have at least one snapshot
  const yoyRows = useMemo<YoyRow[]>(() => {
    const byYear = new Map<number, TimelinePoint>();
    for (const p of allDailyPoints) {
      const y = Number(p.date.slice(0, 4));
      byYear.set(y, p);
    }
    const years = Array.from(byYear.keys()).sort((a, b) => a - b);
    let prevNw: number | null = null;
    let prevYr: number | null = null;

    return years.map((yr) => {
      const pt = byYear.get(yr)!;
      const delta = prevNw !== null ? pt.nw - prevNw : null;
      const pct =
        prevNw !== null && prevNw !== 0 && delta !== null
          ? (delta / Math.abs(prevNw)) * 100
          : null;
      const row: YoyRow = {
        year: yr,
        date: pt.date,
        startNw: prevNw,
        priorYear: prevYr,
        endNw: pt.nw,
        assets: pt.assets,
        liab: pt.liab,
        delta,
        pct,
      };
      prevNw = pt.nw;
      prevYr = yr;
      return row;
    });
  }, [allDailyPoints]);

  // Derived Growth KPIs
  const latestMom = momRows.length > 0 ? momRows[momRows.length - 1] : null;
  const momWithDeltas = momRows.filter((r) => r.delta !== null);
  const upMonths = momWithDeltas.filter((r) => (r.delta || 0) >= 0).length;
  const downMonths = momWithDeltas.length - upMonths;

  const yearStartBaseline =
    momRows.length > 0 ? (momRows[0].startNw ?? momRows[0].endNw) : null;
  const yearEndNw = latestMom ? latestMom.endNw : null;
  const yearCumDelta =
    yearStartBaseline !== null && yearEndNw !== null ? yearEndNw - yearStartBaseline : null;
  const yearCumPct =
    yearStartBaseline !== null && yearStartBaseline !== 0 && yearCumDelta !== null
      ? (yearCumDelta / Math.abs(yearStartBaseline)) * 100
      : null;
  const avgMonthlyDelta =
    momWithDeltas.length > 0
      ? momWithDeltas.reduce((s, r) => s + (r.delta || 0), 0) / momWithDeltas.length
      : null;

  // YoY KPI for selectedYear (or latest tracked year with a YoY delta)
  const selectedYoyRow =
    yoyRows.find((r) => r.year === selectedYear && r.delta !== null) ||
    [...yoyRows].reverse().find((r) => r.delta !== null) ||
    null;

  const cagrPct = useMemo(() => {
    if (yoyRows.length < 2) return null;
    const first = yoyRows[0];
    const last = yoyRows[yoyRows.length - 1];
    const spanYears = last.year - first.year;
    if (spanYears <= 0 || first.endNw <= 0 || last.endNw <= 0) return null;
    return (Math.pow(last.endNw / first.endNw, 1 / spanYears) - 1) * 100;
  }, [yoyRows]);

  // Hero Headline Metrics
  const displayLatest =
    heroSeries.hasData && heroSeries.points.length > 0
      ? heroSeries.points[heroSeries.points.length - 1]
      : {
          nw: wealth.netWorthCents,
          assets: wealth.assetsCents,
          liab: wealth.liabilitiesCents,
          label: 'Today',
          fullLabel: 'Today',
          date: todayStr,
        };
  const deltaCents =
    heroSeries.hasData && heroSeries.baselineNw !== null
      ? displayLatest.nw - heroSeries.baselineNw
      : 0;
  const deltaPct =
    heroSeries.hasData && heroSeries.baselineNw !== null && heroSeries.baselineNw !== 0
      ? ((deltaCents / Math.abs(heroSeries.baselineNw)) * 100).toFixed(1)
      : '0.0';

  const hovered =
    hoverIdx !== null && heroSeries.points[hoverIdx] ? heroSeries.points[hoverIdx] : null;

  const cashPct =
    wealth.assetsCents > 0 ? Math.round((wealth.cashCents / wealth.assetsCents) * 100) : 0;
  const invPct =
    wealth.assetsCents > 0 ? Math.round((wealth.investmentsCents / wealth.assetsCents) * 100) : 0;

  const targets = budget?.targets || DEFAULT_BUDGET_TARGETS_CENTS;
  const watchlist = useMemo(() => {
    return Object.entries(targets)
      .filter(([, target]) => target > 0)
      .map(([slug, target]) => {
        const spent = cashFlow.spendByCategory[slug] || 0;
        const pct = Math.round((spent / target) * 100);
        return {
          slug,
          name: categoryMap.get(slug)?.name || slug,
          target,
          spent,
          pct,
        };
      })
      .sort((a, b) => b.pct - a.pct)
      .slice(0, 4);
  }, [targets, cashFlow.spendByCategory, categoryMap]);

  const unreviewed = useMemo(
    () =>
      transactions
        .filter((t) => !t.reviewed)
        .sort((a, b) => b.date.localeCompare(a.date)),
    [transactions]
  );

  // Hero SVG geometry
  const W = 740;
  const H = 205;
  const padL = 64;
  const padR = 22;
  const padT = 18;
  const padB = 30;
  const heroVals = heroSeries.points.map((p) => p.nw);
  const rawMin = heroVals.length > 0 ? Math.min(...heroVals) : 0;
  const rawMax = heroVals.length > 0 ? Math.max(...heroVals) : 100000;
  const vPad = Math.max((rawMax - rawMin) * 0.14, 100000);
  const minV = rawMin - vPad * 0.45;
  const maxV = rawMax + vPad * 0.45;
  const spanV = maxV - minV || 1;
  const xFor = (i: number) =>
    padL + (i / Math.max(heroSeries.points.length - 1, 1)) * (W - padL - padR);
  const yFor = (v: number) => padT + (1 - (v - minV) / spanV) * (H - padT - padB);

  const chartPts = heroSeries.points.map((p, i) => ({ ...p, x: xFor(i), y: yFor(p.nw) }));
  const linePath = chartPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    chartPts.length > 0
      ? `${linePath} L ${chartPts[chartPts.length - 1].x.toFixed(1)} ${H - padB} L ${chartPts[0].x.toFixed(1)} ${H - padB} Z`
      : '';
  const gridTicks = [0, 0.5, 1].map((t) => {
    const val = minV + t * spanV;
    return { val, y: yFor(val) };
  });

  // Thin x-axis labels if > 12 points
  const labelStep = Math.max(1, Math.ceil(chartPts.length / 10));

  function openSnapshotModal(prefillMonth?: string, assetsCents?: number, liabsCents?: number) {
    const defaultM =
      prefillMonth ||
      (selectedYear < currentYear ? `${selectedYear}-12` : `${currentYear - 1}-12`);
    setSnapMonth(defaultM);
    setSnapAssets(
      assetsCents !== undefined
        ? String(Math.round(assetsCents / 100))
        : String(Math.round(wealth.assetsCents / 100))
    );
    setSnapLiabs(
      liabsCents !== undefined
        ? String(Math.round(liabsCents / 100))
        : String(Math.round(wealth.liabilitiesCents / 100))
    );
    setShowSnapModal(true);
  }

  async function handleSaveSnapshot(e: React.FormEvent) {
    e.preventDefault();
    if (!onSaveHistoricalSnapshot || !snapMonth) return;
    setSavingSnap(true);
    try {
      const targetDate = monthEndDate(snapMonth, todayStr);
      await onSaveHistoricalSnapshot({
        date: targetDate,
        assetsDollars: Math.max(0, Number(snapAssets) || 0),
        liabilitiesDollars: Math.max(0, Number(snapLiabs) || 0),
      });
      setShowSnapModal(false);
    } finally {
      setSavingSnap(false);
    }
  }

  const computedPreviewNwCents = Math.round(
    ((Math.max(0, Number(snapAssets) || 0) - Math.max(0, Number(snapLiabs) || 0)) * 100)
  );

  // Growth chart rendering helper
  const GW = 740;
  const GH = 215;
  const gPadL = 64;
  const gPadR = 20;
  const gPadT = 26;
  const gPadB = 30;

  return (
    <div className="space-y-5">
      {/* ================================================================= */}
      {/* 1. HERO NET WORTH CARD WITH ROLLING RANGE + CALENDAR YEAR SELECT  */}
      {/* ================================================================= */}
      <section className="surface-card border rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-medium text-muted uppercase tracking-wide">
              {timeframe === 'year' && selectedYear !== currentYear
                ? `${selectedYear} Ending Net Worth`
                : 'Total Net Worth'}
            </div>
            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="text-3xl sm:text-4xl font-bold tabular-nums tracking-tight">
                {heroSeries.hasData ? formatCents(displayLatest.nw, false) : '—'}
              </h1>
              {heroSeries.hasData && (
                <span
                  className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                    deltaCents >= 0 ? 'soft-success' : 'soft-error'
                  }`}
                >
                  {deltaCents >= 0 ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : (
                    <TrendingDown className="w-3.5 h-3.5" />
                  )}
                  {formatSignedCents(deltaCents, false)} ({deltaCents >= 0 ? '+' : ''}
                  {deltaPct}%) · {heroSeries.tag}
                </span>
              )}
            </div>
            <div className="text-xs text-muted tabular-nums">
              {hovered ? (
                <span>
                  <strong className="text-fg">{hovered.fullLabel}:</strong> Net Worth{' '}
                  {formatCents(hovered.nw, false)} · Assets {formatCents(hovered.assets, false)} ·
                  Liabilities {formatCents(hovered.liab, false)}
                </span>
              ) : heroSeries.hasData ? (
                <span>
                  Assets {formatCents(displayLatest.assets, false)} − Liabilities{' '}
                  {formatCents(displayLatest.liab, false)} · Hover chart points to inspect
                  snapshots
                </span>
              ) : (
                <span>No net worth snapshots recorded for {selectedYear} yet.</span>
              )}
            </div>
          </div>

          {/* Top-Right Timeframe Bar: Rolling Pills + Year Dropdown */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-lg surface-bg border border-theme">
              {(['1M', '3M', '6M', '1Y', 'ALL'] as RollingRangeKey[]).map((r) => (
                <button
                  key={r}
                  onClick={() => {
                    setTimeframe(r);
                    setHoverIdx(null);
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                    timeframe === r
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                      : 'text-muted hover:text-fg'
                  }`}
                >
                  {r === 'ALL' ? 'All' : r}
                </button>
              ))}
            </div>

            <div
              className={`relative inline-flex items-center rounded-lg border transition ${
                timeframe === 'year'
                  ? 'bg-[var(--primary)] border-[var(--primary)] text-[var(--primary-fg)]'
                  : 'surface-bg border-theme text-fg hover:border-[var(--primary)]'
              }`}
            >
              <select
                aria-label="Select calendar year"
                value={timeframe === 'year' ? String(selectedYear) : ''}
                onChange={(e) => {
                  const y = Number(e.target.value);
                  if (!y) return;
                  setSelectedYear(y);
                  setTimeframe('year');
                  setHoverIdx(null);
                  setGrowthHoverIdx(null);
                }}
                className="appearance-none bg-transparent pl-3 pr-7 py-1.5 text-xs font-semibold cursor-pointer focus:outline-none tabular-nums"
              >
                <option value="">Year</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y === currentYear ? `${y} (Current)` : String(y)}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 pointer-events-none absolute right-2" />
            </div>
          </div>
        </div>

        {/* Hero Net Worth Area Chart (or Empty State for Historical Year) */}
        {heroSeries.hasData ? (
          <div className="w-full overflow-x-auto">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="w-full min-w-[460px] h-auto select-none"
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                <linearGradient id="sampatNwGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              {gridTicks.map((g, i) => (
                <g key={i}>
                  <line
                    x1={padL}
                    y1={g.y}
                    x2={W - padR}
                    y2={g.y}
                    stroke="var(--border)"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={padL - 8}
                    y={g.y + 4}
                    textAnchor="end"
                    fontSize="12"
                    fill="var(--muted)"
                  >
                    {fmtCompactDollars(g.val)}
                  </text>
                </g>
              ))}
              <path d={areaPath} fill="url(#sampatNwGrad)" />
              <path
                d={linePath}
                fill="none"
                stroke="var(--primary)"
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {chartPts.map((p, idx) => {
                const showLabel =
                  idx === 0 || idx === chartPts.length - 1 || idx % labelStep === 0;
                const showDot = chartPts.length <= 16 || hoverIdx === idx || idx === chartPts.length - 1;
                return (
                  <g
                    key={`${p.date}-${idx}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoverIdx(idx)}
                  >
                    {showLabel && (
                      <text
                        x={p.x}
                        y={H - 8}
                        textAnchor="middle"
                        fontSize="12"
                        fill={hoverIdx === idx ? 'var(--fg)' : 'var(--muted)'}
                      >
                        {p.label}
                      </text>
                    )}
                    {hoverIdx === idx && (
                      <line
                        x1={p.x}
                        y1={padT}
                        x2={p.x}
                        y2={H - padB}
                        stroke="var(--primary)"
                        strokeDasharray="2 3"
                        strokeOpacity="0.5"
                      />
                    )}
                    <circle cx={p.x} cy={p.y} r="14" fill="transparent" />
                    {showDot && (
                      <circle
                        cx={p.x}
                        cy={p.y}
                        r={hoverIdx === idx ? '6' : '4.2'}
                        fill="var(--card)"
                        stroke="var(--primary)"
                        strokeWidth="2.5"
                      />
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        ) : (
          <div className="py-10 px-4 text-center rounded-xl surface-bg border border-theme space-y-2.5">
            <Calendar className="w-6 h-6 text-muted mx-auto" />
            <div className="text-sm font-semibold">No snapshots recorded for {selectedYear}</div>
            <p className="text-xs text-muted max-w-md mx-auto">
              Sampat tracks daily snapshots automatically from the day you connect accounts. Add
              a past month-end or year-end snapshot for {selectedYear} to view its chart and
              year-over-year growth.
            </p>
            {canEdit && onSaveHistoricalSnapshot && (
              <button
                onClick={() => openSnapshotModal(`${selectedYear}-12`)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Log {selectedYear} Snapshot
              </button>
            )}
          </div>
        )}

        {/* Current Asset / Liability Breakdown Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-theme">
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">Cash ({cashPct}%)</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--chart-2)]" />
            </div>
            <div className="text-lg font-semibold tabular-nums">
              {formatCents(wealth.cashCents, false)}
            </div>
            <div className="text-xs text-muted">Checking &amp; savings</div>
          </div>
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">Investments ({invPct}%)</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--chart-1)]" />
            </div>
            <div className="text-lg font-semibold tabular-nums">
              {formatCents(wealth.investmentsCents, false)}
            </div>
            <div className="text-xs text-muted">401(k), IRA &amp; brokerage totals</div>
          </div>
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">Total Liabilities</span>
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--error)]" />
            </div>
            <div className="text-lg font-semibold tabular-nums">
              {formatCents(wealth.liabilitiesCents, false)}
            </div>
            <div className="text-xs text-muted">
              Cards {formatCents(wealth.creditCents, false)} · Loans{' '}
              {formatCents(wealth.loansCents, false)}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* 2. OVERALL WEALTH GROWTH (MONTH-OVER-MONTH & YEAR-OVER-YEAR)      */}
      {/* ================================================================= */}
      <section className="surface-card border rounded-2xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Overall Wealth Growth</h2>
            <p className="text-xs text-muted">
              {growthTab === 'mom'
                ? `Month-over-month net worth change across ${selectedYear} · synced with the top-right Year selector`
                : 'Year-over-year ending net worth & annual growth across all tracked years'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 rounded-lg surface-bg border border-theme">
              <button
                onClick={() => {
                  setGrowthTab('mom');
                  setGrowthHoverIdx(null);
                }}
                className={`px-3 py-1 rounded-md text-xs cursor-pointer transition ${
                  growthTab === 'mom'
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                    : 'text-muted hover:text-fg font-medium'
                }`}
              >
                Month-over-Month ({selectedYear})
              </button>
              <button
                onClick={() => {
                  setGrowthTab('yoy');
                  setGrowthHoverIdx(null);
                }}
                className={`px-3 py-1 rounded-md text-xs cursor-pointer transition ${
                  growthTab === 'yoy'
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                    : 'text-muted hover:text-fg font-medium'
                }`}
              >
                Year-over-Year
              </button>
            </div>

            {onOpenMonthlySummary && (
              <button
                onClick={() => onOpenMonthlySummary('preview')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
                title="View monthly wealth summary & email settings"
              >
                <Mail className="w-3.5 h-3.5 text-[var(--primary)]" />
                Monthly Summary
              </button>
            )}

            {canEdit && onSaveHistoricalSnapshot && (
              <button
                onClick={() => openSnapshotModal()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
                title="Add a past month-end or year-end net worth snapshot"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--primary)]" />
                Log Past Snapshot
              </button>
            )}
          </div>
        </div>

        {/* 3 Growth KPI Callouts */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* KPI 1: Latest MoM */}
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="text-xs text-muted">Latest Month-over-Month ({selectedYear})</div>
            {latestMom && latestMom.delta !== null ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span
                    className={`text-lg font-bold tabular-nums ${
                      latestMom.delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                    }`}
                  >
                    {formatSignedCents(latestMom.delta, false)}
                  </span>
                  {latestMom.pct !== null && (
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums ${
                        latestMom.delta >= 0 ? 'soft-success' : 'soft-error'
                      }`}
                    >
                      {fmtSignedPct(latestMom.pct)}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted">
                  {latestMom.fullLabel} vs prior month
                </div>
              </>
            ) : (
              <>
                <div className="text-lg font-bold tabular-nums text-muted">—</div>
                <div className="text-xs text-muted">
                  {latestMom
                    ? `Baseline recorded in ${latestMom.fullLabel}`
                    : `No ${selectedYear} monthly snapshots yet`}
                </div>
              </>
            )}
          </div>

          {/* KPI 2: Selected Year Cumulative Growth */}
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="text-xs text-muted">
              {selectedYear} {selectedYear === currentYear ? 'YTD Growth' : 'Full-Year Growth'}
            </div>
            {yearCumDelta !== null && momWithDeltas.length > 0 ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span
                    className={`text-lg font-bold tabular-nums ${
                      yearCumDelta >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                    }`}
                  >
                    {formatSignedCents(yearCumDelta, false)}
                  </span>
                  {yearCumPct !== null && (
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums ${
                        yearCumDelta >= 0 ? 'soft-success' : 'soft-error'
                      }`}
                    >
                      {fmtSignedPct(yearCumPct)}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted tabular-nums">
                  {avgMonthlyDelta !== null
                    ? `Avg ${formatSignedCents(Math.round(avgMonthlyDelta), false)}/mo · ${upMonths} up, ${downMonths} down`
                    : `${momRows.length} month tracked`}
                </div>
              </>
            ) : (
              <>
                <div className="text-lg font-bold tabular-nums text-muted">—</div>
                <div className="text-xs text-muted">
                  Log a prior month or Dec {selectedYear - 1} snapshot to compare
                </div>
              </>
            )}
          </div>

          {/* KPI 3: Year-over-Year */}
          <div className="p-3.5 rounded-xl surface-bg border border-theme space-y-1">
            <div className="text-xs text-muted">
              {selectedYoyRow && selectedYoyRow.priorYear
                ? `Year-over-Year (${selectedYoyRow.priorYear} → ${selectedYoyRow.year})`
                : `Year-over-Year (${currentYear - 1} → ${currentYear})`}
            </div>
            {selectedYoyRow && selectedYoyRow.delta !== null ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span
                    className={`text-lg font-bold tabular-nums ${
                      selectedYoyRow.delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                    }`}
                  >
                    {formatSignedCents(selectedYoyRow.delta, false)}
                  </span>
                  {selectedYoyRow.pct !== null && (
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums ${
                        selectedYoyRow.delta >= 0 ? 'soft-success' : 'soft-error'
                      }`}
                    >
                      {fmtSignedPct(selectedYoyRow.pct)}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted tabular-nums">
                  {selectedYoyRow.startNw !== null
                    ? `${formatCents(selectedYoyRow.startNw, false)} → ${formatCents(selectedYoyRow.endNw, false)}`
                    : ''}
                  {cagrPct !== null && yoyRows.length >= 3
                    ? ` · ${yoyRows.length - 1}Y CAGR ${fmtSignedPct(cagrPct)}`
                    : ''}
                </div>
              </>
            ) : (
              <>
                <div className="text-lg font-bold tabular-nums text-muted">—</div>
                <div className="text-xs text-muted">
                  Add a Dec {currentYear - 1} snapshot to unlock YoY growth
                </div>
              </>
            )}
          </div>
        </div>

        {/* Month-over-Month Tab Content */}
        {growthTab === 'mom' && (
          <>
            {momRows.length === 0 ? (
              <div className="py-8 px-4 text-center rounded-xl surface-bg border border-theme space-y-2 text-xs text-muted">
                <div>No monthly snapshots exist for {selectedYear} yet.</div>
                {canEdit && onSaveHistoricalSnapshot && (
                  <button
                    onClick={() => openSnapshotModal(`${selectedYear}-12`)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium soft-primary cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Log {selectedYear} Month-End Snapshot
                  </button>
                )}
              </div>
            ) : (
              <>
                {momWithDeltas.length > 0 && (() => {
                  const deltas = momWithDeltas.map((r) => r.delta || 0);
                  const maxPos = Math.max(...deltas, 100000);
                  const minNeg = Math.min(...deltas, 0);
                  const maxB = maxPos * 1.18;
                  const minB = minNeg < 0 ? minNeg * 1.25 : 0;
                  const gSpan = maxB - minB || 1;
                  const gyFor = (v: number) =>
                    gPadT + (1 - (v - minB) / gSpan) * (GH - gPadT - gPadB);
                  const zeroY = gyFor(0);
                  const slotW = (GW - gPadL - gPadR) / momRows.length;
                  const barW = Math.min(36, Math.max(16, slotW * 0.56));
                  const hoveredRow =
                    growthHoverIdx !== null && momRows[growthHoverIdx]
                      ? momRows[growthHoverIdx]
                      : null;

                  return (
                    <div className="space-y-2.5">
                      <div className="text-xs text-muted tabular-nums">
                        {hoveredRow ? (
                          <span>
                            <strong className="text-fg">{hoveredRow.fullLabel}:</strong>{' '}
                            {hoveredRow.startNw !== null
                              ? `${formatCents(hoveredRow.startNw, false)} → ${formatCents(hoveredRow.endNw, false)}`
                              : formatCents(hoveredRow.endNw, false)}
                            {hoveredRow.delta !== null && (
                              <strong
                                className={`ml-1.5 ${
                                  hoveredRow.delta >= 0
                                    ? 'text-[var(--success)]'
                                    : 'text-[var(--error)]'
                                }`}
                              >
                                ({formatSignedCents(hoveredRow.delta, false)}
                                {hoveredRow.pct !== null ? ` / ${fmtSignedPct(hoveredRow.pct)}` : ''})
                              </strong>
                            )}
                          </span>
                        ) : (
                          `Hover any monthly bar to inspect start/end net worth and MoM change for ${selectedYear}.`
                        )}
                      </div>

                      <div className="w-full overflow-x-auto">
                        <svg
                          viewBox={`0 0 ${GW} ${GH}`}
                          className="w-full min-w-[440px] h-auto select-none"
                          onMouseLeave={() => setGrowthHoverIdx(null)}
                        >
                          {[minB, 0, maxB].map((val, i) => {
                            const y = gyFor(val);
                            return (
                              <g key={i}>
                                <line
                                  x1={gPadL}
                                  y1={y}
                                  x2={GW - gPadR}
                                  y2={y}
                                  stroke="var(--border)"
                                  strokeDasharray={val === 0 ? undefined : '3 3'}
                                  strokeWidth={val === 0 ? 1.4 : 1}
                                />
                                <text
                                  x={gPadL - 8}
                                  y={y + 4}
                                  textAnchor="end"
                                  fontSize="12"
                                  fill="var(--muted)"
                                >
                                  {val === 0 ? '$0' : fmtCompactDollars(val)}
                                </text>
                              </g>
                            );
                          })}
                          {momRows.map((r, idx) => {
                            const cx = gPadL + slotW * idx + slotW / 2;
                            const isHov = growthHoverIdx === idx;
                            const delta = r.delta ?? 0;
                            const hasDelta = r.delta !== null;
                            const top = delta >= 0 ? gyFor(delta) : zeroY;
                            const barH = hasDelta ? Math.max(4, Math.abs(gyFor(delta) - zeroY)) : 3;
                            const fill = !hasDelta
                              ? 'var(--muted)'
                              : delta >= 0
                                ? 'var(--success)'
                                : 'var(--error)';

                            return (
                              <g
                                key={r.monthKey}
                                className="cursor-pointer"
                                onMouseEnter={() => setGrowthHoverIdx(idx)}
                              >
                                <rect
                                  x={cx - slotW / 2}
                                  y={gPadT}
                                  width={slotW}
                                  height={GH - gPadT - gPadB}
                                  rx="6"
                                  fill={
                                    isHov
                                      ? 'color-mix(in srgb, var(--primary) 8%, transparent)'
                                      : 'transparent'
                                  }
                                />
                                <rect
                                  x={cx - barW / 2}
                                  y={hasDelta ? top : zeroY - 1.5}
                                  width={barW}
                                  height={barH}
                                  rx="5"
                                  fill={fill}
                                  fillOpacity={isHov ? 1 : 0.85}
                                />
                                {hasDelta && r.pct !== null && (
                                  <text
                                    x={cx}
                                    y={delta >= 0 ? top - 6 : top + barH + 14}
                                    textAnchor="middle"
                                    fontSize="11"
                                    fontWeight="600"
                                    fill={fill}
                                  >
                                    {fmtSignedPct(r.pct)}
                                  </text>
                                )}
                                <text
                                  x={cx}
                                  y={GH - 8}
                                  textAnchor="middle"
                                  fontSize="12"
                                  fill={isHov ? 'var(--fg)' : 'var(--muted)'}
                                  fontWeight={isHov ? '600' : '400'}
                                >
                                  {r.shortLabel}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                    </div>
                  );
                })()}

                {/* Month-by-Month Ledger Table */}
                <div className="border border-theme rounded-xl overflow-hidden surface-bg">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="border-b border-theme text-muted surface-card">
                        <tr>
                          <th className="px-3.5 py-2.5 font-medium">Month</th>
                          <th className="px-3.5 py-2.5 font-medium text-right">Ending Net Worth</th>
                          <th className="px-3.5 py-2.5 font-medium text-right">MoM Change ($)</th>
                          <th className="px-3.5 py-2.5 font-medium text-right">MoM Growth (%)</th>
                          {canEdit && onSaveHistoricalSnapshot && (
                            <th className="px-3.5 py-2.5 font-medium text-right">Actions</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)] tabular-nums">
                        {[...momRows].reverse().map((r) => (
                          <tr key={r.monthKey} className="hover:bg-[var(--card)] transition">
                            <td className="px-3.5 py-2.5 font-medium">
                              {r.fullLabel}
                              {r.isLiveToday && (
                                <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded soft-primary">
                                  Live
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-semibold">
                              {formatCents(r.endNw, false)}
                            </td>
                            <td
                              className={`px-3.5 py-2.5 text-right font-semibold ${
                                r.delta === null
                                  ? 'text-muted'
                                  : r.delta >= 0
                                    ? 'text-[var(--success)]'
                                    : 'text-[var(--error)]'
                              }`}
                            >
                              {r.delta !== null ? formatSignedCents(r.delta, false) : 'Baseline'}
                            </td>
                            <td className="px-3.5 py-2.5 text-right">
                              {r.pct !== null && r.delta !== null ? (
                                <span
                                  className={`inline-block px-2 py-0.5 rounded-full font-semibold ${
                                    r.delta >= 0 ? 'soft-success' : 'soft-error'
                                  }`}
                                >
                                  {fmtSignedPct(r.pct)}
                                </span>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            {canEdit && onSaveHistoricalSnapshot && (
                              <td className="px-3.5 py-2.5 text-right">
                                {!r.isLiveToday ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      onClick={() =>
                                        openSnapshotModal(r.monthKey, r.assets, r.liab)
                                      }
                                      title={`Edit ${r.fullLabel} snapshot`}
                                      className="p-1 rounded text-muted hover:text-fg cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    {r.snapshotId && onDeleteHistoricalSnapshot && (
                                      <button
                                        onClick={() => onDeleteHistoricalSnapshot(r.snapshotId!)}
                                        title={`Delete ${r.fullLabel} snapshot`}
                                        className="p-1 rounded text-muted hover:text-[var(--error)] cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-muted text-[11px]">Auto</span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {/* Year-over-Year Tab Content */}
        {growthTab === 'yoy' && (() => {
          const maxNw = Math.max(...yoyRows.map((r) => Math.max(0, r.endNw)), 100000) * 1.18;
          const gyFor = (v: number) =>
            gPadT + (1 - Math.max(0, v) / maxNw) * (GH - gPadT - gPadB);
          const slotW = (GW - gPadL - gPadR) / Math.max(yoyRows.length, 1);
          const barW = Math.min(72, Math.max(28, slotW * 0.42));
          const hoveredYoy =
            growthHoverIdx !== null && yoyRows[growthHoverIdx] ? yoyRows[growthHoverIdx] : null;

          return (
            <div className="space-y-3">
              <div className="text-xs text-muted tabular-nums">
                {hoveredYoy ? (
                  <span>
                    <strong className="text-fg">{hoveredYoy.year}:</strong> Ended at{' '}
                    {formatCents(hoveredYoy.endNw, false)}
                    {hoveredYoy.delta !== null && (
                      <strong
                        className={`ml-1.5 ${
                          hoveredYoy.delta >= 0
                            ? 'text-[var(--success)]'
                            : 'text-[var(--error)]'
                        }`}
                      >
                        ({formatSignedCents(hoveredYoy.delta, false)}
                        {hoveredYoy.pct !== null ? ` / ${fmtSignedPct(hoveredYoy.pct)} YoY` : ''})
                      </strong>
                    )}{' '}
                    · Click to view {hoveredYoy.year} monthly breakdown
                  </span>
                ) : yoyRows.length > 1 ? (
                  `Comparing ending net worth across ${yoyRows[0].year}–${yoyRows[yoyRows.length - 1].year}. Click any year bar or row to inspect its monthly breakdown.`
                ) : (
                  `Currently tracking ${yoyRows[0]?.year || currentYear}. Click "+ Log Past Snapshot" to add Dec ${currentYear - 1} or earlier year-end totals for YoY comparisons.`
                )}
              </div>

              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${GW} ${GH}`}
                  className="w-full min-w-[440px] h-auto select-none"
                  onMouseLeave={() => setGrowthHoverIdx(null)}
                >
                  {[0, maxNw * 0.5, maxNw].map((val, i) => {
                    const y = gyFor(val);
                    return (
                      <g key={i}>
                        <line
                          x1={gPadL}
                          y1={y}
                          x2={GW - gPadR}
                          y2={y}
                          stroke="var(--border)"
                          strokeDasharray={val === 0 ? undefined : '3 3'}
                        />
                        <text
                          x={gPadL - 8}
                          y={y + 4}
                          textAnchor="end"
                          fontSize="12"
                          fill="var(--muted)"
                        >
                          {fmtCompactDollars(val)}
                        </text>
                      </g>
                    );
                  })}
                  {yoyRows.map((r, idx) => {
                    const cx = gPadL + slotW * idx + slotW / 2;
                    const top = gyFor(r.endNw);
                    const barH = Math.max(4, GH - gPadB - top);
                    const isHov = growthHoverIdx === idx;
                    const isSel = r.year === selectedYear;
                    return (
                      <g
                        key={r.year}
                        className="cursor-pointer"
                        onMouseEnter={() => setGrowthHoverIdx(idx)}
                        onClick={() => {
                          setSelectedYear(r.year);
                          setTimeframe('year');
                          setGrowthTab('mom');
                          setGrowthHoverIdx(null);
                          setHoverIdx(null);
                        }}
                      >
                        <rect
                          x={cx - slotW / 2 + 6}
                          y={gPadT}
                          width={Math.max(10, slotW - 12)}
                          height={GH - gPadT - gPadB}
                          rx="8"
                          fill={
                            isHov
                              ? 'color-mix(in srgb, var(--primary) 8%, transparent)'
                              : 'transparent'
                          }
                        />
                        <rect
                          x={cx - barW / 2}
                          y={top}
                          width={barW}
                          height={barH}
                          rx="8"
                          fill={isSel ? 'var(--primary)' : 'var(--chart-1)'}
                          fillOpacity={isHov || isSel ? 1 : 0.72}
                        />
                        <text
                          x={cx}
                          y={top - 8}
                          textAnchor="middle"
                          fontSize="12"
                          fontWeight="600"
                          fill={
                            r.delta === null
                              ? 'var(--muted)'
                              : r.delta >= 0
                                ? 'var(--success)'
                                : 'var(--error)'
                          }
                        >
                          {r.pct !== null
                            ? `${fmtSignedPct(r.pct)} YoY`
                            : fmtCompactDollars(r.endNw)}
                        </text>
                        <text
                          x={cx}
                          y={GH - 8}
                          textAnchor="middle"
                          fontSize="12"
                          fontWeight={isSel ? '700' : '500'}
                          fill={isSel ? 'var(--primary)' : 'var(--muted)'}
                        >
                          {r.year}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              <div className="border border-theme rounded-xl overflow-hidden surface-bg">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="border-b border-theme text-muted surface-card">
                      <tr>
                        <th className="px-3.5 py-2.5 font-medium">Year</th>
                        <th className="px-3.5 py-2.5 font-medium text-right">Year-End Net Worth</th>
                        <th className="px-3.5 py-2.5 font-medium text-right">Assets</th>
                        <th className="px-3.5 py-2.5 font-medium text-right">Liabilities</th>
                        <th className="px-3.5 py-2.5 font-medium text-right">YoY Change ($)</th>
                        <th className="px-3.5 py-2.5 font-medium text-right">YoY Growth (%)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)] tabular-nums">
                      {[...yoyRows].reverse().map((r) => (
                        <tr
                          key={r.year}
                          onClick={() => {
                            setSelectedYear(r.year);
                            setTimeframe('year');
                            setGrowthTab('mom');
                            setGrowthHoverIdx(null);
                            setHoverIdx(null);
                          }}
                          className={`hover:bg-[var(--card)] cursor-pointer transition ${
                            r.year === selectedYear ? 'soft-primary' : ''
                          }`}
                        >
                          <td className="px-3.5 py-2.5 font-semibold">
                            {r.year}
                            {r.year === currentYear && (
                              <span className="ml-1.5 text-[11px] font-normal text-muted">
                                (Current)
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-semibold">
                            {formatCents(r.endNw, false)}
                          </td>
                          <td className="px-3.5 py-2.5 text-right text-muted">
                            {formatCents(r.assets, false)}
                          </td>
                          <td className="px-3.5 py-2.5 text-right text-muted">
                            {formatCents(r.liab, false)}
                          </td>
                          <td
                            className={`px-3.5 py-2.5 text-right font-semibold ${
                              r.delta === null
                                ? 'text-muted'
                                : r.delta >= 0
                                  ? 'text-[var(--success)]'
                                  : 'text-[var(--error)]'
                            }`}
                          >
                            {r.delta !== null ? formatSignedCents(r.delta, false) : 'Baseline'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right">
                            {r.pct !== null && r.delta !== null ? (
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full font-semibold ${
                                  r.delta >= 0 ? 'soft-success' : 'soft-error'
                                }`}
                              >
                                {fmtSignedPct(r.pct)}
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          );
        })()}
      </section>

      {/* ================================================================= */}
      {/* 3. CASH FLOW & NEEDS REVIEW GRID                                  */}
      {/* ================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="surface-card border rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold">{formatMonthLabel(monthKey)} Cash Flow</h2>
              <p className="text-xs text-muted">
                Transfers ({formatCents(cashFlow.transferCents, false)}) excluded from spend
              </p>
            </div>
            <span
              className={`text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                cashFlow.savingsRate >= 20 ? 'soft-success' : 'soft-warning'
              }`}
            >
              {cashFlow.savingsRate}% saved
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-xl surface-bg border border-theme">
              <div className="text-xs text-muted">Income</div>
              <div className="text-base font-bold tabular-nums text-[var(--success)] mt-0.5">
                {formatCents(cashFlow.incomeCents, false)}
              </div>
            </div>
            <div className="p-3 rounded-xl surface-bg border border-theme">
              <div className="text-xs text-muted">Spending</div>
              <div className="text-base font-bold tabular-nums mt-0.5">
                {formatCents(cashFlow.expenseCents, false)}
              </div>
            </div>
            <div className="p-3 rounded-xl surface-bg border border-theme">
              <div className="text-xs text-muted">Net Saved</div>
              <div
                className={`text-base font-bold tabular-nums mt-0.5 ${
                  cashFlow.netCents >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                }`}
              >
                {formatSignedCents(cashFlow.netCents, false)}
              </div>
            </div>
          </div>

          <div className="pt-2 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-muted">Top Budget Watchlist</span>
              <button
                onClick={onOpenBudgets}
                className="inline-flex items-center gap-1 text-[var(--primary)] hover:underline cursor-pointer"
              >
                View budgets <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {watchlist.map((b) => {
              const barColor =
                b.pct > 100
                  ? 'var(--error)'
                  : b.pct >= 85
                    ? 'var(--warning)'
                    : 'var(--primary)';
              return (
                <div key={b.slug} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">{b.name}</span>
                    <span className="tabular-nums text-muted">
                      <strong className="text-fg">{formatCents(b.spent, false)}</strong> /{' '}
                      {formatCents(b.target, false)}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full surface-bg overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${Math.min(b.pct, 100)}%`, backgroundColor: barColor }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="surface-card border rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold">Needs Review ({unreviewed.length})</h2>
              <p className="text-xs text-muted">Quickly categorize &amp; approve recent entries</p>
            </div>
            <button
              onClick={onOpenNeedsReview}
              className="inline-flex items-center gap-1 text-xs text-[var(--primary)] hover:underline cursor-pointer"
            >
              Open ledger <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {unreviewed.length === 0 ? (
            <div className="py-10 text-center space-y-1.5 rounded-xl surface-bg border border-theme">
              <div className="text-sm font-semibold text-[var(--success)]">All caught up</div>
              <div className="text-xs text-muted">
                Every recent transaction is categorized and reviewed.
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)] border border-theme rounded-xl overflow-hidden surface-bg">
              {unreviewed.slice(0, 5).map((tx) => (
                <div
                  key={tx.id}
                  className="p-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm truncate">{tx.merchant}</span>
                      {tx.pending && (
                        <span className="text-xs px-1.5 py-0.5 rounded soft-muted">Pending</span>
                      )}
                    </div>
                    <div className="text-xs text-muted">
                      {tx.date} · {accountMap.get(tx.accountId)?.name || 'Account'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <CategorySelect
                      ariaLabel={`Category for ${tx.merchant}`}
                      value={tx.categoryId}
                      categories={categories}
                      groupedCategories={groupedCategories}
                      canEdit={canEdit}
                      onOpenCategories={onOpenCategories}
                      onChange={(slug) => onUpdateTxCategory(tx, slug)}
                      className="input-theme rounded-lg px-2 py-1 text-xs cursor-pointer"
                    />
                    <span className="text-sm font-semibold tabular-nums w-20 text-right">
                      {formatCents(tx.amountCents)}
                    </span>
                    <button
                      onClick={() => onMarkReviewed(tx)}
                      title="Mark reviewed"
                      className="p-1.5 rounded-lg soft-success hover:opacity-85 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* ================================================================= */}
      {/* 4. LOG / EDIT HISTORICAL SNAPSHOT MODAL                           */}
      {/* ================================================================= */}
      {showSnapModal && canEdit && onSaveHistoricalSnapshot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowSnapModal(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-sm shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-sm">Log Historical Net Worth Snapshot</h3>
                <p className="text-xs text-muted">
                  Record a past month-end or year-end balance (e.g. Dec {currentYear - 1})
                </p>
              </div>
              <button
                onClick={() => setShowSnapModal(false)}
                className="text-muted hover:text-fg cursor-pointer p-1"
                aria-label="Close snapshot modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveSnapshot} className="p-4 space-y-3 text-xs">
              <div>
                <label className="text-muted block mb-1">Month</label>
                <input
                  required
                  type="month"
                  max={todayStr.slice(0, 7)}
                  value={snapMonth}
                  onChange={(e) => setSnapMonth(e.target.value)}
                  className="input-theme w-full rounded-lg px-3 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Total Assets ($)</label>
                  <input
                    required
                    type="number"
                    min="0"
                    step="100"
                    value={snapAssets}
                    onChange={(e) => setSnapAssets(e.target.value)}
                    placeholder="475000"
                    className="input-theme w-full rounded-lg px-3 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-muted block mb-1">Total Liabilities ($)</label>
                  <input
                    required
                    type="number"
                    min="0"
                    step="100"
                    value={snapLiabs}
                    onChange={(e) => setSnapLiabs(e.target.value)}
                    placeholder="45000"
                    className="input-theme w-full rounded-lg px-3 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div className="p-2.5 rounded-lg surface-bg border border-theme flex items-center justify-between">
                <span className="text-muted">Computed Net Worth</span>
                <strong className="text-sm tabular-nums">
                  {formatCents(computedPreviewNwCents, false)}
                </strong>
              </div>
              <div className="pt-1 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSnapModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-theme cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSnap}
                  className="px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {savingSnap ? 'Saving...' : 'Save Snapshot'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
