import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  buildSampleDataset,
  computeWealthSummary,
  DEFAULT_BUDGET_TARGETS_CENTS,
  DEFAULT_CATEGORIES,
  getCurrentMonthKey,
  type ParsedCsvRow,
} from '../data/defaults';
import {
  findBestMatchingRule,
  matchesRule,
  resolveRuleMatchType,
  type RuleInput,
} from '../data/ruleMatcher';
import { generateTransferPairId } from '../data/transferMatcher';
import type {
  Account,
  AccountGroup,
  CategorizationRule,
  Category,
  HoldingSource,
  MonthlyBudget,
  Transaction,
  TxType,
} from '../types';

export async function ensureDefaultCategories(ownerId: string, existing: Category[]): Promise<void> {
  if (existing.length > 0) return;
  try {
    const batch = writeBatch(db);
    for (const c of DEFAULT_CATEGORIES) {
      const id = `${ownerId}_cat_${c.slug}`;
      batch.set(doc(db, 'categories', id), { ...c, ownerId });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'categories');
  }
}

export async function seedSamplePortfolio(ownerId: string): Promise<void> {
  const sample = buildSampleDataset(ownerId);
  try {
    const batch = writeBatch(db);
    for (const c of sample.categories) {
      const { id, ...data } = c;
      batch.set(doc(db, 'categories', id), data);
    }
    for (const a of sample.accounts) {
      const { id, ...data } = a;
      batch.set(doc(db, 'accounts', id), data);
    }
    for (const t of sample.transactions) {
      const { id, ...data } = t;
      batch.set(doc(db, 'transactions', id), data);
    }
    {
      const { id, ...data } = sample.budget;
      batch.set(doc(db, 'budgets', id), data);
    }
    for (const r of sample.rules) {
      const { id, ...data } = r;
      batch.set(doc(db, 'rules', id), data);
    }
    for (const s of sample.snapshots) {
      const { id, ...data } = s;
      batch.set(doc(db, 'snapshots', id), data);
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'accounts');
  }
}

export async function clearUserCollections(ownerId: string): Promise<void> {
  const names = ['accounts', 'transactions', 'budgets', 'rules', 'snapshots'];
  try {
    for (const colName of names) {
      const snap = await getDocs(query(collection(db, colName), where('ownerId', '==', ownerId)));
      if (snap.empty) continue;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'accounts');
  }
}

function serializeTxPatch(
  patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'transferPairId' && !value) {
      out.transferPairId = deleteField();
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export async function updateTransaction(
  txId: string,
  patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
  options: { preserveUserModified?: boolean } = {}
): Promise<void> {
  try {
    const payload: Record<string, unknown> = {
      ...serializeTxPatch(patch),
      updatedAt: new Date().toISOString(),
    };
    if (!options.preserveUserModified && patch.userModified === undefined) {
      payload.userModified = true;
    }
    await updateDoc(doc(db, 'transactions', txId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `transactions/${txId}`);
  }
}

export async function restoreTransactionSnapshots(
  snapshots: Array<{
    id: string;
    patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>;
  }>
): Promise<void> {
  if (snapshots.length === 0) return;
  const nowIso = new Date().toISOString();
  try {
    for (let i = 0; i < snapshots.length; i += 400) {
      const batch = writeBatch(db);
      for (const item of snapshots.slice(i, i + 400)) {
        batch.update(doc(db, 'transactions', item.id), {
          ...serializeTxPatch(item.patch),
          updatedAt: nowIso,
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'transactions');
  }
}

export async function pairTransactionsAsTransfers(
  pairs: Array<{ outflow: Transaction; inflow: Transaction; categoryId: string }>
): Promise<Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }>> {
  if (pairs.length === 0) return [];
  const nowIso = new Date().toISOString();
  const beforeSnapshots: Array<{
    id: string;
    patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>;
  }> = [];
  const pendingUpdates: Array<{ id: string; data: Record<string, unknown> }> = [];

  for (const pair of pairs) {
    const pairId =
      pair.outflow.transferPairId && pair.outflow.transferPairId === pair.inflow.transferPairId
        ? pair.outflow.transferPairId
        : generateTransferPairId(pair.outflow.id, pair.inflow.id);

    for (const tx of [pair.outflow, pair.inflow]) {
      beforeSnapshots.push({
        id: tx.id,
        patch: {
          type: tx.type,
          categoryId: tx.categoryId,
          reviewed: tx.reviewed,
          userModified: tx.userModified,
          transferPairId: tx.transferPairId,
        },
      });
      pendingUpdates.push({
        id: tx.id,
        data: {
          type: 'transfer',
          categoryId: pair.categoryId,
          transferPairId: pairId,
          reviewed: true,
          userModified: true,
          updatedAt: nowIso,
        },
      });
    }
  }

  try {
    for (let i = 0; i < pendingUpdates.length; i += 400) {
      const batch = writeBatch(db);
      for (const upd of pendingUpdates.slice(i, i + 400)) {
        batch.update(doc(db, 'transactions', upd.id), upd.data);
      }
      await batch.commit();
    }
    return beforeSnapshots;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'transactions');
    return [];
  }
}

export async function unpairTransferPair(
  outflow: Transaction,
  inflow: Transaction
): Promise<Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }>> {
  const nowIso = new Date().toISOString();
  const beforeSnapshots: Array<{
    id: string;
    patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>;
  }> = [outflow, inflow].map((tx) => ({
    id: tx.id,
    patch: {
      type: tx.type,
      categoryId: tx.categoryId,
      amountCents: tx.amountCents,
      reviewed: tx.reviewed,
      userModified: tx.userModified,
      transferPairId: tx.transferPairId,
    },
  }));

  const isTransferCat = (slug: string) => ['cc_payment', 'inv_transfer'].includes(slug);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'transactions', outflow.id), {
      type: 'expense',
      categoryId: isTransferCat(outflow.categoryId) ? 'uncategorized' : outflow.categoryId,
      amountCents: -Math.abs(outflow.amountCents),
      transferPairId: deleteField(),
      userModified: true,
      updatedAt: nowIso,
    });
    batch.update(doc(db, 'transactions', inflow.id), {
      type: 'income',
      categoryId: isTransferCat(inflow.categoryId) ? 'other_income' : inflow.categoryId,
      amountCents: Math.abs(inflow.amountCents),
      transferPairId: deleteField(),
      userModified: true,
      updatedAt: nowIso,
    });
    await batch.commit();
    return beforeSnapshots;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'transactions');
    return [];
  }
}

function sanitizeTransactionForCreate(tx: Transaction): Omit<Transaction, 'id'> {
  const nowIso = new Date().toISOString();
  const payload: Omit<Transaction, 'id'> = {
    ownerId: tx.ownerId,
    accountId: tx.accountId,
    date: tx.date,
    monthKey: tx.monthKey || tx.date.slice(0, 7),
    merchant: (tx.merchant || 'Transaction').slice(0, 160),
    rawName: (tx.rawName || tx.merchant || 'Transaction').slice(0, 240),
    type: tx.type,
    categoryId: tx.categoryId,
    amountCents: Math.round(tx.amountCents),
    pending: Boolean(tx.pending),
    reviewed: Boolean(tx.reviewed),
    userModified: Boolean(tx.userModified),
    isSplit: Boolean(tx.isSplit),
    notes: (tx.notes || '').slice(0, 500),
    updatedAt: nowIso,
  };
  // Omit Plaid-only provenance fields (externalId, pendingTransactionId) so client create always satisfies firestore.rules
  if (tx.parentTxId) payload.parentTxId = tx.parentTxId;
  if (tx.transferPairId) payload.transferPairId = tx.transferPairId;
  return payload;
}

export async function recreateTransaction(tx: Transaction): Promise<void> {
  try {
    await setDoc(doc(db, 'transactions', tx.id), sanitizeTransactionForCreate(tx));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `transactions/${tx.id}`);
  }
}

export async function addManualTransaction(
  ownerId: string,
  input: {
    accountId: string;
    date: string;
    merchant: string;
    type: TxType;
    categoryId: string;
    amountDollars: number;
    notes: string;
  }
): Promise<void> {
  const absCents = Math.round(Math.abs(input.amountDollars) * 100);
  const amountCents = input.type === 'income' ? absCents : -absCents;
  const nowIso = new Date().toISOString();
  const id = `${ownerId}_tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const payload: Omit<Transaction, 'id'> = {
    ownerId,
    accountId: input.accountId,
    date: input.date,
    monthKey: input.date.slice(0, 7),
    merchant: input.merchant.trim().slice(0, 160),
    rawName: 'MANUAL ENTRY',
    type: input.type,
    categoryId: input.categoryId,
    amountCents,
    pending: false,
    reviewed: true,
    userModified: true,
    isSplit: false,
    notes: input.notes.trim().slice(0, 500),
    updatedAt: nowIso,
  };
  try {
    await setDoc(doc(db, 'transactions', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `transactions/${id}`);
  }
}

export async function deleteTransaction(txId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'transactions', txId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `transactions/${txId}`);
  }
}

export async function bulkUpdateTransactions(
  txIds: string[],
  patch: { type?: TxType; categoryId?: string; reviewed?: boolean },
  allTransactions: Transaction[]
): Promise<void> {
  if (txIds.length === 0) return;
  const nowIso = new Date().toISOString();
  const map = new Map(allTransactions.map((t) => [t.id, t]));
  try {
    for (let i = 0; i < txIds.length; i += 400) {
      const batch = writeBatch(db);
      for (const id of txIds.slice(i, i + 400)) {
        const existing = map.get(id);
        if (!existing) continue;
        const updates: Record<string, unknown> = {
          reviewed: patch.reviewed ?? true,
          userModified: true,
          updatedAt: nowIso,
        };
        if (patch.type) {
          updates.type = patch.type;
          if (patch.type === 'income' && existing.amountCents < 0) {
            updates.amountCents = Math.abs(existing.amountCents);
          } else if (patch.type === 'expense' && existing.amountCents > 0) {
            updates.amountCents = -Math.abs(existing.amountCents);
          }
        }
        if (patch.categoryId) {
          updates.categoryId = patch.categoryId;
        }
        batch.update(doc(db, 'transactions', id), updates);
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'transactions');
  }
}

export async function splitTransaction(
  ownerId: string,
  original: Transaction,
  parts: { categoryId: string; amountCents: number; notes?: string }[]
): Promise<string[]> {
  const nowIso = new Date().toISOString();
  const sign = original.amountCents < 0 ? -1 : 1;
  const ts = Date.now();
  const createdIds: string[] = [];
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'transactions', original.id));
    parts.forEach((p, idx) => {
      const newId = `${original.id}_split_${idx + 1}_${ts}`;
      createdIds.push(newId);
      const newTx: Omit<Transaction, 'id'> = {
        ownerId,
        accountId: original.accountId,
        date: original.date,
        monthKey: original.monthKey,
        merchant: original.merchant,
        rawName: original.rawName,
        type: original.type,
        categoryId: p.categoryId,
        amountCents: sign * Math.abs(p.amountCents),
        pending: original.pending,
        reviewed: true,
        userModified: true,
        isSplit: true,
        parentTxId: original.id,
        notes: (p.notes || `Split (${idx + 1}/${parts.length}) from ${original.merchant}`).slice(0, 500),
        updatedAt: nowIso,
      };
      batch.set(doc(db, 'transactions', newId), newTx);
    });
    await batch.commit();
    return createdIds;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `transactions/${original.id}`);
  }
}

export async function undoSplitTransaction(
  original: Transaction,
  createdChildIds: string[]
): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const childId of createdChildIds) {
      batch.delete(doc(db, 'transactions', childId));
    }
    batch.set(doc(db, 'transactions', original.id), sanitizeTransactionForCreate(original));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `transactions/${original.id}`);
  }
}

export interface SavedRuleResult {
  matchedCount: number;
  ruleId: string;
  previousRule: CategorizationRule | null;
  affectedBefore: Array<{
    id: string;
    patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>;
  }>;
}

export async function saveRuleAndBackfill(
  ownerId: string,
  input: RuleInput,
  transactions: Transaction[],
  existingRules: CategorizationRule[],
  options: { editRuleId?: string; applyToExisting?: boolean } = {}
): Promise<SavedRuleResult> {
  const normalized = input.pattern.trim().toUpperCase().slice(0, 120);
  if (!normalized) {
    return { matchedCount: 0, ruleId: '', previousRule: null, affectedBefore: [] };
  }

  const matchType = input.matchType || 'exact';
  const accountId = (input.accountId || '').trim();
  const direction = input.direction || 'any';
  const minAmountCents =
    typeof input.minAmountCents === 'number' && Number.isFinite(input.minAmountCents)
      ? Math.max(0, Math.round(input.minAmountCents))
      : undefined;
  const maxAmountCents =
    typeof input.maxAmountCents === 'number' && Number.isFinite(input.maxAmountCents)
      ? Math.max(0, Math.round(input.maxAmountCents))
      : undefined;

  const criteria = {
    pattern: normalized,
    matchType,
    ...(accountId ? { accountId } : {}),
    ...(direction !== 'any' ? { direction } : {}),
    ...(minAmountCents !== undefined ? { minAmountCents } : {}),
    ...(maxAmountCents !== undefined ? { maxAmountCents } : {}),
  };

  const nowIso = new Date().toISOString();
  const matches = transactions.filter((t) => matchesRule(criteria, t));
  const shouldApply = options.applyToExisting !== false;

  // Locate existing rule either by explicit editRuleId or identical criteria fingerprint
  const existing = options.editRuleId
    ? existingRules.find((r) => r.id === options.editRuleId)
    : existingRules.find(
        (r) =>
          r.pattern.trim().toUpperCase() === normalized &&
          resolveRuleMatchType(r) === matchType &&
          (r.accountId || '') === accountId &&
          (r.direction || 'any') === direction &&
          r.minAmountCents === minAmountCents &&
          r.maxAmountCents === maxAmountCents
      );

  const ruleId = existing ? existing.id : `${ownerId}_rule_${Date.now()}`;
  const ruleDocData: Record<string, unknown> = {
    ownerId,
    pattern: normalized,
    matchType,
    setCategoryId: input.setCategoryId,
    setType: input.setType,
    appliedCount: shouldApply ? matches.length : existing?.appliedCount || 0,
    createdAt: existing?.createdAt || nowIso,
  };
  if (accountId) ruleDocData.accountId = accountId;
  if (direction !== 'any') ruleDocData.direction = direction;
  if (minAmountCents !== undefined) ruleDocData.minAmountCents = minAmountCents;
  if (maxAmountCents !== undefined) ruleDocData.maxAmountCents = maxAmountCents;

  const affectedBefore = shouldApply
    ? matches.map((tx) => ({
        id: tx.id,
        patch: {
          categoryId: tx.categoryId,
          type: tx.type,
          amountCents: tx.amountCents,
          reviewed: tx.reviewed,
          userModified: tx.userModified,
        },
      }))
    : [];

  try {
    // Save/replace the rule doc cleanly (setDoc overwrites removed optional fields)
    await setDoc(doc(db, 'rules', ruleId), ruleDocData);

    // Backfill matching transactions in batches of 400
    if (shouldApply && matches.length > 0) {
      for (let i = 0; i < matches.length; i += 400) {
        const batch = writeBatch(db);
        for (const tx of matches.slice(i, i + 400)) {
          const amountCents =
            input.setType === 'income'
              ? Math.abs(tx.amountCents)
              : input.setType === 'expense'
                ? -Math.abs(tx.amountCents)
                : tx.amountCents;
          batch.update(doc(db, 'transactions', tx.id), {
            categoryId: input.setCategoryId,
            type: input.setType,
            amountCents,
            reviewed: true,
            userModified: true,
            updatedAt: nowIso,
          });
        }
        await batch.commit();
      }
    }

    return {
      matchedCount: shouldApply ? matches.length : 0,
      ruleId,
      previousRule: existing ? { ...existing } : null,
      affectedBefore,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'rules');
  }
}

export async function restoreRule(rule: CategorizationRule): Promise<void> {
  const payload: Record<string, unknown> = {
    ownerId: rule.ownerId,
    pattern: rule.pattern,
    setCategoryId: rule.setCategoryId,
    setType: rule.setType,
    appliedCount: Math.max(0, Math.round(rule.appliedCount || 0)),
    createdAt: rule.createdAt || new Date().toISOString(),
  };
  if (rule.matchType) payload.matchType = rule.matchType;
  if (rule.accountId) payload.accountId = rule.accountId;
  if (rule.direction && rule.direction !== 'any') payload.direction = rule.direction;
  if (typeof rule.minAmountCents === 'number') payload.minAmountCents = rule.minAmountCents;
  if (typeof rule.maxAmountCents === 'number') payload.maxAmountCents = rule.maxAmountCents;

  try {
    await setDoc(doc(db, 'rules', rule.id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `rules/${rule.id}`);
  }
}

export async function deleteRule(ruleId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'rules', ruleId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `rules/${ruleId}`);
  }
}

export async function saveBudgetTarget(
  ownerId: string,
  monthKey: string,
  existingBudget: MonthlyBudget | undefined,
  categorySlug: string,
  targetCents: number
): Promise<void> {
  const id = `${ownerId}_${monthKey}`;
  const targets = {
    ...(existingBudget?.targets || DEFAULT_BUDGET_TARGETS_CENTS),
    [categorySlug]: Math.max(0, Math.round(targetCents)),
  };
  try {
    await setDoc(doc(db, 'budgets', id), {
      ownerId,
      monthKey,
      targets,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `budgets/${id}`);
  }
}

export async function ensureMissingDefaultCategories(
  ownerId: string,
  existing: Category[],
  slugs: string[]
): Promise<number> {
  const existingSlugs = new Set(existing.map((c) => c.slug));
  const missing = DEFAULT_CATEGORIES.filter(
    (c) => slugs.includes(c.slug) && !existingSlugs.has(c.slug)
  );
  if (missing.length === 0) return 0;
  try {
    const batch = writeBatch(db);
    for (const c of missing) {
      const id = `${ownerId}_cat_${c.slug}`;
      batch.set(doc(db, 'categories', id), { ...c, ownerId });
    }
    await batch.commit();
    return missing.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'categories');
  }
}

export async function createCustomCategory(
  ownerId: string,
  input: { name: string; group: string; defaultType: TxType; color: string },
  existingCategories: Category[]
): Promise<string> {
  const baseSlug =
    input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 44) || `cat_${Date.now()}`;

  const existingSlugs = new Set(existingCategories.map((c) => c.slug));
  let finalSlug = baseSlug;
  let suffix = 2;
  while (existingSlugs.has(finalSlug)) {
    finalSlug = `${baseSlug.slice(0, 40)}_${suffix++}`;
  }

  const maxOrder = existingCategories.reduce((m, c) => Math.max(m, c.sortOrder || 0), 0);
  const id = `${ownerId}_cat_${finalSlug}`;
  try {
    await setDoc(doc(db, 'categories', id), {
      ownerId,
      slug: finalSlug,
      name: input.name.trim().slice(0, 64),
      group: (input.group.trim() || 'Lifestyle').slice(0, 40),
      defaultType: input.defaultType,
      color: (input.color.trim() || '#3b82f6').slice(0, 32),
      sortOrder: Math.min(10000, maxOrder + 1),
    });
    return finalSlug;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `categories/${id}`);
  }
}

export async function updateCategory(
  ownerId: string,
  category: Category,
  patch: { name: string; group: string; defaultType: TxType; color: string }
): Promise<void> {
  const docId = `${ownerId}_cat_${category.slug}`;
  try {
    await updateDoc(doc(db, 'categories', docId), {
      name: patch.name.trim().slice(0, 64),
      group: (patch.group.trim() || category.group || 'Lifestyle').slice(0, 40),
      defaultType: patch.defaultType,
      color: (patch.color.trim() || category.color || '#3b82f6').slice(0, 32),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `categories/${docId}`);
  }
}

export async function deleteCategoryAndReassign(
  ownerId: string,
  category: Category,
  transactions: Transaction[],
  rules: CategorizationRule[]
): Promise<{ reassignedTxCount: number; updatedRuleCount: number }> {
  if (category.slug === 'uncategorized') {
    return { reassignedTxCount: 0, updatedRuleCount: 0 };
  }
  const nowIso = new Date().toISOString();
  const affectedTx = transactions.filter((t) => t.categoryId === category.slug);
  const affectedRules = rules.filter((r) => r.setCategoryId === category.slug);
  const docId = `${ownerId}_cat_${category.slug}`;

  try {
    // Reassign transactions in chunks of 400
    for (let i = 0; i < affectedTx.length; i += 400) {
      const batch = writeBatch(db);
      affectedTx.slice(i, i + 400).forEach((tx) => {
        batch.update(doc(db, 'transactions', tx.id), {
          categoryId: 'uncategorized',
          updatedAt: nowIso,
        });
      });
      await batch.commit();
    }

    // Reassign rules & delete category doc
    const finalBatch = writeBatch(db);
    affectedRules.forEach((rule) => {
      finalBatch.update(doc(db, 'rules', rule.id), {
        setCategoryId: 'uncategorized',
      });
    });
    finalBatch.delete(doc(db, 'categories', docId));
    await finalBatch.commit();

    return {
      reassignedTxCount: affectedTx.length,
      updatedRuleCount: affectedRules.length,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `categories/${docId}`);
  }
}

export async function recordClientSnapshot(ownerId: string, accounts: Account[]): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const w = computeWealthSummary(accounts);
  const snapId = `${ownerId}_${today}`;
  try {
    await setDoc(doc(db, 'snapshots', snapId), {
      ownerId,
      date: today,
      ...w,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `snapshots/${snapId}`);
  }
}

export async function saveHistoricalSnapshot(
  ownerId: string,
  input: { date: string; assetsDollars: number; liabilitiesDollars: number }
): Promise<void> {
  const date = input.date.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Snapshot date must be in YYYY-MM-DD format.');
  }
  const assetsCents = Math.min(100000000000, Math.max(0, Math.round((Number(input.assetsDollars) || 0) * 100)));
  const liabilitiesCents = Math.min(
    100000000000,
    Math.max(0, Math.round((Number(input.liabilitiesDollars) || 0) * 100))
  );
  const netWorthCents = assetsCents - liabilitiesCents;
  const nowIso = new Date().toISOString();
  const snapId = `${ownerId}_${date}`;
  try {
    await setDoc(doc(db, 'snapshots', snapId), {
      ownerId,
      date,
      netWorthCents,
      assetsCents,
      liabilitiesCents,
      cashCents: 0,
      investmentsCents: 0,
      manualCents: assetsCents,
      creditCents: 0,
      loansCents: liabilitiesCents,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `snapshots/${snapId}`);
  }
}

export async function deleteHistoricalSnapshot(snapshotId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'snapshots', snapshotId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `snapshots/${snapshotId}`);
  }
}

export async function addManualAccount(
  ownerId: string,
  input: {
    name: string;
    institution: string;
    mask: string;
    group: AccountGroup;
    balanceDollars: number;
  },
  existingAccounts: Account[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const accountClass =
    input.group === 'Credit Cards' || input.group === 'Loans' ? 'liability' : 'asset';
  const id = `${ownerId}_acc_${Date.now()}`;
  const newAcc: Omit<Account, 'id'> = {
    ownerId,
    name: input.name.trim().slice(0, 120),
    institution: (input.institution.trim() || 'Manual Account').slice(0, 100),
    mask: (input.mask.trim() || '----').slice(0, 16),
    group: input.group,
    accountClass,
    balanceCents: Math.round(Math.abs(input.balanceDollars) * 100),
    source: 'manual',
    status: 'manual',
    includeInNetWorth: true,
    lastSyncedAt: nowIso,
    updatedAt: nowIso,
  };
  try {
    await setDoc(doc(db, 'accounts', id), newAcc);
    await recordClientSnapshot(ownerId, [...existingAccounts, { id, ...newAcc }]);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `accounts/${id}`);
  }
}

export async function updateAccountBalance(
  ownerId: string,
  accountId: string,
  balanceDollars: number,
  existingAccounts: Account[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const balanceCents = Math.round(Math.abs(balanceDollars) * 100);
  try {
    await updateDoc(doc(db, 'accounts', accountId), {
      balanceCents,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    });
    const updated = existingAccounts.map((a) =>
      a.id === accountId ? { ...a, balanceCents, updatedAt: nowIso } : a
    );
    await recordClientSnapshot(ownerId, updated);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `accounts/${accountId}`);
  }
}

export async function deleteAccount(accountId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'accounts', accountId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `accounts/${accountId}`);
  }
}

export async function importCsvTransactions(
  ownerId: string,
  accountId: string,
  rows: ParsedCsvRow[],
  rules: CategorizationRule[],
  existingTransactions: Transaction[]
): Promise<{ imported: number; skippedDuplicates: number }> {
  const nowIso = new Date().toISOString();
  const existingFingerprints = new Set(
    existingTransactions.map(
      (t) => `${t.accountId}|${t.date}|${t.amountCents}|${t.rawName.toUpperCase()}`
    )
  );

  let imported = 0;
  let skippedDuplicates = 0;

  // Chunk into batches of 400 (Firestore max 500 per batch)
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    const batch = writeBatch(db);
    let ops = 0;

    for (const row of chunk) {
      const fp = `${accountId}|${row.date}|${row.amountCents}|${row.rawName.toUpperCase()}`;
      if (existingFingerprints.has(fp)) {
        skippedDuplicates++;
        continue;
      }
      existingFingerprints.add(fp);

      const matchedRule = findBestMatchingRule(rules, {
        merchant: row.merchant,
        rawName: row.rawName,
        accountId,
        amountCents: row.amountCents,
      });
      const type: TxType = matchedRule
        ? matchedRule.setType
        : row.amountCents > 0
          ? 'income'
          : 'expense';
      const categoryId = matchedRule
        ? matchedRule.setCategoryId
        : type === 'income'
          ? 'salary'
          : 'uncategorized';

      const id = `${ownerId}_csv_${Date.now()}_${i}_${ops}`;
      batch.set(doc(db, 'transactions', id), {
        ownerId,
        accountId,
        date: row.date,
        monthKey: row.date.slice(0, 7) || getCurrentMonthKey(),
        merchant: row.merchant,
        rawName: row.rawName,
        type,
        categoryId,
        amountCents: row.amountCents,
        pending: false,
        reviewed: Boolean(matchedRule),
        userModified: false,
        isSplit: false,
        notes: 'Imported via CSV',
        updatedAt: nowIso,
      });
      ops++;
      imported++;
    }

    if (ops > 0) {
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, 'transactions');
      }
    }
  }

  return { imported, skippedDuplicates };
}

export async function updateHoldingFundingSource(
  holdingId: string,
  fundingSource: HoldingSource
): Promise<void> {
  try {
    await updateDoc(doc(db, 'holdings', holdingId), {
      fundingSource,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `holdings/${holdingId}`);
  }
}
