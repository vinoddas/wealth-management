import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import {
  computeLiveWealthFromDocs,
  getPacificDateParts,
  getSmtpConfig,
} from './monthlySummaryService.js';

const APP_PUBLIC_URL = (process.env.APP_PUBLIC_URL || 'https://sampat.cloud.run').replace(/\/+$/, '');

export const DEFAULT_ALERT_RULES = {
  largeTransaction: { enabled: true, email: true, thresholdDollars: 500 },
  bankReauth: { enabled: true, email: true },
  lowCash: { enabled: true, email: true, thresholdDollars: 5000 },
  duplicateCharge: { enabled: true, email: true },
  netWorthSwing: { enabled: true, email: false, thresholdPercent: 3 },
  highCreditCard: { enabled: true, email: true, thresholdDollars: 7000 },
  needsReviewWeekly: { enabled: true, email: false, minCount: 10 },
  recurringHike: { enabled: true, email: true, minIncreasePercent: 15, minIncreaseDollars: 5 },
};

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeAlertRules(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    largeTransaction: {
      enabled: r.largeTransaction?.enabled !== undefined ? Boolean(r.largeTransaction.enabled) : true,
      email: r.largeTransaction?.email !== undefined ? Boolean(r.largeTransaction.email) : true,
      thresholdDollars: clampNum(r.largeTransaction?.thresholdDollars, 25, 1000000, 500),
    },
    bankReauth: {
      enabled: r.bankReauth?.enabled !== undefined ? Boolean(r.bankReauth.enabled) : true,
      email: r.bankReauth?.email !== undefined ? Boolean(r.bankReauth.email) : true,
    },
    lowCash: {
      enabled: r.lowCash?.enabled !== undefined ? Boolean(r.lowCash.enabled) : true,
      email: r.lowCash?.email !== undefined ? Boolean(r.lowCash.email) : true,
      thresholdDollars: clampNum(r.lowCash?.thresholdDollars, 0, 10000000, 5000),
    },
    duplicateCharge: {
      enabled: r.duplicateCharge?.enabled !== undefined ? Boolean(r.duplicateCharge.enabled) : true,
      email: r.duplicateCharge?.email !== undefined ? Boolean(r.duplicateCharge.email) : true,
    },
    netWorthSwing: {
      enabled: r.netWorthSwing?.enabled !== undefined ? Boolean(r.netWorthSwing.enabled) : true,
      email: r.netWorthSwing?.email !== undefined ? Boolean(r.netWorthSwing.email) : false,
      thresholdPercent: clampNum(r.netWorthSwing?.thresholdPercent, 1, 50, 3),
    },
    highCreditCard: {
      enabled: r.highCreditCard?.enabled !== undefined ? Boolean(r.highCreditCard.enabled) : true,
      email: r.highCreditCard?.email !== undefined ? Boolean(r.highCreditCard.email) : true,
      thresholdDollars: clampNum(r.highCreditCard?.thresholdDollars, 100, 1000000, 7000),
    },
    needsReviewWeekly: {
      enabled: r.needsReviewWeekly?.enabled !== undefined ? Boolean(r.needsReviewWeekly.enabled) : true,
      email: r.needsReviewWeekly?.email !== undefined ? Boolean(r.needsReviewWeekly.email) : false,
      minCount: clampNum(r.needsReviewWeekly?.minCount, 1, 500, 10),
    },
    recurringHike: {
      enabled: r.recurringHike?.enabled !== undefined ? Boolean(r.recurringHike.enabled) : true,
      email: r.recurringHike?.email !== undefined ? Boolean(r.recurringHike.email) : true,
      minIncreasePercent: clampNum(r.recurringHike?.minIncreasePercent, 5, 200, 15),
      minIncreaseDollars: clampNum(r.recurringHike?.minIncreaseDollars, 1, 10000, 5),
    },
  };
}

export function createDefaultMemberAlertPref(email) {
  return {
    email: String(email || '').trim().toLowerCase(),
    inAppEnabled: true,
    emailEnabled: false, // Default OFF per user request
    rules: normalizeAlertRules(),
  };
}

export function normalizeAlertsConfig(raw) {
  const rawPrefs = Array.isArray(raw?.memberPrefs) ? raw.memberPrefs : [];
  const seen = new Set();
  const memberPrefs = [];
  for (const item of rawPrefs) {
    const email = String(item?.email || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    memberPrefs.push({
      email,
      inAppEnabled: item?.inAppEnabled !== undefined ? Boolean(item.inAppEnabled) : true,
      emailEnabled: Boolean(item?.emailEnabled),
      rules: normalizeAlertRules(item?.rules),
    });
  }
  return { memberPrefs };
}

function getIsoWeekKey(now = new Date()) {
  const pt = getPacificDateParts(now);
  const d = new Date(Date.UTC(pt.year, pt.month - 1, pt.day));
  const dayNum = d.getUTCDay() || 7; // 1..7 (Mon..Sun)
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function isSundayPacific(now = new Date()) {
  const wd = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
  }).format(now);
  return wd === 'Sun';
}

function fmtUsd(cents, decimals = false) {
  const abs = Math.abs(Number(cents || 0)) / 100;
  const str = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  });
  return `${cents < 0 ? '-$' : '$'}${str}`;
}

function fmtSignedUsd(cents) {
  const num = Math.round(Number(cents || 0));
  const abs = Math.abs(num) / 100;
  const str = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  return `${num >= 0 ? '+$' : '-$'}${str}`;
}

function normalizeMerchantKey(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\b(INC|LLC|CORP|CO|LTD|COM|ONLINE|PAYMENT|POS|PURCHASE|DEBIT|CARD)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildAlertDocId(ownerId, recipientEmail, dedupeKey) {
  const hash = crypto
    .createHash('sha256')
    .update(`${ownerId}|${recipientEmail}|${dedupeKey}`)
    .digest('hex')
    .slice(0, 28);
  return `al_${hash}`;
}

const CC_PAYMENT_UNIVERSAL_RE =
  /\b(credit\s*card\s*(pay(ment)?|pmt|pymt|autopay|auto[\s-]*pay|bill|e-?pay(ment)?)|(cc|card)\s*(pay(ment)?|pmt|pymt|autopay|auto[\s-]*pay|e-?pay(ment)?)|crcardpmt|cardmember\s*serv|payment\s*[-–—]?\s*thank\s*you|thank\s*you\s*payment|autopay\s*(pymt|payment)|automatic\s*payment\s*[-–—]?\s*thank|online\s*payment\s*[-–—]?\s*thank|mobile\s*payment\s*[-–—]?\s*thank|electronic\s*payment\s*received|amex\s*e-?payment|chase\s*credit\s*crd|citi\s*card\s*online|citicards?\s*(autopay|payment|online|bill)|capital\s*one\s*(crcardpmt|mobile\s*pmt|online\s*pmt|autopay)|applecard\s*gsbank|discover\s*e-?payment|barclaycard\s*(us|payment|autopay)|bank\s*of\s*america\s*credit\s*card)\b/i;

const CC_ISSUER_BANK_RE =
  /\b(chase|amex|american\s*express|citi|citibank|citicards?|capital\s*one|discover|barclay(s|card)?|wells\s*fargo|bank\s*of\s*america|bofa|us\s*bank|robinhood\s*(gold|credit|card)|apple\s*card|applecard|goldman\s*sachs|bilt|synchrony|sofi\s*(credit|card)|marcus|elan|fidelity\s*rewards|hsbc\s*(credit|card)|td\s*card|pnc\s*card|usaa\s*credit)\b/i;

const PAYMENT_KEYWORD_RE =
  /\b(e-?pay(ment)?|autopay|auto[\s-]*pay|payment|pmt|pymt|bill\s*pay|ach\s*(pmt|pymt|debit)|crd|credit\s*card|card\s*(pmt|pymt|pay)|crcardpmt)\b/i;

const CC_ACCOUNT_PAYMENT_RE =
  /^\s*(online\s+|mobile\s+|automatic\s+|autopay\s+|ach\s+|electronic\s+)?(payment|autopay|pymt|pmt)\b|\b(payment\s*[-–—]?\s*thank\s*you|autopay\s*payment|electronic\s*payment\s*received)\b/i;

const MORTGAGE_EXPLICIT_RE =
  /\b(mortgage|mortg|mtg|home\s*loan|home\s*mtg|home\s*finance|home\s*lending|home\s*servicing|escrow)\b/i;

const MORTGAGE_SERVICER_RE =
  /\b(mr\.?\s*cooper|nationstar|rocket\s*m(or)?tg|quicken\s*loans?|loandepot|pennymac|freedom\s*m(or)?tg|shellpoint|newrez|cenlar|caliber\s*home|guild\s*m(or)?tg|flagstar|dovenmuehle|phh\s*m(or)?tg|roundpoint|carrington\s*m(or)?tg|united\s*wholesale|better\s*m(or)?tg|cmg\s*m(or)?tg|lakeview\s*loan|ocwen|select\s*portfolio\s*serv|chase\s*home|wells\s*fargo\s*home|bank\s*of\s*america\s*home|bofa\s*home|us\s*bank\s*home|citimortgage|citi\s*m(or)?tg|first\s*republic\s*(home|m(or)?tg)|pnc\s*m(or)?tg|truist\s*m(or)?tg|citizens\s*one\s*home|navy\s*federal\s*m(or)?tg|provident\s*funding|crosscountry\s*m(or)?tg|movement\s*m(or)?tg|fairway\s*indep|guaranteed\s*rate|arvest\s*central\s*m|fay\s*servicing|sps\s*servicing|bsi\s*financial|servbank|valon\s*m(or)?tg)\b/i;

const HOUSING_BANK_LOAN_RE =
  /\b(mortgage|mortg|mtg|loan|servicing|servicer|lending|funding|escrow|home\s*(fin|lend|bank|loan)|credit\s*union|cu|chase|wells\s*fargo|bank\s*of\s*america|bofa|first\s*republic|us\s*bank|pnc|citi|truist|flagstar)\b/i;

/**
 * Determine whether a transaction should be eligible for a Large Charge alert.
 * Only credit card charges (Credit Cards group) and bank withdrawals (Cash group) qualify;
 * internal transfers, credit card payments, and mortgage payments are excluded.
 */
export function isEligibleForLargeChargeAlert(
  tx,
  { accountMap = new Map(), categoryMap = new Map(), creditCardInstitutions = [] } = {}
) {
  if (!tx || tx.type !== 'expense' || tx.pending) return false;
  if (Number(tx.amountCents || 0) >= 0) return false;
  if (tx.transferPairId) return false;

  const acc = accountMap.get(tx.accountId);
  if (acc && acc.group !== 'Credit Cards' && acc.group !== 'Cash') {
    return false;
  }
  const isBankAccount = acc?.group === 'Cash';
  const isCreditCard = acc?.group === 'Credit Cards';

  // Category-level exclusions (transfers, credit card payments, mortgage categories)
  const catSlug = String(tx.categoryId || '').trim().toLowerCase();
  const cat = categoryMap.get(tx.categoryId);
  if (
    catSlug === 'cc_payment' ||
    catSlug === 'inv_transfer' ||
    cat?.defaultType === 'transfer' ||
    String(cat?.group || '').toLowerCase() === 'transfers'
  ) {
    return false;
  }
  const catText = `${catSlug} ${cat?.name || ''}`;
  if (
    /credit\s*card\s*(pay(ment)?|pmt|pymt|bill)|cc[\s_-]*pay(ment)?|card\s*payment/i.test(catText) ||
    /\bmortgage\b|\bhome\s*loan\b/i.test(catText)
  ) {
    return false;
  }

  const text = `${tx.merchant || ''} ${tx.rawName || ''} ${tx.notes || ''}`.trim();
  const lowerText = text.toLowerCase();

  // Exclude credit card payments
  if (CC_PAYMENT_UNIVERSAL_RE.test(text)) return false;
  if (isCreditCard && CC_ACCOUNT_PAYMENT_RE.test(text)) return false;
  if (!isCreditCard) {
    if (CC_ISSUER_BANK_RE.test(text) && PAYMENT_KEYWORD_RE.test(text)) return false;
    if (
      isBankAccount &&
      creditCardInstitutions.length > 0 &&
      PAYMENT_KEYWORD_RE.test(text) &&
      creditCardInstitutions.some((inst) => lowerText.includes(inst))
    ) {
      return false;
    }
  }

  // Exclude mortgage payments
  if (MORTGAGE_EXPLICIT_RE.test(text)) return false;
  if (!isCreditCard && MORTGAGE_SERVICER_RE.test(text)) return false;
  if (isBankAccount && catSlug === 'housing' && HOUSING_BANK_LOAN_RE.test(text)) return false;

  return true;
}

function buildLargeChargeFilterContext(accounts, categories = []) {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const categoryMap = new Map(categories.map((c) => [c.slug, c]));
  const instSet = new Set();
  for (const a of accounts) {
    if (a.group !== 'Credit Cards') continue;
    const inst = String(a.institution || '').trim().toLowerCase();
    if (inst.length >= 4) instSet.add(inst);
    const name = String(a.name || '').trim().toLowerCase();
    if (name.length >= 4) instSet.add(name);
  }
  return {
    accountMap,
    categoryMap,
    creditCardInstitutions: Array.from(instSet),
  };
}

/**
 * Evaluate all 8 selected alerts for one member's personalized preferences.
 * Returns candidate alerts: { type, severity, title, message, actionTab, actionFilter, dedupeKey, shouldEmail }
 */
function computeCandidateAlertsForMember(
  { accounts, connections, transactions, categories = [], snapshots, liveWealth, todayStr, weekKey, isSunday, forceWeekly },
  memberPref
) {
  const rules = memberPref.rules;
  const candidates = [];
  const filterCtx = buildLargeChargeFilterContext(accounts, categories);
  const { accountMap } = filterCtx;

  const cutoff14Ms = Date.parse(`${todayStr}T12:00:00Z`) - 14 * 86400000;
  const recentExpenses = transactions.filter((t) => {
    if (t.type !== 'expense' || t.pending) return false;
    const ms = Date.parse(`${t.date}T12:00:00Z`);
    return Number.isFinite(ms) && ms >= cutoff14Ms;
  });

  // 1. Large Charge / Bank Withdrawal Alert (excludes credit card payments, mortgage payments, and transfers)
  if (rules.largeTransaction.enabled) {
    const minCents = rules.largeTransaction.thresholdDollars * 100;
    for (const tx of recentExpenses) {
      if (!isEligibleForLargeChargeAlert(tx, filterCtx)) continue;
      const absCents = Math.abs(Number(tx.amountCents || 0));
      if (absCents >= minCents) {
        const acc = accountMap.get(tx.accountId);
        const accName = acc?.name || 'Account';
        const isBank = acc?.group === 'Cash';
        candidates.push({
          type: 'largeTransaction',
          severity: absCents >= minCents * 2 ? 'urgent' : 'warning',
          title: `${isBank ? 'Large bank withdrawal' : 'Large charge'}: ${fmtUsd(absCents, true)} at ${tx.merchant}`,
          message: `Posted on ${tx.date} ${isBank ? 'from' : 'on'} ${accName} (above your ${fmtUsd(minCents)} threshold).`,
          actionTab: 'transactions',
          actionFilter: null,
          dedupeKey: `large_tx_${tx.id}`,
          shouldEmail: memberPref.emailEnabled && rules.largeTransaction.email,
        });
      }
    }
  }

  // 3. Bank Re-Authentication Needed
  if (rules.bankReauth.enabled) {
    const flaggedConns = new Map();
    for (const c of connections) {
      if (c.status === 'needs_reauth') {
        flaggedConns.set(c.id, c.institutionName || 'Linked Institution');
      }
    }
    for (const a of accounts) {
      if (a.status === 'needs_reauth') {
        const key = a.connectionId || a.institution || a.id;
        if (!flaggedConns.has(key)) flaggedConns.set(key, a.institution || a.name);
      }
    }
    for (const [connKey, instName] of flaggedConns.entries()) {
      candidates.push({
        type: 'bankReauth',
        severity: 'urgent',
        title: `${instName} needs re-authentication`,
        message: `Your ${instName} connection paused syncing. Reconnect under Accounts to resume updates without duplicating transactions.`,
        actionTab: 'accounts',
        actionFilter: null,
        dedupeKey: `reauth_${connKey}_${weekKey}`,
        shouldEmail: memberPref.emailEnabled && rules.bankReauth.email,
      });
    }
  }

  // 4. Low Cash Balance Floor
  if (rules.lowCash.enabled) {
    const cashAccounts = accounts.filter(
      (a) => a.group === 'Cash' && a.includeInNetWorth !== false
    );
    const floorCents = rules.lowCash.thresholdDollars * 100;
    if (cashAccounts.length > 0 && liveWealth.cashCents < floorCents) {
      candidates.push({
        type: 'lowCash',
        severity: 'warning',
        title: `Low cash balance: ${fmtUsd(liveWealth.cashCents)}`,
        message: `Total checking & savings across ${cashAccounts.length} ${cashAccounts.length === 1 ? 'account' : 'accounts'} is below your ${fmtUsd(floorCents)} floor.`,
        actionTab: 'accounts',
        actionFilter: null,
        dedupeKey: `low_cash_${weekKey}`,
        shouldEmail: memberPref.emailEnabled && rules.lowCash.email,
      });
    }
  }

  // 5. Possible Duplicate Charge
  if (rules.duplicateCharge.enabled) {
    const eligible = recentExpenses.filter((t) => !t.isSplit);
    const seenPairs = new Set();
    for (let i = 0; i < eligible.length; i++) {
      for (let j = i + 1; j < eligible.length; j++) {
        const a = eligible[i];
        const b = eligible[j];
        if (a.accountId !== b.accountId) continue;
        const amtA = Math.abs(Number(a.amountCents || 0));
        const amtB = Math.abs(Number(b.amountCents || 0));
        if (amtA !== amtB || amtA < 500) continue; // Ignore sub-$5 micro-charges
        const mA = normalizeMerchantKey(a.merchant);
        const mB = normalizeMerchantKey(b.merchant);
        if (!mA || mA !== mB) continue;
        const diffDays = Math.abs(
          (Date.parse(`${a.date}T12:00:00Z`) - Date.parse(`${b.date}T12:00:00Z`)) / 86400000
        );
        if (diffDays <= 3) {
          const pairIds = [a.id, b.id].sort();
          const pairKey = pairIds.join('_');
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const accName = accountMap.get(a.accountId)?.name || 'Account';
          candidates.push({
            type: 'duplicateCharge',
            severity: 'warning',
            title: `Possible duplicate: ${fmtUsd(amtA, true)} at ${a.merchant}`,
            message: `Two identical ${fmtUsd(amtA, true)} charges posted on ${accName} (${a.date} & ${b.date}).`,
            actionTab: 'transactions',
            actionFilter: null,
            dedupeKey: `dup_${pairKey}`,
            shouldEmail: memberPref.emailEnabled && rules.duplicateCharge.email,
          });
        }
      }
    }
  }

  // 6. Significant Net Worth Swing
  if (rules.netWorthSwing.enabled && accounts.length > 0) {
    const priorSnaps = snapshots
      .filter((s) => s.date && s.date < todayStr)
      .sort((a, b) => b.date.localeCompare(a.date));
    const cutoff10Ms = Date.parse(`${todayStr}T12:00:00Z`) - 10 * 86400000;
    const refSnap = priorSnaps.find((s) => Date.parse(`${s.date}T12:00:00Z`) >= cutoff10Ms);
    if (refSnap && refSnap.netWorthCents !== 0) {
      const deltaCents = liveWealth.netWorthCents - refSnap.netWorthCents;
      const pct = (deltaCents / Math.abs(refSnap.netWorthCents)) * 100;
      if (Math.abs(pct) >= rules.netWorthSwing.thresholdPercent) {
        const up = deltaCents >= 0;
        candidates.push({
          type: 'netWorthSwing',
          severity: up ? 'info' : 'warning',
          title: `Net worth ${up ? 'up' : 'down'} ${up ? '+' : ''}${pct.toFixed(1)}% (${fmtSignedUsd(deltaCents)})`,
          message: `Moved from ${fmtUsd(refSnap.netWorthCents)} (${refSnap.date}) to ${fmtUsd(liveWealth.netWorthCents)} today.`,
          actionTab: 'overview',
          actionFilter: null,
          dedupeKey: `nw_swing_${weekKey}`,
          shouldEmail: memberPref.emailEnabled && rules.netWorthSwing.email,
        });
      }
    }
  }

  // 7. High Credit Card Balance (default $7,000)
  if (rules.highCreditCard.enabled) {
    const ccAccounts = accounts.filter(
      (a) => a.group === 'Credit Cards' && a.includeInNetWorth !== false
    );
    const capCents = rules.highCreditCard.thresholdDollars * 100;
    if (ccAccounts.length > 0 && liveWealth.creditCents >= capCents) {
      candidates.push({
        type: 'highCreditCard',
        severity: 'warning',
        title: `Credit card balance reached ${fmtUsd(liveWealth.creditCents)}`,
        message: `Combined balance across ${ccAccounts.length} credit ${ccAccounts.length === 1 ? 'card' : 'cards'} exceeded your ${fmtUsd(capCents)} alert cap.`,
        actionTab: 'accounts',
        actionFilter: null,
        dedupeKey: `high_cc_${weekKey}`,
        shouldEmail: memberPref.emailEnabled && rules.highCreditCard.email,
      });
    }
  }

  // 8. Weekly Needs Review Nudge (Sundays or explicit manual check)
  if (rules.needsReviewWeekly.enabled && (isSunday || forceWeekly)) {
    const unreviewedCount = transactions.filter((t) => !t.reviewed).length;
    if (unreviewedCount >= rules.needsReviewWeekly.minCount) {
      candidates.push({
        type: 'needsReviewWeekly',
        severity: 'info',
        title: `${unreviewedCount} transactions waiting for review`,
        message: `You have ${unreviewedCount} unreviewed transactions in Sampat (threshold: ${rules.needsReviewWeekly.minCount}+). Take a minute to categorize them.`,
        actionTab: 'transactions',
        actionFilter: 'needs_review',
        dedupeKey: `needs_review_${weekKey}`,
        shouldEmail: memberPref.emailEnabled && rules.needsReviewWeekly.email,
      });
    }
  }

  // 9. Recurring / Subscription Price Hike
  if (rules.recurringHike.enabled) {
    // Build historical monthly baselines per merchant (excluding the current tx's month)
    const historyByMerchant = new Map();
    for (const t of transactions) {
      if (t.type !== 'expense' || t.pending || t.isSplit) continue;
      const mk = normalizeMerchantKey(t.merchant);
      if (!mk || mk.length < 3) continue;
      if (!historyByMerchant.has(mk)) historyByMerchant.set(mk, []);
      historyByMerchant.get(mk).push(t);
    }

    const minIncPct = rules.recurringHike.minIncreasePercent;
    const minIncCents = rules.recurringHike.minIncreaseDollars * 100;

    for (const tx of recentExpenses) {
      if (tx.isSplit) continue;
      const mk = normalizeMerchantKey(tx.merchant);
      const allForMerchant = historyByMerchant.get(mk) || [];
      const prior = allForMerchant.filter((p) => p.id !== tx.id && p.monthKey < tx.monthKey);
      const distinctMonths = new Set(prior.map((p) => p.monthKey));
      if (distinctMonths.size < 2) continue;

      const priorAmounts = prior.map((p) => Math.abs(Number(p.amountCents || 0))).filter((v) => v > 0);
      if (priorAmounts.length < 2) continue;

      const baseMedian = median(priorAmounts);
      if (baseMedian < 300) continue; // Ignore tiny sub-$3 items

      // Verify it's actually a consistent recurring bill (prior charges within +/- 25% of median)
      const isConsistent = priorAmounts.every(
        (amt) => Math.abs(amt - baseMedian) / baseMedian <= 0.25
      );
      if (!isConsistent) continue;

      const curAmt = Math.abs(Number(tx.amountCents || 0));
      const diffCents = curAmt - baseMedian;
      const diffPct = (diffCents / baseMedian) * 100;
      if (diffCents >= minIncCents && diffPct >= minIncPct) {
        candidates.push({
          type: 'recurringHike',
          severity: 'warning',
          title: `Price increase: ${tx.merchant} rose to ${fmtUsd(curAmt, true)}`,
          message: `Charged ${fmtUsd(curAmt, true)} on ${tx.date}, up +${diffPct.toFixed(0)}% (+${fmtUsd(diffCents, true)}) vs. your usual ${fmtUsd(baseMedian, true)} across ${distinctMonths.size} prior months.`,
          actionTab: 'transactions',
          actionFilter: null,
          dedupeKey: `hike_${tx.id}`,
          shouldEmail: memberPref.emailEnabled && rules.recurringHike.email,
        });
      }
    }
  }

  return candidates;
}

export function renderAlertDigestEmailHtml(alerts, { isTest = false } = {}) {
  const severityStyles = {
    urgent: { bg: '#fef2f2', border: '#fecaca', text: '#dc2626', label: 'URGENT' },
    warning: { bg: '#fffbeb', border: '#fde68a', text: '#d97706', label: 'HEADS UP' },
    info: { bg: '#eff6ff', border: '#bfdbfe', text: '#2563eb', label: 'UPDATE' },
  };

  const rowsHtml = alerts
    .map((a) => {
      const s = severityStyles[a.severity] || severityStyles.info;
      return `
        <div style="background-color:#ffffff; border:1px solid #e2e8f0; border-left:4px solid ${s.text}; border-radius:10px; padding:14px 16px; margin-bottom:12px;">
          <div style="margin-bottom:4px;">
            <span style="display:inline-block; background-color:${s.bg}; color:${s.text}; border:1px solid ${s.border}; font-size:10px; font-weight:700; letter-spacing:0.04em; padding:2px 7px; border-radius:999px;">${s.label}</span>
          </div>
          <div style="font-size:14px; font-weight:700; color:#0f172a; margin-top:4px;">${escapeHtml(a.title)}</div>
          <div style="font-size:12px; color:#475569; margin-top:4px; line-height:1.5;">${escapeHtml(a.message)}</div>
        </div>
      `;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sampat Alerts</title>
</head>
<body style="margin:0; padding:0; background-color:#f1f5f9; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color:#0f172a;">
  <div style="max-width:600px; margin:0 auto; padding:20px 14px;">
    <div style="background-color:#ffffff; border:1px solid #e2e8f0; border-radius:16px; overflow:hidden;">
      <div style="background:linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding:20px 24px; color:#ffffff;">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
          <tr>
            <td style="vertical-align:middle;">
              <table cellpadding="0" cellspacing="0" role="presentation">
                <tr>
                  <td style="width:34px; height:34px; background-color:#2563eb; border-radius:9px; text-align:center; vertical-align:middle; font-weight:800; font-size:17px; color:#ffffff;">S</td>
                  <td style="padding-left:12px; vertical-align:middle;">
                    <div style="font-size:16px; font-weight:700; color:#ffffff; line-height:1.2;">Sampat Alerts${isTest ? ' (Test)' : ''}</div>
                    <div style="font-size:12px; color:#94a3b8; margin-top:2px;">${alerts.length} new ${alerts.length === 1 ? 'alert' : 'alerts'} detected on your accounts</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </div>

      <div style="padding:22px 24px;">
        ${rowsHtml}

        <div style="text-align:center; margin-top:20px;">
          <a href="${escapeHtml(APP_PUBLIC_URL)}" target="_blank" rel="noopener noreferrer" style="display:inline-block; background-color:#2563eb; color:#ffffff; text-decoration:none; font-size:13px; font-weight:600; padding:11px 22px; border-radius:10px;">
            Review in Sampat &rarr;
          </a>
        </div>
      </div>

      <div style="background-color:#f8fafc; border-top:1px solid #e2e8f0; padding:16px 24px; text-align:center; font-size:12px; color:#64748b; line-height:1.5;">
        Manage alert thresholds or turn off alert emails anytime under <strong>Settings &rarr; Alerts</strong> at
        <a href="${escapeHtml(APP_PUBLIC_URL)}" target="_blank" rel="noopener noreferrer" style="color:#2563eb; text-decoration:none;">${escapeHtml(APP_PUBLIC_URL.replace(/^https?:\/\//, ''))}</a>.
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function renderAlertDigestEmailText(alerts, { isTest = false } = {}) {
  const lines = [
    `Sampat Alerts${isTest ? ' (Test)' : ''} — ${alerts.length} new ${alerts.length === 1 ? 'alert' : 'alerts'}`,
    '',
    ...alerts.flatMap((a) => [`[${String(a.severity || 'info').toUpperCase()}] ${a.title}`, `  ${a.message}`, '']),
    `Review in Sampat: ${APP_PUBLIC_URL}`,
  ];
  return lines.join('\n');
}

export async function sendAlertDigestEmail({ to, alerts, isTest = false, fallbackOwnerEmail = '' }) {
  const smtp = getSmtpConfig(fallbackOwnerEmail);
  if (!smtp.configured) {
    const err = new Error('Gmail SMTP is not configured on the server yet.');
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

  const subject =
    alerts.length === 1
      ? `Sampat Alert${isTest ? ' (Test)' : ''}: ${alerts[0].title}`
      : `Sampat Alerts${isTest ? ' (Test)' : ''}: ${alerts.length} new items need your attention`;

  const info = await transporter.sendMail({
    from: `"Sampat" <${smtp.user}>`,
    to,
    subject,
    text: renderAlertDigestEmailText(alerts, { isTest }),
    html: renderAlertDigestEmailHtml(alerts, { isTest }),
  });

  return { messageId: info.messageId };
}

/**
 * Evaluate alerts for a workspace (either for one targetEmail or all authorized workspace members).
 * Persists new deduplicated alerts in /alerts and sends batched digest emails to opted-in members.
 */
export async function evaluateWorkspaceAlerts(
  adminDb,
  ownerId,
  {
    targetEmail = null,
    fallbackOwnerEmail = '',
    forceWeekly = false,
    sendEmails = true,
  } = {}
) {
  const [wsDoc, accSnap, connSnap, txSnap, catSnap, snapSnap, existingAlertsSnap] = await Promise.all([
    adminDb.collection('workspaces').doc(ownerId).get(),
    adminDb.collection('accounts').where('ownerId', '==', ownerId).get(),
    adminDb.collection('plaidConnections').where('ownerId', '==', ownerId).get(),
    adminDb.collection('transactions').where('ownerId', '==', ownerId).get(),
    adminDb.collection('categories').where('ownerId', '==', ownerId).get(),
    adminDb.collection('snapshots').where('ownerId', '==', ownerId).get(),
    adminDb.collection('alerts').where('ownerId', '==', ownerId).get(),
  ]);

  const wsData = wsDoc.exists ? wsDoc.data() : {};
  const ownerEmail = (wsData.ownerEmail || fallbackOwnerEmail || '').trim().toLowerCase();
  const shared = Array.isArray(wsData.sharedWithEmails)
    ? wsData.sharedWithEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
    : [];
  const authorizedEmails = Array.from(new Set([ownerEmail, ...shared].filter(Boolean)));
  const recipientsToEvaluate = targetEmail
    ? authorizedEmails.filter((e) => e === targetEmail.trim().toLowerCase())
    : authorizedEmails;

  if (recipientsToEvaluate.length === 0) {
    return { createdCount: 0, emailedCount: 0 };
  }

  const cfg = normalizeAlertsConfig(wsData.alertSettings);
  const prefMap = new Map(cfg.memberPrefs.map((p) => [p.email, p]));

  const accounts = accSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const connections = connSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const transactions = txSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const categories = catSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const snapshots = snapSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const liveWealth = computeLiveWealthFromDocs(accSnap.docs);

  const txMap = new Map(transactions.map((t) => [t.id, t]));
  const filterCtx = buildLargeChargeFilterContext(accounts, categories);
  const existingAlertIds = new Set(existingAlertsSnap.docs.map((d) => d.id));
  const recipientsSet = new Set(recipientsToEvaluate);

  // Auto-dismiss existing active largeTransaction alerts whose underlying transaction is now excluded
  // (e.g., credit card payments, mortgage payments, or transactions reclassified as transfers).
  const staleLargeAlertRefs = [];
  for (const docSnap of existingAlertsSnap.docs) {
    const a = docSnap.data();
    if (a.dismissed || a.type !== 'largeTransaction') continue;
    const recip = String(a.recipientEmail || '').trim().toLowerCase();
    if (!recipientsSet.has(recip)) continue;
    const dk = String(a.dedupeKey || '');
    if (!dk.startsWith('large_tx_')) continue;
    const txId = dk.slice('large_tx_'.length);
    const tx = txMap.get(txId);
    if (tx && !isEligibleForLargeChargeAlert(tx, filterCtx)) {
      staleLargeAlertRefs.push(docSnap.ref);
    }
  }
  if (staleLargeAlertRefs.length > 0) {
    for (let i = 0; i < staleLargeAlertRefs.length; i += 400) {
      const batch = adminDb.batch();
      for (const ref of staleLargeAlertRefs.slice(i, i + 400)) {
        batch.update(ref, { dismissed: true, read: true });
      }
      await batch.commit();
    }
  }

  const now = new Date();
  const pt = getPacificDateParts(now);
  const todayStr = `${pt.year}-${String(pt.month).padStart(2, '0')}-${String(pt.day).padStart(2, '0')}`;
  const weekKey = getIsoWeekKey(now);
  const isSunday = isSundayPacific(now);
  const nowIso = now.toISOString();
  const smtp = getSmtpConfig(ownerEmail || fallbackOwnerEmail);

  let createdCount = 0;
  let emailedCount = 0;

  for (const email of recipientsToEvaluate) {
    const pref = prefMap.get(email) || createDefaultMemberAlertPref(email);
    if (!pref.inAppEnabled && !pref.emailEnabled) continue;

    const candidates = computeCandidateAlertsForMember(
      { accounts, connections, transactions, categories, snapshots, liveWealth, todayStr, weekKey, isSunday, forceWeekly },
      pref
    );
    if (candidates.length === 0) continue;

    const newlyCreatedForEmail = [];

    for (const c of candidates) {
      const docId = buildAlertDocId(ownerId, email, c.dedupeKey);
      if (existingAlertIds.has(docId)) continue;
      const ref = adminDb.collection('alerts').doc(docId);

      const record = {
        ownerId,
        recipientEmail: email,
        type: c.type,
        severity: c.severity,
        title: c.title,
        message: c.message,
        actionTab: c.actionTab,
        actionFilter: c.actionFilter || null,
        dedupeKey: c.dedupeKey,
        read: !pref.inAppEnabled,
        dismissed: !pref.inAppEnabled,
        emailed: false,
        createdAt: nowIso,
      };
      await ref.set(record);
      existingAlertIds.add(docId);
      createdCount++;
      if (c.shouldEmail) {
        newlyCreatedForEmail.push({ id: docId, ref, ...record });
      }
    }

    if (sendEmails && smtp.configured && newlyCreatedForEmail.length > 0) {
      try {
        await sendAlertDigestEmail({
          to: email,
          alerts: newlyCreatedForEmail,
          fallbackOwnerEmail: ownerEmail || fallbackOwnerEmail,
        });
        const batch = adminDb.batch();
        for (const item of newlyCreatedForEmail) {
          batch.update(item.ref, { emailed: true });
        }
        await batch.commit();
        emailedCount += newlyCreatedForEmail.length;
      } catch (err) {
        console.error(`Failed sending alert digest to ${email}:`, err.message);
      }
    }
  }

  return { createdCount, emailedCount, cleanedCount: staleLargeAlertRefs.length };
}
