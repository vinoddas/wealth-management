import type {
  CategorizationRule,
  RuleAmountDirection,
  RuleMatchType,
  TxType,
} from '../types';

export interface RuleCriteria {
  pattern: string;
  matchType?: RuleMatchType;
  accountId?: string;
  direction?: RuleAmountDirection;
  minAmountCents?: number;
  maxAmountCents?: number;
}

export interface RuleInput extends RuleCriteria {
  setCategoryId: string;
  setType: TxType;
}

export interface MatchableTransaction {
  merchant?: string;
  rawName?: string;
  accountId?: string;
  amountCents: number;
}

/**
 * Resolve effective matchType for a rule:
 * - Explicit matchType ('exact' | 'starts_with' | 'contains') is respected.
 * - Legacy rules saved before matchType existed default to 'contains' for backwards compatibility.
 */
export function resolveRuleMatchType(rule: Pick<RuleCriteria, 'matchType'>): RuleMatchType {
  if (
    rule.matchType === 'exact' ||
    rule.matchType === 'starts_with' ||
    rule.matchType === 'contains'
  ) {
    return rule.matchType;
  }
  return 'contains';
}

export function matchesRule(rule: RuleCriteria, tx: MatchableTransaction): boolean {
  const pattern = (rule.pattern || '').trim().toUpperCase();
  if (!pattern) return false;

  const merchant = (tx.merchant || '').trim().toUpperCase();
  const rawName = (tx.rawName || '').trim().toUpperCase();
  const matchType = resolveRuleMatchType(rule);

  let textMatched = false;
  if (matchType === 'exact') {
    textMatched = merchant === pattern || rawName === pattern;
  } else if (matchType === 'starts_with') {
    textMatched = merchant.startsWith(pattern) || rawName.startsWith(pattern);
  } else {
    textMatched = merchant.includes(pattern) || rawName.includes(pattern);
  }
  if (!textMatched) return false;

  // Optional account filter
  if (rule.accountId && tx.accountId !== rule.accountId) {
    return false;
  }

  // Optional direction filter (negative = outflow, positive = inflow)
  const direction = rule.direction || 'any';
  if (direction === 'outflow' && tx.amountCents >= 0) return false;
  if (direction === 'inflow' && tx.amountCents <= 0) return false;

  // Optional absolute amount bounds
  const absCents = Math.abs(Number(tx.amountCents || 0));
  if (typeof rule.minAmountCents === 'number' && absCents < rule.minAmountCents) {
    return false;
  }
  if (typeof rule.maxAmountCents === 'number' && absCents > rule.maxAmountCents) {
    return false;
  }

  return true;
}

/**
 * Specificity score so tighter rules always take priority over broad ones
 * (e.g. exact "PAYMENT" on Chase Checking beats generic contains "PAYMENT",
 * and "MONTHLY PAYMENT" beats "PAYMENT").
 */
export function ruleSpecificityScore(rule: RuleCriteria): number {
  const matchType = resolveRuleMatchType(rule);
  let score = matchType === 'exact' ? 1000 : matchType === 'starts_with' ? 500 : 100;
  if (rule.accountId) score += 200;
  if (rule.direction && rule.direction !== 'any') score += 60;
  if (typeof rule.minAmountCents === 'number') score += 40;
  if (typeof rule.maxAmountCents === 'number') score += 40;
  score += Math.min(120, (rule.pattern || '').trim().length);
  return score;
}

export function findBestMatchingRule(
  rules: CategorizationRule[],
  tx: MatchableTransaction
): CategorizationRule | undefined {
  let best: CategorizationRule | undefined;
  let bestScore = -1;
  for (const r of rules) {
    if (!matchesRule(r, tx)) continue;
    const score = ruleSpecificityScore(r);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

export function formatRuleMatchTypeLabel(matchType?: RuleMatchType): string {
  const mt = resolveRuleMatchType({ matchType });
  if (mt === 'exact') return 'Exact match';
  if (mt === 'starts_with') return 'Starts with';
  return 'Contains';
}
