import type { Account, Transaction } from '../types';

export interface TransferPairMatch {
  pairKey: string;
  outflow: Transaction; // amountCents < 0 (money leaving fromAccount)
  inflow: Transaction; // amountCents > 0 (money arriving in toAccount)
  amountCents: number; // positive magnitude
  diffDays: number;
  status: 'linked' | 'already_transfers' | 'suggested';
  /** True when one leg is already transfer and the other is still expense/income */
  isOneSided: boolean;
  /** True when transfer/payment keywords or counterparty institution names match */
  hasStrongSignal: boolean;
}

export interface TransferAnalysis {
  /** Pairs ready to collapse visually (explicitly linked OR both already marked transfer) */
  collapsedPairs: TransferPairMatch[];
  /** Candidate pairs where at least one leg is still expense/income */
  suggestedPairs: TransferPairMatch[];
  /** Lookup txId -> its collapsed pair */
  collapsedPairByTxId: Map<string, TransferPairMatch>;
  /** Lookup txId -> its suggested pair */
  suggestedPairByTxId: Map<string, TransferPairMatch>;
}

const TRANSFER_KEYWORDS = [
  'transfer',
  'payment',
  'autopay',
  'auto pay',
  'pymt',
  'epay',
  'e-pay',
  'ach',
  'credit card',
  'card pmt',
  'thank you',
  'online pmt',
  'mobile pmt',
  'bill pay',
  'zelle',
  'venmo',
  'withdrawal',
  'deposit',
  'move money',
  'internal',
  'robinhood',
  'chase',
  'vanguard',
  'schwab',
  'fidelity',
  'amex',
  'american express',
  'citi',
  'capital one',
  'discover',
  'apple card',
  'bofa',
  'bank of america',
  'wells fargo',
  'marcus',
  'ally',
  'sofi',
  'betterment',
  'wealthfront',
];

function parseDateMs(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function hasTransferKeyword(tx: Transaction, counterpartyAccount?: Account): boolean {
  const hay = `${tx.merchant} ${tx.rawName} ${tx.notes}`.toLowerCase();
  if (TRANSFER_KEYWORDS.some((kw) => hay.includes(kw))) return true;
  if (counterpartyAccount) {
    const inst = counterpartyAccount.institution.trim().toLowerCase();
    const name = counterpartyAccount.name.trim().toLowerCase();
    if (inst.length >= 3 && hay.includes(inst)) return true;
    const firstWord = name.split(/\s+/)[0] || '';
    if (firstWord.length >= 4 && hay.includes(firstWord)) return true;
  }
  return false;
}

/**
 * Determine the best transfer category slug for a pair of accounts:
 * 'cc_payment' if either leg is a Credit Card or Loan, otherwise 'inv_transfer'.
 */
export function pickTransferCategoryId(
  outflow: Transaction,
  inflow: Transaction,
  accountMap: Map<string, Account>
): string {
  const fromAcc = accountMap.get(outflow.accountId);
  const toAcc = accountMap.get(inflow.accountId);
  const isDebtPayment =
    fromAcc?.group === 'Credit Cards' ||
    toAcc?.group === 'Credit Cards' ||
    fromAcc?.group === 'Loans' ||
    toAcc?.group === 'Loans';
  if (isDebtPayment) return 'cc_payment';
  if (outflow.categoryId === 'cc_payment' || inflow.categoryId === 'cc_payment') {
    return 'cc_payment';
  }
  return 'inv_transfer';
}

export function generateTransferPairId(outflowId: string, inflowId: string): string {
  const [a, b] = [outflowId, inflowId].sort();
  let hash = 2166136261;
  const raw = `${a}|${b}`;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `tp_${(hash >>> 0).toString(36)}_${Date.now().toString(36)}`;
}

/**
 * Smart transfer pair detector across distinct accounts within +/- maxDays (default 5 days).
 * 1. First collects explicitly linked pairs sharing a `transferPairId` (both legs type === 'transfer').
 * 2. Then greedily matches remaining opposite-sign transactions (amountCents === -other.amountCents)
 *    across distinct accounts within +/- maxDays:
 *    - Pairs where BOTH legs are already `transfer` -> `already_transfers` (collapsed immediately)
 *    - Pairs where ONE or NEITHER leg is `transfer` -> `suggested` (shown in smart banner & row badge)
 */
export function analyzeTransferPairs(
  transactions: Transaction[],
  accounts: Account[],
  maxDays = 5
): TransferAnalysis {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const collapsedPairs: TransferPairMatch[] = [];
  const suggestedPairs: TransferPairMatch[] = [];
  const collapsedPairByTxId = new Map<string, TransferPairMatch>();
  const suggestedPairByTxId = new Map<string, TransferPairMatch>();
  const claimedIds = new Set<string>();

  // 1. Explicitly linked pairs via shared transferPairId
  const byPairId = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (tx.transferPairId && tx.type === 'transfer') {
      const list = byPairId.get(tx.transferPairId) || [];
      list.push(tx);
      byPairId.set(tx.transferPairId, list);
    }
  }

  for (const [pairId, legs] of byPairId.entries()) {
    if (legs.length !== 2) continue;
    const [a, b] = legs;
    if (a.accountId === b.accountId) continue;
    const outflow = a.amountCents <= b.amountCents ? a : b;
    const inflow = outflow === a ? b : a;
    const diffDays = Math.abs(parseDateMs(outflow.date) - parseDateMs(inflow.date)) / 86400000;
    const match: TransferPairMatch = {
      pairKey: pairId,
      outflow,
      inflow,
      amountCents: Math.abs(outflow.amountCents),
      diffDays: Math.round(diffDays),
      status: 'linked',
      isOneSided: false,
      hasStrongSignal: true,
    };
    collapsedPairs.push(match);
    collapsedPairByTxId.set(outflow.id, match);
    collapsedPairByTxId.set(inflow.id, match);
    claimedIds.add(outflow.id);
    claimedIds.add(inflow.id);
  }

  // 2. Group remaining non-zero transactions by absolute amount for fast O(n) candidate generation
  const outflowsByAbs = new Map<number, Transaction[]>();
  const inflowsByAbs = new Map<number, Transaction[]>();

  for (const tx of transactions) {
    if (claimedIds.has(tx.id)) continue;
    if (tx.isSplit || tx.amountCents === 0) continue;
    const abs = Math.abs(tx.amountCents);
    if (tx.amountCents < 0) {
      const list = outflowsByAbs.get(abs) || [];
      list.push(tx);
      outflowsByAbs.set(abs, list);
    } else {
      const list = inflowsByAbs.get(abs) || [];
      list.push(tx);
      inflowsByAbs.set(abs, list);
    }
  }

  interface ScoredCandidate {
    outflow: Transaction;
    inflow: Transaction;
    diffDays: number;
    bothTransfer: boolean;
    oneTransfer: boolean;
    hasStrongSignal: boolean;
    score: number;
  }

  const candidates: ScoredCandidate[] = [];

  for (const [absAmount, outflows] of outflowsByAbs.entries()) {
    const inflows = inflowsByAbs.get(absAmount);
    if (!inflows || inflows.length === 0) continue;

    for (const outTx of outflows) {
      const outMs = parseDateMs(outTx.date);
      const fromAcc = accountMap.get(outTx.accountId);
      for (const inTx of inflows) {
        if (outTx.accountId === inTx.accountId) continue;
        const diffDays = Math.abs(outMs - parseDateMs(inTx.date)) / 86400000;
        if (diffDays > maxDays) continue;

        const bothTransfer = outTx.type === 'transfer' && inTx.type === 'transfer';
        const oneTransfer =
          !bothTransfer && (outTx.type === 'transfer' || inTx.type === 'transfer');

        const toAcc = accountMap.get(inTx.accountId);
        const isCreditOrLoanLeg =
          fromAcc?.group === 'Credit Cards' ||
          toAcc?.group === 'Credit Cards' ||
          fromAcc?.group === 'Loans' ||
          toAcc?.group === 'Loans';
        const keywordMatch =
          hasTransferKeyword(outTx, toAcc) || hasTransferKeyword(inTx, fromAcc);
        const hasStrongSignal = bothTransfer || oneTransfer || keywordMatch || isCreditOrLoanLeg;

        // Avoid noisy tiny non-transfer false positives (e.g. $2.50 coffee + $2.50 rebate)
        // unless at least one leg is already a transfer or carries a clear transfer signal
        if (!hasStrongSignal && absAmount < 1000) continue;

        let score = 0;
        if (bothTransfer) score += 1000;
        else if (oneTransfer) score += 600;
        if (keywordMatch) score += 200;
        if (isCreditOrLoanLeg) score += 100;
        score += (maxDays - diffDays) * 30;
        // Slight preference when outflow happens on or before inflow
        if (outMs <= parseDateMs(inTx.date)) score += 10;

        candidates.push({
          outflow: outTx,
          inflow: inTx,
          diffDays: Math.round(diffDays),
          bothTransfer,
          oneTransfer,
          hasStrongSignal,
          score,
        });
      }
    }
  }

  // Greedy 1-to-1 matching in descending score order
  candidates.sort((a, b) => b.score - a.score);

  for (const c of candidates) {
    if (claimedIds.has(c.outflow.id) || claimedIds.has(c.inflow.id)) continue;
    claimedIds.add(c.outflow.id);
    claimedIds.add(c.inflow.id);

    const pairKey = `auto_${[c.outflow.id, c.inflow.id].sort().join('__')}`;
    if (c.bothTransfer) {
      const match: TransferPairMatch = {
        pairKey,
        outflow: c.outflow,
        inflow: c.inflow,
        amountCents: Math.abs(c.outflow.amountCents),
        diffDays: c.diffDays,
        status: 'already_transfers',
        isOneSided: false,
        hasStrongSignal: true,
      };
      collapsedPairs.push(match);
      collapsedPairByTxId.set(c.outflow.id, match);
      collapsedPairByTxId.set(c.inflow.id, match);
    } else {
      const match: TransferPairMatch = {
        pairKey,
        outflow: c.outflow,
        inflow: c.inflow,
        amountCents: Math.abs(c.outflow.amountCents),
        diffDays: c.diffDays,
        status: 'suggested',
        isOneSided: c.oneTransfer,
        hasStrongSignal: c.hasStrongSignal,
      };
      suggestedPairs.push(match);
      suggestedPairByTxId.set(c.outflow.id, match);
      suggestedPairByTxId.set(c.inflow.id, match);
    }
  }

  // Sort suggested pairs newest-first
  suggestedPairs.sort((a, b) => b.outflow.date.localeCompare(a.outflow.date));

  return {
    collapsedPairs,
    suggestedPairs,
    collapsedPairByTxId,
    suggestedPairByTxId,
  };
}
