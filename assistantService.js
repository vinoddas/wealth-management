import { GoogleGenAI, Type } from '@google/genai';

const PRIMARY_MODEL = process.env.SAMPAT_AI_MODEL || 'gemini-3-flash-preview';
const FALLBACK_MODEL = 'gemini-2.5-flash';

function centsToDollars(cents) {
  return Number((Number(cents || 0) / 100).toFixed(2));
}

function fmtUsd(cents) {
  const neg = cents < 0;
  const abs = Math.abs(Number(cents || 0)) / 100;
  return `${neg ? '-' : ''}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function normStr(s) {
  return String(s || '').trim().toLowerCase();
}

const TOOL_DECLARATIONS = [
  {
    name: 'get_account_balances_and_net_worth',
    description:
      'Get current net worth, total assets, total liabilities, group totals (Cash, Investments, Credit Cards, Loans, Manual Assets), and every account balance.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'get_cashflow_and_categories',
    description:
      'Get exact income, spending, net savings, savings rate, monthly breakdown, and spending by category for a date range (excludes internal transfers).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDate: {
          type: Type.STRING,
          description: 'Inclusive start date YYYY-MM-DD (optional).',
        },
        endDate: {
          type: Type.STRING,
          description: 'Inclusive end date YYYY-MM-DD (optional).',
        },
        accountName: {
          type: Type.STRING,
          description: 'Optional partial account or institution name filter.',
        },
      },
    },
  },
  {
    name: 'search_transactions',
    description:
      'Search transactions by merchant, notes, category, account, type, date range, or dollar amount. Returns exact total count, total sum, and up to 40 matching transactions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Optional search text matching merchant, raw bank description, or notes.',
        },
        category: {
          type: Type.STRING,
          description: 'Optional category name or slug (e.g., Groceries, Kids Education, Dining).',
        },
        accountName: {
          type: Type.STRING,
          description: 'Optional account or institution name filter.',
        },
        type: {
          type: Type.STRING,
          description: 'Optional transaction type: expense, income, transfer, or all.',
        },
        startDate: {
          type: Type.STRING,
          description: 'Inclusive start date YYYY-MM-DD (optional).',
        },
        endDate: {
          type: Type.STRING,
          description: 'Inclusive end date YYYY-MM-DD (optional).',
        },
        minDollars: {
          type: Type.NUMBER,
          description: 'Minimum absolute dollar amount (optional).',
        },
        maxDollars: {
          type: Type.NUMBER,
          description: 'Maximum absolute dollar amount (optional).',
        },
        sortBy: {
          type: Type.STRING,
          description: 'Sort order: date_desc (default) or amount_desc.',
        },
        limit: {
          type: Type.NUMBER,
          description: 'Max rows to return (default 25, max 40).',
        },
      },
    },
  },
  {
    name: 'get_top_merchants',
    description:
      'Rank top merchants by total spending (expenses only, excluding transfers) over an optional date range or category.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDate: { type: Type.STRING, description: 'Start date YYYY-MM-DD (optional).' },
        endDate: { type: Type.STRING, description: 'End date YYYY-MM-DD (optional).' },
        category: { type: Type.STRING, description: 'Optional category filter.' },
        limit: { type: Type.NUMBER, description: 'Number of merchants to return (default 12, max 25).' },
      },
    },
  },
  {
    name: 'get_recurring_charges',
    description:
      'Detect likely recurring subscriptions and bills (merchants charged in 2 or more distinct months) with estimated monthly and annual cost.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDate: { type: Type.STRING, description: 'Optional start date YYYY-MM-DD.' },
      },
    },
  },
  {
    name: 'get_net_worth_history',
    description:
      'Get historical net worth snapshots over time (monthly/dated snapshots) to calculate growth month-over-month or year-over-year.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDate: { type: Type.STRING, description: 'Optional start date YYYY-MM-DD.' },
        endDate: { type: Type.STRING, description: 'Optional end date YYYY-MM-DD.' },
      },
    },
  },
  {
    name: 'get_budget_status',
    description:
      'Compare monthly budget targets against actual spending by category for a given month (YYYY-MM).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        monthKey: {
          type: Type.STRING,
          description: 'Month in YYYY-MM format (defaults to current month).',
        },
      },
    },
  },
  {
    name: 'get_investment_holdings',
    description:
      'Get synced investment holdings (tickers, shares, market value, cost basis, unrealized gain/loss, average holding period, fundingSource: cash vs rsu equity grants, portfolio weight), Cash Invested vs. Equity Grants (RSU) wealth origin totals, and asset allocation breakdown across investment accounts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        accountName: {
          type: Type.STRING,
          description: 'Optional partial account or institution name filter.',
        },
        ticker: {
          type: Type.STRING,
          description: 'Optional ticker symbol or security name filter.',
        },
        securityType: {
          type: Type.STRING,
          description: 'Optional security type filter: etf, mutual_fund, equity, fixed_income, cash, other.',
        },
        fundingSource: {
          type: Type.STRING,
          description: 'Optional funding source filter: "cash" (cash invested) or "rsu" (equity grants / RSUs).',
        },
      },
    },
  },
];

function createWorkspaceTools({ accounts, transactions, categories, budgets, snapshots, holdings = [] }) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.slug, c]));

  const matchAccount = (tx, accountName) => {
    if (!accountName) return true;
    const q = normStr(accountName);
    const acc = accountMap.get(tx.accountId);
    if (!acc) return false;
    return normStr(acc.name).includes(q) || normStr(acc.institution).includes(q);
  };

  const matchCategory = (tx, catQuery) => {
    if (!catQuery) return true;
    const q = normStr(catQuery);
    const cat = categoryMap.get(tx.categoryId);
    return (
      normStr(tx.categoryId).includes(q) ||
      normStr(cat?.name).includes(q) ||
      normStr(cat?.group).includes(q)
    );
  };

  const inDateRange = (dateStr, startDate, endDate) => {
    if (startDate && dateStr < startDate) return false;
    if (endDate && dateStr > endDate) return false;
    return true;
  };

  return {
    get_account_balances_and_net_worth() {
      let assetsCents = 0;
      let liabilitiesCents = 0;
      const byGroup = {};
      const list = accounts.map((a) => {
        const bal = Number(a.balanceCents || 0);
        const included = a.includeInNetWorth !== false;
        if (included) {
          if (a.accountClass === 'asset') assetsCents += bal;
          else liabilitiesCents += bal;
          byGroup[a.group] = (byGroup[a.group] || 0) + bal;
        }
        return {
          name: a.name,
          institution: a.institution,
          group: a.group,
          class: a.accountClass,
          balance: fmtUsd(bal),
          balanceDollars: centsToDollars(bal),
          includedInNetWorth: included,
        };
      });
      const netWorthCents = assetsCents - liabilitiesCents;
      const groupSummary = Object.fromEntries(
        Object.entries(byGroup).map(([k, v]) => [k, fmtUsd(v)])
      );
      return {
        netWorth: fmtUsd(netWorthCents),
        netWorthDollars: centsToDollars(netWorthCents),
        totalAssets: fmtUsd(assetsCents),
        totalLiabilities: fmtUsd(liabilitiesCents),
        byGroup: groupSummary,
        accountCount: accounts.length,
        accounts: list.sort((a, b) => b.balanceDollars - a.balanceDollars),
      };
    },

    get_cashflow_and_categories({ startDate, endDate, accountName } = {}) {
      let incomeCents = 0;
      let expenseCents = 0;
      let transferCount = 0;
      const byCat = new Map();
      const byMonth = new Map();

      for (const tx of transactions) {
        if (!inDateRange(tx.date, startDate, endDate)) continue;
        if (!matchAccount(tx, accountName)) continue;
        if (tx.type === 'transfer') {
          transferCount++;
          continue;
        }
        const abs = Math.abs(Number(tx.amountCents || 0));
        const mk = tx.monthKey || String(tx.date || '').slice(0, 7);
        const mEntry = byMonth.get(mk) || { incomeCents: 0, expenseCents: 0 };
        if (tx.type === 'income') {
          incomeCents += abs;
          mEntry.incomeCents += abs;
        } else if (tx.type === 'expense') {
          expenseCents += abs;
          mEntry.expenseCents += abs;
          const cat = categoryMap.get(tx.categoryId);
          const key = tx.categoryId || 'uncategorized';
          const cEntry = byCat.get(key) || {
            slug: key,
            name: cat?.name || key,
            group: cat?.group || 'Other',
            cents: 0,
            count: 0,
          };
          cEntry.cents += abs;
          cEntry.count += 1;
          byCat.set(key, cEntry);
        }
        byMonth.set(mk, mEntry);
      }

      const netSavingsCents = incomeCents - expenseCents;
      const savingsRatePct =
        incomeCents > 0 ? Number(((netSavingsCents / incomeCents) * 100).toFixed(1)) : 0;

      return {
        period: { startDate: startDate || 'all', endDate: endDate || 'all' },
        income: fmtUsd(incomeCents),
        expenses: fmtUsd(expenseCents),
        netSavings: fmtUsd(netSavingsCents),
        savingsRatePct,
        transfersExcludedCount: transferCount,
        spendingByCategory: Array.from(byCat.values())
          .sort((a, b) => b.cents - a.cents)
          .map((c) => ({
            category: c.name,
            group: c.group,
            total: fmtUsd(c.cents),
            dollars: centsToDollars(c.cents),
            txCount: c.count,
            shareOfSpendingPct:
              expenseCents > 0 ? Number(((c.cents / expenseCents) * 100).toFixed(1)) : 0,
          })),
        monthlyBreakdown: Array.from(byMonth.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, m]) => ({
            month,
            income: fmtUsd(m.incomeCents),
            expenses: fmtUsd(m.expenseCents),
            net: fmtUsd(m.incomeCents - m.expenseCents),
          })),
      };
    },

    search_transactions({
      query,
      category,
      accountName,
      type = 'all',
      startDate,
      endDate,
      minDollars,
      maxDollars,
      sortBy = 'date_desc',
      limit = 25,
    } = {}) {
      const q = normStr(query);
      const tFilter = normStr(type);
      const minCents = typeof minDollars === 'number' ? Math.round(minDollars * 100) : null;
      const maxCents = typeof maxDollars === 'number' ? Math.round(maxDollars * 100) : null;
      const cap = Math.min(40, Math.max(1, Number(limit) || 25));

      const matched = transactions.filter((tx) => {
        if (!inDateRange(tx.date, startDate, endDate)) return false;
        if (tFilter && tFilter !== 'all' && tx.type !== tFilter) return false;
        if (!matchAccount(tx, accountName)) return false;
        if (!matchCategory(tx, category)) return false;
        const abs = Math.abs(Number(tx.amountCents || 0));
        if (minCents !== null && abs < minCents) return false;
        if (maxCents !== null && abs > maxCents) return false;
        if (q) {
          const hay = normStr(`${tx.merchant} ${tx.rawName} ${tx.notes}`);
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (sortBy === 'amount_desc') {
        matched.sort((a, b) => Math.abs(b.amountCents) - Math.abs(a.amountCents));
      } else {
        matched.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      }

      const totalAbsCents = matched.reduce((s, t) => s + Math.abs(Number(t.amountCents || 0)), 0);
      const totalSignedCents = matched.reduce((s, t) => s + Number(t.amountCents || 0), 0);

      return {
        totalMatchCount: matched.length,
        totalAbsoluteAmount: fmtUsd(totalAbsCents),
        totalNetSignedAmount: fmtUsd(totalSignedCents),
        returnedCount: Math.min(cap, matched.length),
        transactions: matched.slice(0, cap).map((t) => ({
          date: t.date,
          merchant: t.merchant,
          account: accountMap.get(t.accountId)?.name || 'Account',
          type: t.type,
          category: categoryMap.get(t.categoryId)?.name || t.categoryId,
          amount: fmtUsd(t.amountCents),
          notes: t.notes || undefined,
        })),
      };
    },

    get_top_merchants({ startDate, endDate, category, limit = 12 } = {}) {
      const cap = Math.min(25, Math.max(1, Number(limit) || 12));
      const map = new Map();
      for (const tx of transactions) {
        if (tx.type !== 'expense') continue;
        if (!inDateRange(tx.date, startDate, endDate)) continue;
        if (!matchCategory(tx, category)) continue;
        const label = String(tx.merchant || tx.rawName || 'Merchant').trim();
        const key = label.toUpperCase();
        const cur = map.get(key) || {
          merchant: label,
          cents: 0,
          count: 0,
          category: categoryMap.get(tx.categoryId)?.name || tx.categoryId,
        };
        cur.cents += Math.abs(Number(tx.amountCents || 0));
        cur.count += 1;
        map.set(key, cur);
      }
      const ranked = Array.from(map.values())
        .sort((a, b) => b.cents - a.cents)
        .slice(0, cap)
        .map((m) => ({
          merchant: m.merchant,
          category: m.category,
          totalSpent: fmtUsd(m.cents),
          txCount: m.count,
          avgTicket: fmtUsd(Math.round(m.cents / m.count)),
        }));
      return {
        period: { startDate: startDate || 'all', endDate: endDate || 'all' },
        merchants: ranked,
      };
    },

    get_recurring_charges({ startDate } = {}) {
      const byMerchant = new Map();
      for (const tx of transactions) {
        if (tx.type !== 'expense') continue;
        if (startDate && tx.date < startDate) continue;
        const label = String(tx.merchant || '').trim();
        if (!label) continue;
        const key = label.toUpperCase();
        const cur = byMerchant.get(key) || {
          merchant: label,
          category: categoryMap.get(tx.categoryId)?.name || tx.categoryId,
          months: new Set(),
          amounts: [],
          lastDate: tx.date,
        };
        cur.months.add(tx.monthKey || tx.date.slice(0, 7));
        cur.amounts.push(Math.abs(Number(tx.amountCents || 0)));
        if (tx.date > cur.lastDate) cur.lastDate = tx.date;
        byMerchant.set(key, cur);
      }

      const recurring = [];
      for (const item of byMerchant.values()) {
        if (item.months.size < 2) continue;
        const avg = Math.round(item.amounts.reduce((s, a) => s + a, 0) / item.amounts.length);
        const maxDiff = Math.max(...item.amounts.map((a) => Math.abs(a - avg)));
        // Treat as recurring bill/subscription if amount variance <= 20% or >= 3 distinct months
        if (item.months.size >= 3 || (avg > 0 && maxDiff / avg <= 0.2)) {
          recurring.push({
            merchant: item.merchant,
            category: item.category,
            monthsSeen: item.months.size,
            avgChargeCents: avg,
            avgCharge: fmtUsd(avg),
            estAnnual: fmtUsd(avg * 12),
            lastDate: item.lastDate,
          });
        }
      }
      recurring.sort((a, b) => b.avgChargeCents - a.avgChargeCents);
      const totalMonthlyCents = recurring.reduce((s, r) => s + r.avgChargeCents, 0);
      return {
        recurringCount: recurring.length,
        estimatedMonthlyTotal: fmtUsd(totalMonthlyCents),
        estimatedAnnualTotal: fmtUsd(totalMonthlyCents * 12),
        items: recurring.slice(0, 30).map(({ avgChargeCents: _c, ...rest }) => rest),
      };
    },

    get_net_worth_history({ startDate, endDate } = {}) {
      const filtered = [...snapshots]
        .filter((s) => inDateRange(s.date, startDate, endDate))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));

      if (filtered.length === 0) {
        return { snapshotCount: 0, snapshots: [] };
      }

      // Dedupe to latest snapshot per month if > 36 snapshots so response stays crisp
      let points = filtered;
      if (filtered.length > 36) {
        const byMonth = new Map();
        for (const s of filtered) {
          byMonth.set(String(s.date).slice(0, 7), s);
        }
        points = Array.from(byMonth.values()).sort((a, b) => a.date.localeCompare(b.date));
      }

      const first = points[0];
      const last = points[points.length - 1];
      const deltaCents = Number(last.netWorthCents || 0) - Number(first.netWorthCents || 0);
      const deltaPct =
        first.netWorthCents > 0
          ? Number(((deltaCents / first.netWorthCents) * 100).toFixed(1))
          : null;

      return {
        snapshotCount: filtered.length,
        firstDate: first.date,
        lastDate: last.date,
        changeAmount: fmtUsd(deltaCents),
        changePct: deltaPct,
        points: points.map((s) => ({
          date: s.date,
          netWorth: fmtUsd(s.netWorthCents),
          assets: fmtUsd(s.assetsCents),
          liabilities: fmtUsd(s.liabilitiesCents),
          cash: fmtUsd(s.cashCents),
          investments: fmtUsd(s.investmentsCents),
        })),
      };
    },

    get_budget_status({ monthKey } = {}) {
      const targetMonth = monthKey || new Date().toISOString().slice(0, 7);
      const budgetDoc =
        budgets.find((b) => b.monthKey === targetMonth) ||
        [...budgets].sort((a, b) => b.monthKey.localeCompare(a.monthKey))[0];
      const targets = budgetDoc?.targets || {};
      const actuals = new Map();
      for (const tx of transactions) {
        if (tx.type !== 'expense' || tx.monthKey !== targetMonth) continue;
        actuals.set(tx.categoryId, (actuals.get(tx.categoryId) || 0) + Math.abs(tx.amountCents));
      }

      const allSlugs = new Set([...Object.keys(targets), ...actuals.keys()]);
      const rows = [];
      let totalTarget = 0;
      let totalActual = 0;
      for (const slug of allSlugs) {
        const target = Number(targets[slug] || 0);
        const actual = Number(actuals.get(slug) || 0);
        if (target === 0 && actual === 0) continue;
        totalTarget += target;
        totalActual += actual;
        rows.push({
          category: categoryMap.get(slug)?.name || slug,
          budgeted: fmtUsd(target),
          actual: fmtUsd(actual),
          remaining: fmtUsd(target - actual),
          overBudget: target > 0 && actual > target,
          actualCents: actual,
        });
      }
      rows.sort((a, b) => b.actualCents - a.actualCents);
      return {
        monthKey: targetMonth,
        totalBudgeted: fmtUsd(totalTarget),
        totalSpent: fmtUsd(totalActual),
        totalRemaining: fmtUsd(totalTarget - totalActual),
        categories: rows.map(({ actualCents: _c, ...rest }) => rest),
      };
    },

    get_investment_holdings({ accountName, ticker, securityType, fundingSource } = {}) {
      const accQ = normStr(accountName);
      const tickQ = normStr(ticker);
      const typeQ = normStr(securityType);
      const srcQ = normStr(fundingSource);

      const filtered = holdings.filter((h) => {
        const acc = accountMap.get(h.accountId);
        if (accQ) {
          const hay = normStr(`${acc?.name || ''} ${acc?.institution || ''}`);
          if (!hay.includes(accQ)) return false;
        }
        if (tickQ) {
          const hay = normStr(`${h.ticker || ''} ${h.name || ''}`);
          if (!hay.includes(tickQ)) return false;
        }
        if (typeQ && normStr(h.securityType) !== typeQ) return false;
        if (srcQ) {
          const hSrc = h.fundingSource === 'rsu' ? 'rsu' : 'cash';
          if (hSrc !== srcQ) return false;
        }
        return true;
      });

      const totalValueCents = filtered.reduce((s, h) => s + Number(h.marketValueCents || 0), 0);
      let trackedValueCents = 0;
      let trackedBasisCents = 0;
      let cashInvestedValueCents = 0;
      let cashTrackedValueCents = 0;
      let cashPutInCents = 0;
      let cashPositionCount = 0;
      let equityGrantsValueCents = 0;
      let equityGrantsTrackedValueCents = 0;
      let equityGrantsVestValueCents = 0;
      let rsuPositionCount = 0;
      const byType = new Map();

      for (const h of filtered) {
        const val = Number(h.marketValueCents || 0);
        const st = h.securityType || 'other';
        const hasBasis = h.costBasisCents !== null && h.costBasisCents !== undefined;
        const basis = hasBasis ? Number(h.costBasisCents) : 0;
        const isRsu = h.fundingSource === 'rsu';
        byType.set(st, (byType.get(st) || 0) + val);

        if (isRsu) {
          equityGrantsValueCents += val;
          rsuPositionCount += 1;
          if (hasBasis) {
            equityGrantsTrackedValueCents += val;
            equityGrantsVestValueCents += basis;
          }
        } else {
          cashInvestedValueCents += val;
          cashPositionCount += 1;
          if (hasBasis) {
            cashTrackedValueCents += val;
            cashPutInCents += basis;
          }
        }

        if (hasBasis) {
          trackedValueCents += val;
          trackedBasisCents += basis;
        }
      }

      const allocation = [...byType.entries()]
        .map(([type, cents]) => ({
          type,
          value: fmtUsd(cents),
          pct: totalValueCents > 0 ? Number(((cents / totalValueCents) * 100).toFixed(1)) : 0,
          cents,
        }))
        .sort((a, b) => b.cents - a.cents)
        .map(({ cents: _c, ...rest }) => rest);

      const sorted = [...filtered].sort(
        (a, b) => Number(b.marketValueCents || 0) - Number(a.marketValueCents || 0)
      );

      const positions = sorted.slice(0, 30).map((h) => {
        const acc = accountMap.get(h.accountId);
        const val = Number(h.marketValueCents || 0);
        const basis = h.costBasisCents !== null && h.costBasisCents !== undefined ? Number(h.costBasisCents) : null;
        const gain = basis !== null ? val - basis : null;
        const src = h.fundingSource === 'rsu' ? 'rsu' : 'cash';
        return {
          ticker: h.ticker,
          name: h.name,
          account: acc ? `${acc.institution} — ${acc.name}` : 'Investment Account',
          type: h.securityType,
          fundingSource: src,
          shares: h.quantity,
          price: fmtUsd(h.priceCents),
          marketValue: fmtUsd(val),
          costBasis: basis !== null ? fmtUsd(basis) : null,
          unrealizedGain: gain !== null ? fmtUsd(gain) : null,
          unrealizedGainPct:
            gain !== null && basis && basis > 0 ? `${((gain / basis) * 100).toFixed(1)}%` : null,
          avgHoldingYears:
            h.avgHoldingYears !== null && h.avgHoldingYears !== undefined
              ? `${h.avgHoldingYears}${h.holdingPeriodCapped ? '+' : ''} yrs`
              : null,
          weightPct: totalValueCents > 0 ? Number(((val / totalValueCents) * 100).toFixed(1)) : 0,
        };
      });

      const unrealizedGainCents = trackedBasisCents > 0 ? trackedValueCents - trackedBasisCents : null;
      const cashGainCents = cashPutInCents > 0 ? cashTrackedValueCents - cashPutInCents : null;
      const rsuPostVestGainCents =
        equityGrantsVestValueCents > 0 ? equityGrantsTrackedValueCents - equityGrantsVestValueCents : null;

      return {
        holdingCount: filtered.length,
        totalMarketValue: fmtUsd(totalValueCents),
        trackedUnrealizedGain: unrealizedGainCents !== null ? fmtUsd(unrealizedGainCents) : null,
        trackedUnrealizedGainPct:
          unrealizedGainCents !== null && trackedBasisCents > 0
            ? `${((unrealizedGainCents / trackedBasisCents) * 100).toFixed(1)}%`
            : null,
        wealthOrigin: {
          cashInvestedValue: fmtUsd(cashInvestedValueCents),
          cashInvestedPct:
            totalValueCents > 0 ? Number(((cashInvestedValueCents / totalValueCents) * 100).toFixed(1)) : 0,
          cashPutIn: cashPutInCents > 0 ? fmtUsd(cashPutInCents) : null,
          cashGain: cashGainCents !== null ? fmtUsd(cashGainCents) : null,
          cashPositionCount,
          equityGrantsValue: fmtUsd(equityGrantsValueCents),
          equityGrantsPct:
            totalValueCents > 0 ? Number(((equityGrantsValueCents / totalValueCents) * 100).toFixed(1)) : 0,
          equityGrantsVestValue: equityGrantsVestValueCents > 0 ? fmtUsd(equityGrantsVestValueCents) : null,
          equityGrantsPostVestGain: rsuPostVestGainCents !== null ? fmtUsd(rsuPostVestGainCents) : null,
          rsuPositionCount,
        },
        allocation,
        holdings: positions,
      };
    },
  };
}

export async function runSampatAssistant({
  adminDb,
  projectId,
  ownerId,
  workspaceName,
  messages,
}) {
  // Load workspace financial data once per request for fast, exact tool execution
  const [accSnap, txSnap, catSnap, budgetSnap, snapSnap, holdSnap] = await Promise.all([
    adminDb.collection('accounts').where('ownerId', '==', ownerId).get(),
    adminDb.collection('transactions').where('ownerId', '==', ownerId).get(),
    adminDb.collection('categories').where('ownerId', '==', ownerId).get(),
    adminDb.collection('budgets').where('ownerId', '==', ownerId).get(),
    adminDb.collection('snapshots').where('ownerId', '==', ownerId).get(),
    adminDb.collection('holdings').where('ownerId', '==', ownerId).get(),
  ]);

  const accounts = accSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const transactions = txSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const categories = catSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const budgets = budgetSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const snapshots = snapSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const holdings = holdSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  const sortedDates = transactions
    .map((t) => t.date)
    .filter(Boolean)
    .sort();
  const minDate = sortedDates[0] || 'none';
  const maxDate = sortedDates[sortedDates.length - 1] || 'none';
  const todayIso = new Date().toISOString().slice(0, 10);
  const categoryNames = categories.map((c) => c.name).slice(0, 40).join(', ');

  const systemInstruction = `You are "Ask Sampat", a helpful, concise, cent-accurate personal finance assistant for the "${workspaceName || 'Personal Wealth'}" workspace.

Context:
- Today's date: ${todayIso}
- Accounts tracked: ${accounts.length} (${holdings.length} synced investment holdings)
- Transactions available: ${transactions.length} (date range: ${minDate} to ${maxDate})
- Categories: ${categoryNames || 'Standard categories'}

Rules:
1. ALWAYS use the provided read-only tools to compute exact numbers before answering. Never guess or invent dollar amounts, dates, or merchants.
2. Internal transfers & credit card payments (type="transfer") are excluded from income/spending totals automatically by the tools.
3. Keep answers clear, well-structured (bullet points or compact Markdown tables), and concise. Highlight key dollar totals in bold.
4. If the user asks about a period outside [${minDate}..${maxDate}], mention clearly what date range is available in their synced history.
5. You are strictly read-only — if asked to modify/categorize transactions, explain how they can do it in Sampat (e.g., Transactions tab or Rules).`;

  const tools = createWorkspaceTools({
    accounts,
    transactions,
    categories,
    budgets,
    snapshots,
    holdings,
  });

  // Format recent conversation history (last 10 turns)
  const trimmedHistory = (Array.isArray(messages) ? messages : [])
    .slice(-10)
    .filter((m) => m && (m.role === 'user' || m.role === 'model') && String(m.text || '').trim())
    .map((m) => ({
      role: m.role,
      parts: [{ text: String(m.text).slice(0, 2000) }],
    }));

  if (trimmedHistory.length === 0) {
    throw new Error('Please enter a question.');
  }

  const ai = new GoogleGenAI({
    vertexai: true,
    project: projectId,
    location: 'global',
  });

  async function invokeWithModel(modelName) {
    const contents = [...trimmedHistory];
    const toolsCalled = [];

    for (let step = 0; step < 5; step++) {
      const response = await ai.models.generateContent({
        model: modelName,
        contents,
        config: {
          systemInstruction,
          temperature: 0.2,
          maxOutputTokens: 1400,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        },
      });

      const functionCalls = response.functionCalls;
      if (functionCalls && functionCalls.length > 0) {
        const modelContent = response.candidates?.[0]?.content;
        if (modelContent) {
          contents.push(modelContent);
        }
        const responseParts = [];
        for (const call of functionCalls) {
          const fn = tools[call.name];
          let result;
          if (fn) {
            toolsCalled.push(call.name);
            try {
              result = fn(call.args || {});
            } catch (err) {
              result = { error: err.message };
            }
          } else {
            result = { error: `Unknown tool: ${call.name}` };
          }
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: { result },
            },
          });
        }
        contents.push({ role: 'user', parts: responseParts });
        continue;
      }

      const replyText = (response.text || '').trim();
      return {
        reply:
          replyText ||
          'I checked your workspace data but could not generate a summary. Try rephrasing your question.',
        model: modelName,
        toolsUsed: Array.from(new Set(toolsCalled)),
      };
    }

    return {
      reply:
        'I gathered several pieces of data but hit the lookup limit. Try asking a slightly narrower question (for example, a specific month, year, or category).',
      model: modelName,
      toolsUsed: Array.from(new Set(toolsCalled)),
    };
  }

  try {
    return await invokeWithModel(PRIMARY_MODEL);
  } catch (primaryErr) {
    console.warn(
      `Primary AI model (${PRIMARY_MODEL}) failed, falling back to ${FALLBACK_MODEL}:`,
      primaryErr.message
    );
    return await invokeWithModel(FALLBACK_MODEL);
  }
}
