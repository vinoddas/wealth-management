import nodemailer from 'nodemailer';

const FALLBACK_CATEGORIES = {
  housing: { name: 'Housing', color: '#3b82f6' },
  utilities: { name: 'Utilities', color: '#60a5fa' },
  groceries: { name: 'Groceries', color: '#10b981' },
  dining: { name: 'Dining Out', color: '#34d399' },
  kids: { name: 'Kids', color: '#06b6d4' },
  kids_education: { name: 'Kids Education', color: '#6366f1' },
  transport: { name: 'Transport', color: '#8b5cf6' },
  shopping: { name: 'Shopping', color: '#a78bfa' },
  subscriptions: { name: 'Subscriptions', color: '#f59e0b' },
  health: { name: 'Health & Fitness', color: '#fbbf24' },
  travel: { name: 'Travel', color: '#ec4899' },
  uncategorized: { name: 'Uncategorized', color: '#f97316' },
  salary: { name: 'Salary', color: '#10b981' },
  side_income: { name: 'Side Income', color: '#22c55e' },
  cc_payment: { name: 'Credit Card Payment', color: '#94a3b8' },
  inv_transfer: { name: 'Investment Transfer', color: '#64748b' },
};

const APP_PUBLIC_URL = (process.env.APP_PUBLIC_URL || 'https://sampat.cloud.run').replace(/\/+$/, '');

export function getSmtpConfig(fallbackOwnerEmail = '') {
  const user = (process.env.SMTP_USER || fallbackOwnerEmail || '').trim();
  const pass = (process.env.SMTP_APP_PASSWORD || '').replace(/\s+/g, '');
  return { user, pass, configured: Boolean(user && pass) };
}

export function getPacificDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === 'year')?.value || now.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value || now.getUTCMonth() + 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value || now.getUTCDate());

  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const prevDate = new Date(Date.UTC(year, month - 2, 1));
  const prevMonthKey = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

  return { year, month, day, monthKey, prevMonthKey };
}

export function formatMonthLabel(monthKey) {
  const [y, m] = String(monthKey || '').split('-').map(Number);
  if (!y || !m) return monthKey;
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function fmtUsd(cents) {
  const abs = Math.abs(Math.round(Number(cents || 0))) / 100;
  const str = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  return `${cents < 0 ? '-$' : '$'}${str}`;
}

function fmtSignedUsd(cents) {
  const num = Math.round(Number(cents || 0));
  const abs = Math.abs(num) / 100;
  const str = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  return `${num >= 0 ? '+$' : '-$'}${str}`;
}

function fmtSignedPct(val) {
  const num = Number(val || 0);
  return `${num >= 0 ? '+' : ''}${num.toFixed(1)}%`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const DEFAULT_EMAIL_SECTIONS = {
  wealthGrowth: true,
  assetBreakdown: true,
  cashFlowGap: true,
  topCategories: true,
  needsReview: true,
};

export function normalizeMemberSections(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_EMAIL_SECTIONS };
  }
  return {
    wealthGrowth: raw.wealthGrowth !== undefined ? Boolean(raw.wealthGrowth) : true,
    assetBreakdown: raw.assetBreakdown !== undefined ? Boolean(raw.assetBreakdown) : true,
    cashFlowGap: raw.cashFlowGap !== undefined ? Boolean(raw.cashFlowGap) : true,
    topCategories: raw.topCategories !== undefined ? Boolean(raw.topCategories) : true,
    needsReview: raw.needsReview !== undefined ? Boolean(raw.needsReview) : true,
  };
}

export function normalizeSummaryConfig(raw) {
  const rawDay = Number(raw?.sendDayOfMonth);
  const sendDayOfMonth = Number.isInteger(rawDay) && rawDay >= 1 && rawDay <= 5 ? rawDay : 2;
  const rawPrefs = Array.isArray(raw?.memberPrefs) ? raw.memberPrefs : [];
  const seen = new Set();
  const memberPrefs = [];
  for (const item of rawPrefs) {
    const email = String(item?.email || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    memberPrefs.push({
      email,
      enabled: Boolean(item?.enabled),
      lastSentMonthKey: item?.lastSentMonthKey ? String(item.lastSentMonthKey) : null,
      sections: normalizeMemberSections(item?.sections),
    });
  }
  return { sendDayOfMonth, memberPrefs };
}

export function computeLiveWealthFromDocs(accountDocs) {
  let assetsCents = 0;
  let liabilitiesCents = 0;
  let cashCents = 0;
  let investmentsCents = 0;
  let manualCents = 0;
  let creditCents = 0;
  let loansCents = 0;

  for (const d of accountDocs) {
    const a = d.data();
    if (a.includeInNetWorth === false) continue;
    const bal = Number(a.balanceCents || 0);
    if (a.accountClass === 'asset') {
      assetsCents += bal;
      if (a.group === 'Cash') cashCents += bal;
      else if (a.group === 'Investments') investmentsCents += bal;
      else manualCents += bal;
    } else {
      liabilitiesCents += bal;
      if (a.group === 'Credit Cards') creditCents += bal;
      else loansCents += bal;
    }
  }
  return {
    netWorthCents: assetsCents - liabilitiesCents,
    assetsCents,
    liabilitiesCents,
    cashCents,
    investmentsCents,
    manualCents,
    creditCents,
    loansCents,
  };
}

export async function buildMonthlySummaryData(adminDb, ownerId, requestedMonthKey) {
  const pt = getPacificDateParts();
  const monthKey = /^\d{4}-\d{2}$/.test(String(requestedMonthKey || ''))
    ? String(requestedMonthKey)
    : pt.prevMonthKey;
  const monthLabel = formatMonthLabel(monthKey);
  const [yrNum, moNum] = monthKey.split('-').map(Number);

  const [accSnap, txSnap, catSnap, budgetDoc, snapSnap] = await Promise.all([
    adminDb.collection('accounts').where('ownerId', '==', ownerId).get(),
    adminDb.collection('transactions').where('ownerId', '==', ownerId).get(),
    adminDb.collection('categories').where('ownerId', '==', ownerId).get(),
    adminDb.collection('budgets').doc(`${ownerId}_${monthKey}`).get(),
    adminDb.collection('snapshots').where('ownerId', '==', ownerId).get(),
  ]);

  // 1. Category lookup
  const catMap = new Map();
  for (const [slug, meta] of Object.entries(FALLBACK_CATEGORIES)) {
    catMap.set(slug, { slug, ...meta });
  }
  catSnap.docs.forEach((d) => {
    const c = d.data();
    if (c.slug) {
      catMap.set(c.slug, {
        slug: c.slug,
        name: c.name || c.slug,
        color: c.color || '#3b82f6',
      });
    }
  });

  // 2. Monthly cash flow & top spending categories
  let incomeCents = 0;
  let expenseCents = 0;
  let transferCents = 0;
  let unreviewedCount = 0;
  let transactionCount = 0;
  const spendByCategory = new Map();

  for (const d of txSnap.docs) {
    const t = d.data();
    if (t.monthKey !== monthKey) continue;
    transactionCount++;
    if (!t.reviewed) unreviewedCount++;
    const abs = Math.abs(Number(t.amountCents || 0));
    if (t.type === 'income') {
      incomeCents += abs;
    } else if (t.type === 'expense') {
      expenseCents += abs;
      const slug = t.categoryId || 'uncategorized';
      spendByCategory.set(slug, (spendByCategory.get(slug) || 0) + abs);
    } else {
      transferCents += abs;
    }
  }

  const netGapCents = incomeCents - expenseCents;
  const savingsRate = incomeCents > 0 ? Math.round((netGapCents / incomeCents) * 100) : 0;
  const spendRatioPct =
    incomeCents > 0
      ? Math.round((expenseCents / incomeCents) * 100)
      : expenseCents > 0
        ? 100
        : 0;

  const budgetTargets = budgetDoc.exists ? budgetDoc.data()?.targets || {} : {};
  const topCategories = Array.from(spendByCategory.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([slug, spentCents]) => {
      const meta = catMap.get(slug) || { name: slug, color: '#64748b' };
      const budgetCents = Number(budgetTargets[slug] || 0);
      return {
        slug,
        name: meta.name,
        color: meta.color,
        spentCents,
        budgetCents,
        overBudget: budgetCents > 0 && spentCents > budgetCents,
      };
    });

  // 3. Snapshots & wealth growth (MoM, YTD, YoY)
  const todayStr = `${pt.year}-${String(pt.month).padStart(2, '0')}-${String(pt.day).padStart(2, '0')}`;
  const liveWealth = computeLiveWealthFromDocs(accSnap.docs);

  const byDate = new Map();
  snapSnap.docs.forEach((d) => {
    const s = d.data();
    if (!s.date) return;
    byDate.set(s.date, {
      date: s.date,
      netWorthCents: Number(s.netWorthCents || 0),
      assetsCents: Number(s.assetsCents || 0),
      liabilitiesCents: Number(s.liabilitiesCents || 0),
      cashCents: Number(s.cashCents || 0),
      investmentsCents: Number(s.investmentsCents || 0),
      manualCents: Number(s.manualCents || 0),
      creditCents: Number(s.creditCents || 0),
      loansCents: Number(s.loansCents || 0),
    });
  });

  // Ensure live balance represents Today
  if (accSnap.docs.length > 0 || !byDate.has(todayStr)) {
    byDate.set(todayStr, { date: todayStr, ...liveWealth });
  }

  const sortedDaily = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map();
  for (const ptItem of sortedDaily) {
    byMonth.set(ptItem.date.slice(0, 7), ptItem);
  }

  // Closing snapshot for the requested month (latest snapshot in monthKey, or if none and monthKey is current month, today)
  let endingSnap = byMonth.get(monthKey) || null;
  if (!endingSnap && monthKey === pt.monthKey) {
    endingSnap = { date: todayStr, ...liveWealth };
  }
  if (!endingSnap) {
    // Fallback to latest snapshot on or before monthKey
    const priorAll = sortedDaily.filter((s) => s.date.slice(0, 7) <= monthKey);
    if (priorAll.length > 0) {
      endingSnap = priorAll[priorAll.length - 1];
    }
  }

  // Prior month baseline (latest month-end strictly before monthKey)
  const sortedMonths = Array.from(byMonth.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const priorMonths = sortedMonths.filter(([mk]) => mk < monthKey);
  const prevMonthSnap = priorMonths.length > 0 ? priorMonths[priorMonths.length - 1][1] : null;
  const prevMonthKeyLabel =
    priorMonths.length > 0 ? formatMonthLabel(priorMonths[priorMonths.length - 1][0]) : null;

  // YTD baseline (latest snapshot before Jan 1 of yrNum, else earliest month in yrNum strictly before monthKey)
  const beforeYear = sortedMonths.filter(([mk]) => mk < `${yrNum}-01`);
  const earlierInYear = sortedMonths.filter(
    ([mk]) => mk.startsWith(`${yrNum}-`) && mk < monthKey
  );
  const ytdBaseSnap =
    beforeYear.length > 0
      ? beforeYear[beforeYear.length - 1][1]
      : earlierInYear.length > 0
        ? earlierInYear[0][1]
        : null;

  // YoY baseline (same month last year, or Dec of prior year if exact match missing and month is Dec)
  const sameMonthLastYearKey = `${yrNum - 1}-${String(moNum).padStart(2, '0')}`;
  const yoyBaseSnap = byMonth.get(sameMonthLastYearKey) || null;

  const calcDelta = (current, base) => {
    if (!current || !base) return { deltaCents: null, pct: null };
    const deltaCents = current.netWorthCents - base.netWorthCents;
    const pct =
      base.netWorthCents !== 0 ? Number(((deltaCents / Math.abs(base.netWorthCents)) * 100).toFixed(1)) : null;
    return { deltaCents, pct };
  };

  const mom = calcDelta(endingSnap, prevMonthSnap);
  const ytd = calcDelta(endingSnap, ytdBaseSnap);
  const yoy = calcDelta(endingSnap, yoyBaseSnap);

  return {
    monthKey,
    monthLabel,
    year: yrNum,
    isFullYearEnd: moNum === 12,
    generatedAt: new Date().toISOString(),
    cashFlow: {
      incomeCents,
      expenseCents,
      transferCents,
      netGapCents,
      savingsRate,
      spendRatioPct,
      transactionCount,
      unreviewedCount,
    },
    topCategories,
    wealth: {
      hasSnapshot: Boolean(endingSnap),
      endingDate: endingSnap?.date || null,
      endingNetWorthCents: endingSnap?.netWorthCents ?? liveWealth.netWorthCents,
      assetsCents: endingSnap?.assetsCents ?? liveWealth.assetsCents,
      liabilitiesCents: endingSnap?.liabilitiesCents ?? liveWealth.liabilitiesCents,
      cashCents: endingSnap?.cashCents ?? liveWealth.cashCents,
      investmentsCents: endingSnap?.investmentsCents ?? liveWealth.investmentsCents,
      manualCents: endingSnap?.manualCents ?? liveWealth.manualCents,
      momDeltaCents: mom.deltaCents,
      momPct: mom.pct,
      momComparedTo: prevMonthKeyLabel,
      ytdDeltaCents: ytd.deltaCents,
      ytdPct: ytd.pct,
      yoyDeltaCents: yoy.deltaCents,
      yoyPct: yoy.pct,
    },
  };
}

export function buildSummaryEmailSubject(summary) {
  const nw = fmtUsd(summary.wealth.endingNetWorthCents);
  const momPart =
    summary.wealth.momPct !== null
      ? ` (${fmtSignedPct(summary.wealth.momPct)} MoM)`
      : '';
  return `Sampat — ${summary.monthLabel} Wealth Summary · Net Worth ${nw}${momPart}`;
}

export function renderMonthlySummaryEmailHtml(summary, rawSections) {
  const sec = normalizeMemberSections(rawSections);
  const w = summary.wealth;
  const cf = summary.cashFlow;
  const isSurplus = cf.netGapCents >= 0;
  const gapColor = isSurplus ? '#059669' : '#dc2626';
  const gapSoftBg = isSurplus ? '#ecfdf5' : '#fef2f2';
  const gapLabel = isSurplus ? 'Surplus' : 'Deficit';

  const maxCashFlow = Math.max(cf.incomeCents, cf.expenseCents, 1);
  const incomeBarW = Math.max(cf.incomeCents > 0 ? 4 : 0, Math.round((cf.incomeCents / maxCashFlow) * 100));
  const expenseBarW = Math.max(cf.expenseCents > 0 ? 4 : 0, Math.round((cf.expenseCents / maxCashFlow) * 100));

  const renderMetricCol = (label, deltaCents, pct, borderLeft) => {
    const bl = borderLeft ? 'border-left:1px solid #e2e8f0; padding-left:8px;' : '';
    if (deltaCents === null) {
      return `
        <td width="33.3%" style="${bl} padding-right:8px; vertical-align:top;">
          <div style="font-size:11px; color:#64748b;">${escapeHtml(label)}</div>
          <div style="font-size:15px; font-weight:700; color:#94a3b8; margin-top:3px;">—</div>
          <div style="font-size:11px; color:#94a3b8; margin-top:3px;">Baseline</div>
        </td>
      `;
    }
    const pos = deltaCents >= 0;
    const col = pos ? '#059669' : '#dc2626';
    const bg = pos ? '#ecfdf5' : '#fef2f2';
    return `
      <td width="33.3%" style="${bl} padding-right:8px; vertical-align:top;">
        <div style="font-size:11px; color:#64748b;">${escapeHtml(label)}</div>
        <div style="font-size:15px; font-weight:700; color:${col}; margin-top:3px; font-variant-numeric:tabular-nums;">${fmtSignedUsd(deltaCents)}</div>
        ${
          pct !== null
            ? `<div style="display:inline-block; margin-top:3px; background-color:${bg}; color:${col}; font-size:11px; font-weight:600; padding:2px 7px; border-radius:999px;">${fmtSignedPct(pct)}</div>`
            : ''
        }
      </td>
    `;
  };

  const topPill =
    sec.wealthGrowth && w.momDeltaCents !== null
      ? `<span style="display:inline-block; background-color:${
          w.momDeltaCents >= 0 ? 'rgba(16,185,129,0.18)' : 'rgba(239,68,68,0.2)'
        }; color:${
          w.momDeltaCents >= 0 ? '#34d399' : '#fca5a5'
        }; border:1px solid ${
          w.momDeltaCents >= 0 ? 'rgba(52,211,153,0.3)' : 'rgba(248,113,113,0.35)'
        }; font-size:12px; font-weight:600; padding:4px 10px; border-radius:999px;">${fmtSignedUsd(w.momDeltaCents)} MoM</span>`
      : '';

  const ytdLabel = summary.isFullYearEnd ? `${summary.year} Full Year` : `${summary.year} YTD`;

  const assetBreakdownRowHtml = sec.assetBreakdown
    ? `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:14px; border-top:1px solid #e2e8f0; padding-top:12px; font-size:12px;">
        <tr>
          <td style="color:#475569;">Cash: <strong style="color:#0f172a;">${fmtUsd(w.cashCents)}</strong></td>
          <td style="color:#475569; text-align:center;">Investments: <strong style="color:#0f172a;">${fmtUsd(w.investmentsCents)}</strong></td>
          <td style="color:#475569; text-align:right;">Liabilities: <strong style="color:#dc2626;">${fmtUsd(w.liabilitiesCents)}</strong></td>
        </tr>
      </table>`
    : '';

  const wealthSectionHtml = sec.wealthGrowth
    ? `<!-- Net Worth & Growth -->
        <div style="font-size:11px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; color:#64748b; margin-bottom:6px;">
          Net Worth &amp; Wealth Growth
        </div>
        <div style="background-color:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:18px; margin-bottom:18px;">
          <div style="font-size:12px; color:#64748b;">Ending Net Worth${w.endingDate ? ` (${escapeHtml(w.endingDate)})` : ''}</div>
          <div style="font-size:32px; font-weight:800; color:#0f172a; letter-spacing:-0.02em; margin-top:2px; font-variant-numeric:tabular-nums;">
            ${fmtUsd(w.endingNetWorthCents)}
          </div>
          <div style="font-size:12px; color:#64748b; margin-top:4px; font-variant-numeric:tabular-nums;">
            Assets <strong style="color:#0f172a;">${fmtUsd(w.assetsCents)}</strong> &nbsp;−&nbsp; Liabilities <strong style="color:#0f172a;">${fmtUsd(w.liabilitiesCents)}</strong>
          </div>

          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-top:16px; border-top:1px solid #e2e8f0; padding-top:14px;">
            <tr>
              ${renderMetricCol('Month-over-Month', w.momDeltaCents, w.momPct, false)}
              ${renderMetricCol(ytdLabel, w.ytdDeltaCents, w.ytdPct, true)}
              ${renderMetricCol('Year-over-Year', w.yoyDeltaCents, w.yoyPct, true)}
            </tr>
          </table>
          ${assetBreakdownRowHtml}
        </div>`
    : '';

  const cashFlowSummaryLine =
    cf.incomeCents > 0
      ? isSurplus
        ? `You spent <strong style="color:#0f172a;">${cf.spendRatioPct}%</strong> of your monthly income and retained <strong style="color:#059669;">${fmtUsd(cf.netGapCents)}</strong>.`
        : `Spending exceeded monthly income by <strong style="color:#dc2626;">${fmtUsd(Math.abs(cf.netGapCents))}</strong> (${cf.spendRatioPct}% of income).`
      : `Total recorded spending was <strong style="color:#0f172a;">${fmtUsd(cf.expenseCents)}</strong> with no income transactions logged in ${escapeHtml(summary.monthLabel)}.`;

  const cashFlowSectionHtml = sec.cashFlowGap
    ? `<!-- Income vs Expense Gap -->
        <div style="font-size:11px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; color:#64748b; margin-bottom:6px;">
          Income vs. Expense Gap · ${escapeHtml(summary.monthLabel)}
        </div>
        <div style="background-color:#ffffff; border:1px solid #e2e8f0; border-radius:12px; padding:18px; margin-bottom:18px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
            <tr>
              <td style="vertical-align:bottom;">
                <div style="font-size:12px; color:#64748b;">Net Cash Flow Gap (${gapLabel})</div>
                <div style="font-size:26px; font-weight:800; color:${gapColor}; margin-top:2px; font-variant-numeric:tabular-nums;">
                  ${fmtSignedUsd(cf.netGapCents)}
                </div>
              </td>
              <td style="text-align:right; vertical-align:bottom;">
                <span style="display:inline-block; background-color:${gapSoftBg}; color:${gapColor}; font-size:12px; font-weight:700; padding:5px 11px; border-radius:999px;">
                  ${cf.incomeCents > 0 ? `${cf.savingsRate}% Savings Rate` : gapLabel}
                </span>
              </td>
            </tr>
          </table>

          <div style="margin-top:16px;">
            <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px; font-size:12px;">
              <tr>
                <td style="color:#334155; font-weight:600;">Income</td>
                <td style="text-align:right; font-weight:700; color:#059669; font-variant-numeric:tabular-nums;">${fmtUsd(cf.incomeCents)}</td>
              </tr>
            </table>
            <div style="background-color:#e2e8f0; border-radius:999px; height:10px; overflow:hidden; margin-bottom:12px;">
              <div style="background-color:#10b981; height:10px; width:${incomeBarW}%; border-radius:999px;"></div>
            </div>

            <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px; font-size:12px;">
              <tr>
                <td style="color:#334155; font-weight:600;">Expenses <span style="font-weight:400; color:#64748b;">(transfers excluded)</span></td>
                <td style="text-align:right; font-weight:700; color:#0f172a; font-variant-numeric:tabular-nums;">${fmtUsd(cf.expenseCents)}</td>
              </tr>
            </table>
            <div style="background-color:#e2e8f0; border-radius:999px; height:10px; overflow:hidden;">
              <div style="background-color:${isSurplus ? '#3b82f6' : '#ef4444'}; height:10px; width:${expenseBarW}%; border-radius:999px;"></div>
            </div>
          </div>

          <div style="font-size:12px; color:#64748b; margin-top:12px; padding-top:10px; border-top:1px solid #f1f5f9;">
            ${cashFlowSummaryLine} Transfers (${fmtUsd(cf.transferCents)}) were excluded.
          </div>
        </div>`
    : '';

  const categoryRowsHtml =
    summary.topCategories.length > 0
      ? summary.topCategories
          .map((cat, idx) => {
            const border = idx < summary.topCategories.length - 1 ? 'border-bottom:1px solid #f1f5f9;' : '';
            const spentStyle = cat.overBudget ? 'color:#dc2626;' : 'color:#0f172a;';
            const budgetCell =
              cat.budgetCents > 0
                ? cat.overBudget
                  ? `<span style="color:#dc2626; font-size:12px;">${fmtUsd(cat.budgetCents)} (over)</span>`
                  : `<span style="color:#64748b;">${fmtUsd(cat.budgetCents)}</span>`
                : `<span style="color:#94a3b8;">—</span>`;
            return `
              <tr style="${border}">
                <td style="padding:10px 14px; font-weight:600; color:#0f172a;">
                  <span style="display:inline-block; width:8px; height:8px; border-radius:999px; background-color:${escapeHtml(cat.color)}; margin-right:8px;"></span>${escapeHtml(cat.name)}
                </td>
                <td align="right" style="padding:10px 14px; font-weight:600; ${spentStyle}">${fmtUsd(cat.spentCents)}</td>
                <td align="right" style="padding:10px 14px;">${budgetCell}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="3" style="padding:14px; text-align:center; color:#64748b; font-size:12px;">No expense transactions recorded in ${escapeHtml(summary.monthLabel)}.</td></tr>`;

  const topCategoriesSectionHtml = sec.topCategories
    ? `<!-- Top 5 Spending Categories -->
        <div style="font-size:11px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; color:#64748b; margin-bottom:6px;">
          Top Spending Categories
        </div>
        <div style="border:1px solid #e2e8f0; border-radius:12px; overflow:hidden; margin-bottom:18px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="font-size:13px; border-collapse:collapse;">
            <thead>
              <tr style="background-color:#f8fafc; border-bottom:1px solid #e2e8f0; color:#64748b; font-size:11px;">
                <th align="left" style="padding:10px 14px; font-weight:600;">Category</th>
                <th align="right" style="padding:10px 14px; font-weight:600;">Spent</th>
                <th align="right" style="padding:10px 14px; font-weight:600;">Budget</th>
              </tr>
            </thead>
            <tbody style="font-variant-numeric:tabular-nums;">
              ${categoryRowsHtml}
            </tbody>
          </table>
        </div>`
    : '';

  const reviewCalloutHtml = sec.needsReview
    ? cf.unreviewedCount > 0
      ? `<div style="background-color:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:12px 14px; font-size:12px; color:#92400e; margin-bottom:20px;">
          <strong>${cf.unreviewedCount} transaction${cf.unreviewedCount === 1 ? '' : 's'}</strong> from ${escapeHtml(summary.monthLabel)} still need review or categorization in Sampat.
        </div>`
      : `<div style="background-color:#ecfdf5; border:1px solid #a7f3d0; border-radius:10px; padding:12px 14px; font-size:12px; color:#065f46; margin-bottom:20px;">
          All transactions from ${escapeHtml(summary.monthLabel)} are categorized and reviewed.
        </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(buildSummaryEmailSubject(summary))}</title>
</head>
<body style="margin:0; padding:0; background-color:#f1f5f9; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#0f172a;">
  <div style="max-width:600px; margin:0 auto; padding:20px 14px;">
    <div style="background-color:#ffffff; border:1px solid #e2e8f0; border-radius:16px; overflow:hidden;">

      <!-- Header -->
      <div style="background:linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding:22px 24px; color:#ffffff;">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td style="vertical-align:middle;">
              <table cellpadding="0" cellspacing="0" role="presentation">
                <tr>
                  <td style="width:36px; height:36px; background-color:#2563eb; border-radius:10px; text-align:center; vertical-align:middle; font-weight:800; font-size:18px; color:#ffffff;">S</td>
                  <td style="padding-left:12px; vertical-align:middle;">
                    <div style="font-size:16px; font-weight:700; color:#ffffff; line-height:1.2;">Sampat</div>
                    <div style="font-size:12px; color:#94a3b8; margin-top:2px;">Monthly Wealth Summary · ${escapeHtml(summary.monthLabel)}</div>
                  </td>
                </tr>
              </table>
            </td>
            <td style="text-align:right; vertical-align:middle;">${topPill}</td>
          </tr>
        </table>
      </div>

      <!-- Body -->
      <div style="padding:24px;">
        ${wealthSectionHtml}
        ${cashFlowSectionHtml}
        ${topCategoriesSectionHtml}
        ${reviewCalloutHtml}

        <div style="text-align:center;">
          <a href="${escapeHtml(APP_PUBLIC_URL)}" target="_blank" rel="noopener noreferrer" style="display:inline-block; background-color:#2563eb; color:#ffffff; text-decoration:none; font-size:13px; font-weight:600; padding:11px 22px; border-radius:10px;">
            Open Sampat Dashboard &rarr;
          </a>
        </div>
      </div>

      <!-- Footer -->
      <div style="background-color:#f8fafc; border-top:1px solid #e2e8f0; padding:16px 24px; text-align:center; font-size:12px; color:#64748b; line-height:1.5;">
        You're receiving this because you opted in to monthly wealth summaries in <strong>Sampat</strong>.<br />
        Customize sections or turn off emails anytime under <strong>Settings &rarr; Email Summaries</strong> at
        <a href="${escapeHtml(APP_PUBLIC_URL)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb; text-decoration:none;">${escapeHtml(APP_PUBLIC_URL.replace(/^https?:\/\//, ''))}</a>.
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function renderMonthlySummaryText(summary, rawSections) {
  const sec = normalizeMemberSections(rawSections);
  const w = summary.wealth;
  const cf = summary.cashFlow;
  const lines = [`Sampat — Monthly Wealth Summary (${summary.monthLabel})`, ''];

  if (sec.wealthGrowth) {
    lines.push(
      `Ending Net Worth: ${fmtUsd(w.endingNetWorthCents)} (Assets ${fmtUsd(w.assetsCents)} - Liabilities ${fmtUsd(w.liabilitiesCents)})`,
      `Month-over-Month: ${w.momDeltaCents !== null ? `${fmtSignedUsd(w.momDeltaCents)}${w.momPct !== null ? ` (${fmtSignedPct(w.momPct)})` : ''}` : 'Baseline'}`,
      `YTD Growth: ${w.ytdDeltaCents !== null ? `${fmtSignedUsd(w.ytdDeltaCents)}${w.ytdPct !== null ? ` (${fmtSignedPct(w.ytdPct)})` : ''}` : 'Baseline'}`,
      `Year-over-Year: ${w.yoyDeltaCents !== null ? `${fmtSignedUsd(w.yoyDeltaCents)}${w.yoyPct !== null ? ` (${fmtSignedPct(w.yoyPct)})` : ''}` : 'Baseline'}`
    );
    if (sec.assetBreakdown) {
      lines.push(
        `Breakdown: Cash ${fmtUsd(w.cashCents)} · Investments ${fmtUsd(w.investmentsCents)} · Liabilities ${fmtUsd(w.liabilitiesCents)}`
      );
    }
    lines.push('');
  }

  if (sec.cashFlowGap) {
    lines.push(
      `Income vs. Expense Gap (${summary.monthLabel}):`,
      `  Income: ${fmtUsd(cf.incomeCents)}`,
      `  Expenses: ${fmtUsd(cf.expenseCents)} (Transfers ${fmtUsd(cf.transferCents)} excluded)`,
      `  Net Gap: ${fmtSignedUsd(cf.netGapCents)} (${cf.savingsRate}% savings rate)`,
      ''
    );
  }

  if (sec.topCategories) {
    lines.push(
      'Top Spending Categories:',
      ...summary.topCategories.map(
        (c) => `  - ${c.name}: ${fmtUsd(c.spentCents)}${c.budgetCents > 0 ? ` / ${fmtUsd(c.budgetCents)} budget` : ''}`
      ),
      ''
    );
  }

  if (sec.needsReview) {
    lines.push(
      cf.unreviewedCount > 0
        ? `Needs Review: ${cf.unreviewedCount} unreviewed transaction${cf.unreviewedCount === 1 ? '' : 's'} in ${summary.monthLabel}.`
        : `All transactions in ${summary.monthLabel} are reviewed.`,
      ''
    );
  }

  lines.push(`Open Sampat: ${APP_PUBLIC_URL}`);
  return lines.join('\n');
}

export async function sendMonthlySummaryEmail({ to, summary, sections, fallbackOwnerEmail = '' }) {
  const smtp = getSmtpConfig(fallbackOwnerEmail);
  if (!smtp.configured) {
    const err = new Error('Gmail SMTP is not configured on the server yet (missing SMTP_APP_PASSWORD).');
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: smtp.user,
      pass: smtp.pass,
    },
  });

  const info = await transporter.sendMail({
    from: `"Sampat" <${smtp.user}>`,
    to,
    subject: buildSummaryEmailSubject(summary),
    text: renderMonthlySummaryText(summary, sections),
    html: renderMonthlySummaryEmailHtml(summary, sections),
  });

  return { messageId: info.messageId };
}
