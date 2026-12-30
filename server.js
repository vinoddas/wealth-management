import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp as initializeAdminApp, getApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { Configuration, PlaidApi, PlaidEnvironments, Products, CountryCode } from 'plaid';
import {
  buildMonthlySummaryData,
  getPacificDateParts,
  getSmtpConfig,
  normalizeMemberSections,
  normalizeSummaryConfig,
  sendMonthlySummaryEmail,
} from './monthlySummaryService.js';
import {
  createDefaultMemberAlertPref,
  evaluateWorkspaceAlerts,
  normalizeAlertRules,
  normalizeAlertsConfig,
  sendAlertDigestEmail,
} from './alertsService.js';
import { runSampatAssistant } from './assistantService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase applet config for projectId & named Firestore Enterprise DB ID
const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

const adminApp = getApps().length
  ? getApps()[0]
  : initializeAdminApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

// Optional single-user email allowlist (set ALLOWED_USER_EMAIL in env to lock strictly to 1 email)
const ALLOWED_USER_EMAIL = (process.env.ALLOWED_USER_EMAIL || '').trim().toLowerCase();

// ============================================================================
// AES-256-GCM Token Encryption (for Plaid access_token at rest)
// ============================================================================
function getEncryptionKey() {
  const raw = process.env.TOKEN_ENCRYPTION_KEY || '';
  if (!raw) {
    throw new Error('TOKEN_ENCRYPTION_KEY environment variable is required to store Plaid tokens.');
  }
  // Derive a consistent 32-byte key from hex/base64/passphrase input
  return crypto.createHash('sha256').update(raw).digest();
}

function encryptSecret(plaintext) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

function decryptSecret(payload) {
  const key = getEncryptionKey();
  const [ivB64, tagB64, dataB64] = String(payload).split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// ============================================================================
// Plaid Client Factory (Per-Workspace BYOK + Primary Owner Server Fallback)
// ============================================================================
const PLAID_ENV = (process.env.PLAID_ENV || 'sandbox').toLowerCase();
const PLAID_CLIENT_ID = process.env.PLAID_CLIENT_ID || '';
const PLAID_SECRET = process.env.PLAID_SECRET || '';
const PLAID_WEBHOOK_URL = process.env.PLAID_WEBHOOK_URL || '';
const PLAID_REDIRECT_URI = process.env.PLAID_REDIRECT_URI || '';
const APP_PUBLIC_URL = (process.env.APP_PUBLIC_URL || 'https://sampat.cloud.run').replace(/\/+$/, '');
const PRIMARY_OWNER_EMAIL = ALLOWED_USER_EMAIL || 'vinod.krishnan@gmail.com';
const EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

function isServerDefaultPlaidConfigured() {
  return Boolean(PLAID_CLIENT_ID && PLAID_SECRET && process.env.TOKEN_ENCRYPTION_KEY);
}

function maskClientId(clientId) {
  const s = String(clientId || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

function createPlaidClient({ env, clientId, secret }) {
  const normalizedEnv = String(env || 'production').toLowerCase();
  const basePath =
    normalizedEnv === 'production'
      ? PlaidEnvironments.production
      : normalizedEnv === 'development'
        ? PlaidEnvironments.development
        : PlaidEnvironments.sandbox;

  const configuration = new Configuration({
    basePath,
    baseOptions: {
      headers: {
        'PLAID-CLIENT-ID': clientId,
        'PLAID-SECRET': secret,
      },
    },
  });
  return new PlaidApi(configuration);
}

/**
 * Resolve Plaid credentials strictly for the given workspace ownerId.
 * - Checks server-only /userPlaidConfigs/{ownerId} first (encrypted BYOK keys).
 * - Falls back to server Cloud Secret Manager keys ONLY for PRIMARY_OWNER_EMAIL's workspace.
 * - Other workspace owners NEVER inherit or use the admin's Plaid quota.
 */
async function getPlaidConfigForWorkspace(ownerId) {
  if (!ownerId) {
    return {
      configured: false,
      source: 'none',
      env: 'production',
      clientId: '',
      secret: '',
      maskedClientId: '',
      redirectUriConfigured: false,
      verifiedAt: null,
      updatedAt: null,
    };
  }

  const byokDoc = await adminDb.collection('userPlaidConfigs').doc(ownerId).get();
  if (byokDoc.exists && process.env.TOKEN_ENCRYPTION_KEY) {
    const data = byokDoc.data() || {};
    if (data.plaidClientId && data.encryptedPlaidSecret) {
      return {
        configured: true,
        source: 'byok',
        env: String(data.plaidEnv || 'production').toLowerCase(),
        clientId: String(data.plaidClientId),
        secret: decryptSecret(data.encryptedPlaidSecret),
        maskedClientId: maskClientId(data.plaidClientId),
        redirectUriConfigured: data.redirectUriConfigured !== false,
        verifiedAt: data.verifiedAt || null,
        updatedAt: data.updatedAt || null,
      };
    }
  }

  // Fallback to server environment Plaid keys ONLY for the primary platform owner's workspace
  if (isServerDefaultPlaidConfigured()) {
    const wsDoc = await adminDb.collection('workspaces').doc(ownerId).get();
    const wsOwnerEmail = (wsDoc.exists ? wsDoc.data()?.ownerEmail || '' : '').trim().toLowerCase();
    if (wsOwnerEmail === PRIMARY_OWNER_EMAIL) {
      return {
        configured: true,
        source: 'server_default',
        env: PLAID_ENV,
        clientId: PLAID_CLIENT_ID,
        secret: PLAID_SECRET,
        maskedClientId: maskClientId(PLAID_CLIENT_ID),
        redirectUriConfigured: Boolean(PLAID_REDIRECT_URI),
        verifiedAt: null,
        updatedAt: null,
      };
    }
  }

  return {
    configured: false,
    source: 'none',
    env: 'production',
    clientId: '',
    secret: '',
    maskedClientId: '',
    redirectUriConfigured: false,
    verifiedAt: null,
    updatedAt: null,
  };
}

async function getPlaidClientForWorkspace(ownerId) {
  const config = await getPlaidConfigForWorkspace(ownerId);
  if (!config.configured) return null;
  return {
    plaid: createPlaidClient(config),
    config,
  };
}

// Map Plaid account types into Sampat's Stage 1 account groups
function mapPlaidAccountGroup(type, subtype) {
  if (type === 'depository') return { group: 'Cash', accountClass: 'asset' };
  if (type === 'investment') return { group: 'Investments', accountClass: 'asset' };
  if (type === 'credit') return { group: 'Credit Cards', accountClass: 'liability' };
  if (type === 'loan') return { group: 'Loans', accountClass: 'liability' };
  if (subtype === 'checking' || subtype === 'savings') {
    return { group: 'Cash', accountClass: 'asset' };
  }
  return { group: 'Manual Assets', accountClass: 'asset' };
}

// Map Plaid personal_finance_category into Sampat category slugs
function mapPlaidCategory(pfc) {
  const primary = (pfc?.primary || '').toUpperCase();
  const detailed = (pfc?.detailed || '').toUpperCase();
  if (primary === 'INCOME') return { categoryId: 'salary', type: 'income' };
  if (primary === 'TRANSFER_IN' || primary === 'TRANSFER_OUT' || primary === 'LOAN_PAYMENTS') {
    return {
      categoryId: detailed.includes('CREDIT_CARD') ? 'cc_payment' : 'inv_transfer',
      type: 'transfer',
    };
  }
  if (detailed.includes('GROCERIES')) return { categoryId: 'groceries', type: 'expense' };
  if (primary === 'FOOD_AND_DRINK') return { categoryId: 'dining', type: 'expense' };
  if (primary === 'RENT_AND_UTILITIES') {
    return { categoryId: detailed.includes('RENT') ? 'housing' : 'utilities', type: 'expense' };
  }
  if (detailed.includes('EDUCATION')) return { categoryId: 'kids_education', type: 'expense' };
  if (detailed.includes('CHILDCARE') || detailed.includes('DAYCARE')) {
    return { categoryId: 'kids', type: 'expense' };
  }
  if (primary === 'TRANSPORTATION') return { categoryId: 'transport', type: 'expense' };
  if (primary === 'TRAVEL') return { categoryId: 'travel', type: 'expense' };
  if (primary === 'MEDICAL' || primary === 'PERSONAL_CARE') return { categoryId: 'health', type: 'expense' };
  if (primary === 'ENTERTAINMENT') return { categoryId: 'subscriptions', type: 'expense' };
  if (primary === 'GENERAL_MERCHANDISE') return { categoryId: 'shopping', type: 'expense' };
  return { categoryId: 'uncategorized', type: 'expense' };
}

// ============================================================================
// Sync Helpers (Transactions, Rules, Transfer Pairs, Daily Snapshot)
// ============================================================================
const activeSyncs = new Map();

async function deleteDocRefsInBatches(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = adminDb.batch();
    refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

function resolveServerRuleMatchType(rule) {
  if (
    rule?.matchType === 'exact' ||
    rule?.matchType === 'starts_with' ||
    rule?.matchType === 'contains'
  ) {
    return rule.matchType;
  }
  return 'contains';
}

function matchesServerRule(rule, tx) {
  const pattern = String(rule?.pattern || '').trim().toUpperCase();
  if (!pattern) return false;
  const merchant = String(tx?.merchant || '').trim().toUpperCase();
  const rawName = String(tx?.rawName || '').trim().toUpperCase();
  const matchType = resolveServerRuleMatchType(rule);

  let textMatched = false;
  if (matchType === 'exact') {
    textMatched = merchant === pattern || rawName === pattern;
  } else if (matchType === 'starts_with') {
    textMatched = merchant.startsWith(pattern) || rawName.startsWith(pattern);
  } else {
    textMatched = merchant.includes(pattern) || rawName.includes(pattern);
  }
  if (!textMatched) return false;

  if (rule.accountId && tx.accountId !== rule.accountId) return false;
  const dir = rule.direction || 'any';
  if (dir === 'outflow' && tx.amountCents >= 0) return false;
  if (dir === 'inflow' && tx.amountCents <= 0) return false;

  const absCents = Math.abs(Number(tx.amountCents || 0));
  if (typeof rule.minAmountCents === 'number' && absCents < rule.minAmountCents) return false;
  if (typeof rule.maxAmountCents === 'number' && absCents > rule.maxAmountCents) return false;

  return true;
}

function findBestServerRule(rules, tx) {
  let best = null;
  let bestScore = -1;
  for (const r of rules) {
    if (!matchesServerRule(r, tx)) continue;
    const mt = resolveServerRuleMatchType(r);
    let score = mt === 'exact' ? 1000 : mt === 'starts_with' ? 500 : 100;
    if (r.accountId) score += 200;
    if (r.direction && r.direction !== 'any') score += 60;
    if (typeof r.minAmountCents === 'number') score += 40;
    if (typeof r.maxAmountCents === 'number') score += 40;
    score += Math.min(120, String(r.pattern || '').trim().length);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

async function syncPlaidConnection(ownerId, connectionDoc, options = {}) {
  if (activeSyncs.has(connectionDoc.id)) {
    return activeSyncs.get(connectionDoc.id);
  }
  const promise = runPlaidConnectionSync(ownerId, connectionDoc, options).finally(() => {
    activeSyncs.delete(connectionDoc.id);
  });
  activeSyncs.set(connectionDoc.id, promise);
  return promise;
}

async function runPlaidConnectionSync(
  ownerId,
  connectionDoc,
  { forceRefresh = false, replaceConnectionId = '' } = {}
) {
  // Re-read connection doc inside lock so we always use the latest syncCursor
  const freshConnDoc = await connectionDoc.ref.get();
  if (!freshConnDoc.exists) {
    return { addedCount: 0, modifiedCount: 0, removedCount: 0, migratedAccountsCount: 0, accountsSynced: 0 };
  }
  const plaidCtx = await getPlaidClientForWorkspace(ownerId);
  if (!plaidCtx) {
    throw new Error('PLAID_NOT_CONFIGURED');
  }
  const { plaid } = plaidCtx;
  const conn = freshConnDoc.data();
  const accessToken = decryptSecret(conn.encryptedAccessToken);
  const nowIso = new Date().toISOString();

  // Optional on-demand upstream institution refresh when triggered manually by the user
  if (forceRefresh) {
    await Promise.allSettled([
      typeof plaid.transactionsRefresh === 'function'
        ? plaid.transactionsRefresh({ access_token: accessToken }).catch(() => null)
        : Promise.resolve(null),
      typeof plaid.investmentsRefresh === 'function'
        ? plaid.investmentsRefresh({ access_token: accessToken }).catch(() => null)
        : Promise.resolve(null),
    ]);
  }

  // 1. Fetch user's auto-categorization rules
  const rulesSnap = await adminDb
    .collection('rules')
    .where('ownerId', '==', ownerId)
    .get();
  const rules = rulesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // 2. Cursor-based /transactions/sync (gracefully skipped on investment-only institutions like Vanguard)
  const initialCursor = conn.syncCursor || '';
  let cursor = initialCursor;
  const added = [];
  const modified = [];
  const removed = [];
  const accountsByExternalId = new Map();

  for (let attempt = 0; attempt < 3; attempt++) {
    let hasMore = true;
    try {
      while (hasMore) {
        const resp = await plaid.transactionsSync({
          access_token: accessToken,
          cursor: cursor || undefined,
          count: 250,
        });
        const data = resp.data;
        for (const acc of data.accounts || []) {
          accountsByExternalId.set(acc.account_id, acc);
        }
        added.push(...(data.added || []));
        modified.push(...(data.modified || []));
        removed.push(...(data.removed || []));
        hasMore = Boolean(data.has_more);
        cursor = data.next_cursor || cursor;
      }
      break;
    } catch (err) {
      const code = err.response?.data?.error_code;
      if (code === 'ITEM_LOGIN_REQUIRED') throw err;
      if (code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < 2) {
        cursor = initialCursor;
        added.length = 0;
        modified.length = 0;
        removed.length = 0;
        continue;
      }
      console.warn('Plaid transactionsSync skipped/warning:', code || err.message);
      break;
    }
  }

  // 2b. Pull investment account balances + holdings/securities via /investments/holdings/get
  let plaidHoldings = [];
  let plaidSecurities = [];
  let holdingsFetched = false;
  const holdingsAccountExternalIds = new Set();
  try {
    const holdResp = await plaid.investmentsHoldingsGet({ access_token: accessToken });
    holdingsFetched = true;
    for (const acc of holdResp.data.accounts || []) {
      accountsByExternalId.set(acc.account_id, acc);
      if (String(acc.type || '').toLowerCase() === 'investment') {
        holdingsAccountExternalIds.add(acc.account_id);
      }
    }
    plaidHoldings = Array.isArray(holdResp.data.holdings) ? holdResp.data.holdings : [];
    plaidSecurities = Array.isArray(holdResp.data.securities) ? holdResp.data.securities : [];
  } catch (err) {
    const code = err.response?.data?.error_code;
    if (code === 'ITEM_LOGIN_REQUIRED') throw err;
    // Expected on checking/credit-only institutions without investment accounts
    if (!['NO_INVESTMENT_ACCOUNTS', 'PRODUCTS_NOT_SUPPORTED', 'ADDITIONAL_CONSENT_REQUIRED', 'INVALID_PRODUCT'].includes(code)) {
      console.warn('Plaid investmentsHoldingsGet warning:', code || err.message);
    }
  }

  // 2c. Always merge free /accounts/get so every linked account (Cash, Investments, Credit, Loans) is present
  try {
    const accResp = await plaid.accountsGet({ access_token: accessToken });
    for (const acc of accResp.data.accounts || []) {
      if (!accountsByExternalId.has(acc.account_id)) {
        accountsByExternalId.set(acc.account_id, acc);
      }
    }
  } catch (err) {
    console.warn('Plaid accountsGet fallback warning:', err.response?.data?.error_code || err.message);
  }
  const latestAccounts = Array.from(accountsByExternalId.values());

  // 3. Upsert Accounts (reusing existing account docs when upgrading a legacy 90-day connection)
  const accountIdMap = new Map(); // plaid account_id -> Firestore account doc ID
  const existingAccSnap = await adminDb
    .collection('accounts')
    .where('ownerId', '==', ownerId)
    .where('connectionId', '==', connectionDoc.id)
    .get();
  const existingByExternal = new Map();
  existingAccSnap.docs.forEach((d) => {
    const ext = d.data().externalId;
    if (ext) existingByExternal.set(ext, d);
  });

  let legacyAccountDocs = [];
  if (replaceConnectionId && replaceConnectionId !== connectionDoc.id) {
    const legacySnap = await adminDb
      .collection('accounts')
      .where('ownerId', '==', ownerId)
      .where('connectionId', '==', replaceConnectionId)
      .get();
    legacyAccountDocs = legacySnap.docs;
  }
  const claimedLegacyAccountIds = new Set();
  const normAccountText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let migratedAccountsCount = 0;

  const accBatch = adminDb.batch();
  for (const acc of latestAccounts) {
    const mapped = mapPlaidAccountGroup(acc.type, acc.subtype);
    const balDollars = Number(acc.balances?.current ?? acc.balances?.available ?? 0);
    const balanceCents = Math.round(Math.abs(balDollars) * 100);
    let existingDoc = existingByExternal.get(acc.account_id);

    if (!existingDoc && legacyAccountDocs.length > 0) {
      const unclaimed = legacyAccountDocs.filter((d) => !claimedLegacyAccountIds.has(d.id));
      const accMask = String(acc.mask || '').trim();
      const accNormName = normAccountText(acc.name || acc.official_name);
      const validMask = accMask && accMask !== '----';

      let match =
        (validMask &&
          unclaimed.find(
            (d) => String(d.data().mask || '').trim() === accMask && d.data().group === mapped.group
          )) ||
        (validMask && unclaimed.find((d) => String(d.data().mask || '').trim() === accMask)) ||
        (accNormName &&
          unclaimed.find((d) => {
            const legNorm = normAccountText(d.data().name);
            return (
              d.data().group === mapped.group &&
              legNorm &&
              (legNorm === accNormName ||
                legNorm.includes(accNormName) ||
                accNormName.includes(legNorm))
            );
          })) ||
        null;

      if (!match) {
        const sameGroup = unclaimed.filter((d) => d.data().group === mapped.group);
        if (sameGroup.length === 1) {
          match = sameGroup[0];
        }
      }
      if (match) {
        existingDoc = match;
        claimedLegacyAccountIds.add(match.id);
        migratedAccountsCount++;
      }
    }

    const docRef = existingDoc
      ? existingDoc.ref
      : adminDb.collection('accounts').doc(`plaid_${acc.account_id}`);
    accountIdMap.set(acc.account_id, docRef.id);

    accBatch.set(
      docRef,
      {
        ownerId,
        name: acc.name || acc.official_name || 'Linked Account',
        institution: conn.institutionName || 'Linked Bank',
        mask: acc.mask || '----',
        group: mapped.group,
        accountClass: mapped.accountClass,
        balanceCents,
        source: 'plaid',
        status: 'healthy',
        includeInNetWorth: existingDoc ? Boolean(existingDoc.data().includeInNetWorth) : true,
        connectionId: connectionDoc.id,
        externalId: acc.account_id,
        lastSyncedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }
  await accBatch.commit();

  // 3b. Upsert Investment Holdings & Securities (when /investments/holdings/get succeeded for this connection)
  let holdingsSyncedCount = 0;
  if (holdingsFetched && (plaidHoldings.length > 0 || holdingsAccountExternalIds.size > 0)) {
    const secById = new Map();
    for (const sec of plaidSecurities) {
      if (sec?.security_id) secById.set(sec.security_id, sec);
    }

    const classifySecurityType = (sec) => {
      const t = String(sec?.type || '').toLowerCase();
      const sub = String(sec?.subtype || '').toLowerCase();
      const name = String(sec?.name || '').toLowerCase();
      if (t === 'cash' || sub.includes('money market') || sub.includes('cash') || sec?.is_cash_equivalent) {
        return 'cash';
      }
      if (t === 'etf' || sub === 'etf') return 'etf';
      if (t === 'mutual fund' || sub.includes('mutual fund')) return 'mutual_fund';
      if (t === 'fixed income' || sub.includes('bond') || sub.includes('treasury') || sub.includes('cd') || name.includes('bond')) {
        return 'fixed_income';
      }
      if (t === 'equity' || sub === 'common stock' || sub === 'preferred stock') return 'equity';
      return 'other';
    };

    const syncedAccDocIds = new Set();
    for (const extAccId of holdingsAccountExternalIds) {
      const docId = accountIdMap.get(extAccId);
      if (docId) syncedAccDocIds.add(docId);
    }
    for (const h of plaidHoldings) {
      const docId = accountIdMap.get(h.account_id);
      if (docId) syncedAccDocIds.add(docId);
    }

    // Aggregate duplicate (accountId, securityId) rows if any brokerage splits lots across rows
    const aggregatedHoldings = new Map();
    for (const h of plaidHoldings) {
      const accountDocId = accountIdMap.get(h.account_id);
      if (!accountDocId || !h.security_id) continue;
      const qty = Number(h.quantity || 0);
      const valCents = Math.round(Number(h.institution_value || 0) * 100);
      if (qty === 0 && valCents === 0) continue;

      const sec = secById.get(h.security_id) || {};
      const safeSecId = String(h.security_id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      const holdingDocId = `${accountDocId}_${safeSecId}`;
      const priceNum = Number(h.institution_price ?? sec.close_price ?? 0);
      const priceCents = Math.round(priceNum * 100);
      const hasCostBasis = h.cost_basis !== null && h.cost_basis !== undefined && Number.isFinite(Number(h.cost_basis));
      const costBasisCents = hasCostBasis ? Math.round(Number(h.cost_basis) * 100) : null;

      const existingAgg = aggregatedHoldings.get(holdingDocId);
      if (existingAgg) {
        existingAgg.quantity = Number((existingAgg.quantity + qty).toFixed(6));
        existingAgg.marketValueCents += valCents;
        if (existingAgg.costBasisCents !== null && costBasisCents !== null) {
          existingAgg.costBasisCents += costBasisCents;
        } else if (costBasisCents === null) {
          existingAgg.costBasisCents = null;
        }
      } else {
        const rawTicker = String(sec.ticker_symbol || '').trim().toUpperCase();
        const rawName = String(sec.name || rawTicker || 'Security').trim().slice(0, 140);
        const ticker = rawTicker
          ? rawTicker.slice(0, 24)
          : classifySecurityType(sec) === 'cash'
            ? 'CASH'
            : rawName.slice(0, 12).toUpperCase();

        aggregatedHoldings.set(holdingDocId, {
          ownerId,
          accountId: accountDocId,
          connectionId: connectionDoc.id,
          securityId: String(h.security_id).slice(0, 128),
          ticker,
          name: rawName,
          securityType: classifySecurityType(sec),
          rawType: String(sec.subtype || sec.type || 'other').slice(0, 48),
          quantity: Number(qty.toFixed(6)),
          priceCents,
          marketValueCents: valCents,
          costBasisCents,
          priceAsOf: h.institution_price_as_of || sec.close_price_as_of || null,
          avgHoldingYears: null,
          holdingPeriodCapped: false,
          firstAcquiredDate: null,
          updatedAt: nowIso,
        });
      }
    }

    // 3c. Compute weighted average holding duration (years) from 24-month Plaid /investments/transactions/get
    if (aggregatedHoldings.size > 0 && typeof plaid.investmentsTransactionsGet === 'function') {
      const endIso = nowIso.slice(0, 10);
      const startDt = new Date(Date.now() - 730 * 86400000);
      const startIso = startDt.toISOString().slice(0, 10);
      const buysByHoldingDocId = new Map();
      let invTxFetched = false;

      try {
        let offset = 0;
        for (let page = 0; page < 4; page++) {
          const invTxResp = await plaid.investmentsTransactionsGet({
            access_token: accessToken,
            start_date: startIso,
            end_date: endIso,
            options: { count: 500, offset },
          });
          invTxFetched = true;
          const batchTxs = invTxResp.data.investment_transactions || [];
          for (const itx of batchTxs) {
            if (!itx?.account_id || !itx?.security_id || !itx?.date) continue;
            const tType = String(itx.type || '').toLowerCase();
            const tSub = String(itx.subtype || '').toLowerCase();
            const qty = Number(itx.quantity || 0);
            const isBuyLike =
              tType === 'buy' ||
              tSub === 'buy' ||
              tSub === 'dividend reinvestment' ||
              tSub === 'contribution' ||
              (tType === 'transfer' && qty > 0);
            if (!isBuyLike) continue;
            const accDocId = accountIdMap.get(itx.account_id);
            if (!accDocId) continue;
            const safeSecId = String(itx.security_id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
            const key = `${accDocId}_${safeSecId}`;
            const list = buysByHoldingDocId.get(key) || [];
            list.push({
              date: itx.date,
              qty: Math.abs(qty),
              amount: Math.abs(Number(itx.amount || 0)),
            });
            buysByHoldingDocId.set(key, list);
          }
          offset += batchTxs.length;
          if (offset >= Number(invTxResp.data.total_investment_transactions || 0) || batchTxs.length === 0) {
            break;
          }
        }
      } catch (err) {
        const code = err.response?.data?.error_code;
        if (!['NO_INVESTMENT_ACCOUNTS', 'PRODUCTS_NOT_SUPPORTED', 'ADDITIONAL_CONSENT_REQUIRED', 'INVALID_PRODUCT'].includes(code)) {
          console.warn('Plaid investmentsTransactionsGet warning:', code || err.message);
        }
      }

      if (invTxFetched) {
        const nowMs = Date.now();
        const yearMs = 365.25 * 86400000;
        for (const [docId, payload] of aggregatedHoldings.entries()) {
          if (payload.securityType === 'cash') continue;
          const buys = buysByHoldingDocId.get(docId) || [];
          if (buys.length === 0) {
            // Held today with zero buys in the last 24 months => held 2+ years
            payload.avgHoldingYears = 2.0;
            payload.holdingPeriodCapped = true;
            payload.firstAcquiredDate = null;
            continue;
          }
          let earliest = buys[0].date;
          let totalBuyQty = 0;
          let weightedAgeSum = 0;
          let weightSum = 0;
          const useQtyWeights = buys.every((b) => b.qty > 0) && payload.quantity > 0;

          for (const b of buys) {
            if (b.date < earliest) earliest = b.date;
            const parsedMs = Date.parse(`${b.date}T00:00:00Z`);
            const ageYears = Number.isFinite(parsedMs) ? Math.max(0, (nowMs - parsedMs) / yearMs) : 0;
            const w = useQtyWeights ? b.qty : Math.max(b.amount, 1);
            totalBuyQty += b.qty;
            weightedAgeSum += ageYears * w;
            weightSum += w;
          }

          let capped = false;
          if (useQtyWeights && payload.quantity > totalBuyQty * 1.05) {
            // Remaining older shares predate the 24-month Plaid history window (>= 2.0 yrs)
            const priorQty = Math.max(0, payload.quantity - totalBuyQty);
            weightedAgeSum += 2.0 * priorQty;
            weightSum += priorQty;
            capped = true;
          }

          payload.avgHoldingYears =
            weightSum > 0 ? Math.round((weightedAgeSum / weightSum) * 10) / 10 : null;
          payload.holdingPeriodCapped = capped;
          payload.firstAcquiredDate = earliest;
        }
      }
    }

    const existingHoldSnap = await adminDb
      .collection('holdings')
      .where('ownerId', '==', ownerId)
      .get();

    // Preserve user-assigned fundingSource tags ('cash' | 'rsu') across Plaid refreshes
    const existingFundingByDocId = new Map();
    const existingFundingByAccTicker = new Map();
    for (const d of existingHoldSnap.docs) {
      const data = d.data();
      if (data.fundingSource === 'rsu' || data.fundingSource === 'cash') {
        existingFundingByDocId.set(d.id, data.fundingSource);
        if (data.accountId && data.ticker) {
          existingFundingByAccTicker.set(`${data.accountId}|${data.ticker}`, data.fundingSource);
        }
      }
    }

    const holdingOps = [];
    for (const [docId, payload] of aggregatedHoldings.entries()) {
      const preservedSource =
        existingFundingByDocId.get(docId) ||
        existingFundingByAccTicker.get(`${payload.accountId}|${payload.ticker}`) ||
        'cash';
      holdingOps.push({
        type: 'set',
        ref: adminDb.collection('holdings').doc(docId),
        data: { ...payload, fundingSource: preservedSource },
      });
    }
    for (const d of existingHoldSnap.docs) {
      const data = d.data();
      if (
        (syncedAccDocIds.has(data.accountId) || data.connectionId === connectionDoc.id) &&
        !aggregatedHoldings.has(d.id)
      ) {
        holdingOps.push({ type: 'delete', ref: d.ref });
      }
    }

    for (let i = 0; i < holdingOps.length; i += 400) {
      const batch = adminDb.batch();
      for (const op of holdingOps.slice(i, i + 400)) {
        if (op.type === 'set') batch.set(op.ref, op.data);
        else batch.delete(op.ref);
      }
      await batch.commit();
    }
    holdingsSyncedCount = aggregatedHoldings.size;
  }

  // 4. Upsert Transactions (skip full transactions read completely when Plaid returned 0 tx changes!)
  let addedCount = 0;
  let modifiedCount = 0;
  let removedCount = 0;
  let preloadedTxList = null;

  if (added.length > 0 || modified.length > 0 || removed.length > 0) {
    const existingTxSnap = await adminDb
      .collection('transactions')
      .where('ownerId', '==', ownerId)
      .get();
    const txByExternal = new Map();
    const txByOverlapKey = new Map();
    const txById = new Map();
    const dedupOverlapEnabled =
      Boolean(replaceConnectionId) ||
      (typeof conn.dedupOverlapUntil === 'string' && conn.dedupOverlapUntil > nowIso);

    existingTxSnap.docs.forEach((d) => {
      const data = d.data();
      txById.set(d.id, { id: d.id, ref: d.ref, ...data });
      const ext = data.externalId;
      if (ext) txByExternal.set(ext, d);
      if (dedupOverlapEnabled && !data.isSplit) {
        const oKey = `${data.accountId}|${data.date}|${data.amountCents}`;
        const list = txByOverlapKey.get(oKey) || [];
        list.push(d);
        txByOverlapKey.set(oKey, list);
      }
    });
    const claimedOverlapDocIds = new Set();
    const alreadyDeletedIds = new Set();
    const pendingOps = [];

    for (const tx of [...added, ...modified]) {
      let existing = txByExternal.get(tx.transaction_id);
      const pendingMatch = tx.pending_transaction_id
        ? txByExternal.get(tx.pending_transaction_id)
        : null;

      // Plaid convention: positive = outflow, negative = inflow -> normalize to Sampat convention (negative = outflow, positive = inflow)
      const normalizedCents = -Math.round(Number(tx.amount || 0) * 100);
      const dateStr = tx.date || tx.authorized_date || nowIso.slice(0, 10);
      const monthKey = dateStr.slice(0, 7);
      const rawName = (tx.name || tx.original_description || 'Bank Transaction').slice(0, 240);
      const defaultMerchant = (tx.merchant_name || tx.name || 'Merchant').slice(0, 160);
      const accountDocId = accountIdMap.get(tx.account_id) || `plaid_${tx.account_id}`;

      // When upgrading a legacy connection to 24-month history, match overlapping transactions in place
      // so new Plaid transaction_ids do not duplicate the last 90 days or wipe manual categories/notes
      let overlapMatched = false;
      if (!existing && !pendingMatch && dedupOverlapEnabled) {
        const oKey = `${accountDocId}|${dateStr}|${normalizedCents}`;
        const bucket = (txByOverlapKey.get(oKey) || []).filter(
          (d) => !claimedOverlapDocIds.has(d.id) && !alreadyDeletedIds.has(d.id)
        );
        if (bucket.length > 0) {
          const normRaw = normAccountText(rawName);
          const normMerch = normAccountText(defaultMerchant);
          const bestMatch =
            bucket.find((d) => {
              const dRaw = normAccountText(d.data().rawName);
              const dMerch = normAccountText(d.data().merchant);
              return (
                (normRaw && dRaw && (dRaw === normRaw || dRaw.includes(normRaw) || normRaw.includes(dRaw))) ||
                (normMerch && dMerch && (dMerch === normMerch || dMerch.includes(normMerch) || normMerch.includes(dMerch)))
              );
            }) || bucket[0];
          existing = bestMatch;
          claimedOverlapDocIds.add(bestMatch.id);
          overlapMatched = true;
        }
      }

      // Determine category/type: preserve user edits (or any overlap-migrated categorization) first
      const inherited =
        existing?.data()?.userModified || overlapMatched
          ? existing.data()
          : pendingMatch?.data()?.userModified
            ? pendingMatch.data()
            : null;

      let categoryId;
      let type;
      let merchant = defaultMerchant;
      let reviewed = false;
      let userModified = false;
      let notes = '';

      if (inherited) {
        categoryId = inherited.categoryId;
        type = inherited.type;
        merchant = inherited.merchant;
        reviewed = Boolean(inherited.reviewed);
        userModified = Boolean(inherited.userModified);
        notes = inherited.notes || '';
      } else {
        const matchedRule = findBestServerRule(rules, {
          merchant: defaultMerchant,
          rawName,
          accountId: accountDocId,
          amountCents: normalizedCents,
        });
        if (matchedRule) {
          categoryId = matchedRule.setCategoryId;
          type = matchedRule.setType;
        } else {
          const mappedCat = mapPlaidCategory(tx.personal_finance_category);
          categoryId = mappedCat.categoryId;
          type = mappedCat.type;
        }
      }

      const docRef = existing
        ? existing.ref
        : adminDb.collection('transactions').doc(`plaid_${tx.transaction_id}`);

      const txPayload = {
        ownerId,
        accountId: accountDocId,
        date: dateStr,
        monthKey,
        merchant,
        rawName,
        type,
        categoryId,
        amountCents: normalizedCents,
        pending: Boolean(tx.pending),
        reviewed,
        userModified,
        isSplit: false,
        externalId: tx.transaction_id,
        pendingTransactionId: tx.pending_transaction_id || '',
        notes,
        updatedAt: nowIso,
      };
      pendingOps.push({ kind: 'set', ref: docRef, data: txPayload });
      txById.set(docRef.id, {
        ...(txById.get(docRef.id) || {}),
        id: docRef.id,
        ref: docRef,
        ...txPayload,
      });

      // Delete superseded pending transaction immediately so pending + posted never duplicate
      if (pendingMatch && pendingMatch.ref.id !== docRef.id && !alreadyDeletedIds.has(pendingMatch.ref.id)) {
        pendingOps.push({ kind: 'delete', ref: pendingMatch.ref });
        alreadyDeletedIds.add(pendingMatch.ref.id);
        txById.delete(pendingMatch.ref.id);
        removedCount++;
      }

      if (existing) modifiedCount++;
      else addedCount++;
    }

    for (const rem of removed) {
      const existing = txByExternal.get(rem.transaction_id);
      if (existing && !alreadyDeletedIds.has(existing.ref.id)) {
        pendingOps.push({ kind: 'delete', ref: existing.ref });
        alreadyDeletedIds.add(existing.ref.id);
        txById.delete(existing.ref.id);
        removedCount++;
      }
    }

    for (let i = 0; i < pendingOps.length; i += 400) {
      const batch = adminDb.batch();
      for (const op of pendingOps.slice(i, i + 400)) {
        if (op.kind === 'delete') batch.delete(op.ref);
        else batch.set(op.ref, op.data, { merge: true });
      }
      await batch.commit();
    }

    preloadedTxList = Array.from(txById.values());
  }

  // 5. Save updated cursor & status
  await connectionDoc.ref.set(
    {
      syncCursor: cursor,
      status: 'healthy',
      lastSyncedAt: nowIso,
    },
    { merge: true }
  );

  // 5b. Automatically pair high-confidence opposite-sign internal transfers across accounts (reusing in-memory tx list)
  let pairedCount = 0;
  if (addedCount > 0 && preloadedTxList) {
    pairedCount = await autoPairWorkspaceTransfers(ownerId, { preloadedTxList }).catch((err) => {
      console.warn('Auto-pair transfers warning:', err.message);
      return 0;
    });
  }

  // 6. Record today's Net Worth snapshot
  await recordDailySnapshot(ownerId);

  return {
    addedCount,
    modifiedCount,
    removedCount,
    pairedCount,
    migratedAccountsCount,
    accountsSynced: latestAccounts.length,
    holdingsSyncedCount,
  };
}

const SERVER_TRANSFER_KEYWORDS = [
  'transfer', 'payment', 'autopay', 'auto pay', 'pymt', 'epay', 'e-pay', 'ach',
  'credit card', 'card pmt', 'thank you', 'online pmt', 'mobile pmt', 'bill pay',
  'zelle', 'venmo', 'withdrawal', 'deposit', 'move money', 'internal',
  'robinhood', 'chase', 'vanguard', 'schwab', 'fidelity', 'amex', 'american express',
  'citi', 'capital one', 'discover', 'apple card', 'bofa', 'bank of america',
  'wells fargo', 'marcus', 'ally', 'sofi', 'betterment', 'wealthfront',
];

function parseIsoDateMs(dateStr) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function txHasTransferSignal(tx, counterpartyAccount) {
  const hay = `${tx.merchant || ''} ${tx.rawName || ''} ${tx.notes || ''}`.toLowerCase();
  if (SERVER_TRANSFER_KEYWORDS.some((kw) => hay.includes(kw))) return true;
  if (counterpartyAccount) {
    const inst = String(counterpartyAccount.institution || '').trim().toLowerCase();
    const name = String(counterpartyAccount.name || '').trim().toLowerCase();
    if (inst.length >= 3 && hay.includes(inst)) return true;
    const firstWord = name.split(/\s+/)[0] || '';
    if (firstWord.length >= 4 && hay.includes(firstWord)) return true;
  }
  return false;
}

async function autoPairWorkspaceTransfers(ownerId, { maxDays = 5, preloadedTxList = null } = {}) {
  const accSnap = await adminDb.collection('accounts').where('ownerId', '==', ownerId).get();
  const accountMap = new Map(accSnap.docs.map((d) => [d.id, d.data()]));
  const txList = preloadedTxList
    ? preloadedTxList
    : (await adminDb.collection('transactions').where('ownerId', '==', ownerId).get()).docs.map(
        (d) => ({ id: d.id, ref: d.ref, ...d.data() })
      );

  // Respect already-linked 2-leg transfer pairs
  const byPairId = new Map();
  for (const tx of txList) {
    if (tx.transferPairId && tx.type === 'transfer') {
      const arr = byPairId.get(tx.transferPairId) || [];
      arr.push(tx);
      byPairId.set(tx.transferPairId, arr);
    }
  }
  const claimedIds = new Set();
  for (const legs of byPairId.values()) {
    if (legs.length === 2 && legs[0].accountId !== legs[1].accountId) {
      claimedIds.add(legs[0].id);
      claimedIds.add(legs[1].id);
    }
  }

  const outflowsByAbs = new Map();
  const inflowsByAbs = new Map();
  for (const tx of txList) {
    if (claimedIds.has(tx.id) || tx.isSplit || !tx.amountCents) continue;
    const abs = Math.abs(tx.amountCents);
    if (tx.amountCents < 0) {
      const arr = outflowsByAbs.get(abs) || [];
      arr.push(tx);
      outflowsByAbs.set(abs, arr);
    } else {
      const arr = inflowsByAbs.get(abs) || [];
      arr.push(tx);
      inflowsByAbs.set(abs, arr);
    }
  }

  const candidates = [];
  for (const [absAmount, outflows] of outflowsByAbs.entries()) {
    const inflows = inflowsByAbs.get(absAmount);
    if (!inflows || inflows.length === 0) continue;
    for (const outTx of outflows) {
      const outMs = parseIsoDateMs(outTx.date);
      const fromAcc = accountMap.get(outTx.accountId);
      for (const inTx of inflows) {
        if (outTx.accountId === inTx.accountId) continue;
        const diffDays = Math.abs(outMs - parseIsoDateMs(inTx.date)) / 86400000;
        if (diffDays > maxDays) continue;

        const bothTransfer = outTx.type === 'transfer' && inTx.type === 'transfer';
        const oneTransfer = !bothTransfer && (outTx.type === 'transfer' || inTx.type === 'transfer');
        const toAcc = accountMap.get(inTx.accountId);
        const isDebtLeg =
          fromAcc?.group === 'Credit Cards' ||
          toAcc?.group === 'Credit Cards' ||
          fromAcc?.group === 'Loans' ||
          toAcc?.group === 'Loans';
        const keywordMatch = txHasTransferSignal(outTx, toAcc) || txHasTransferSignal(inTx, fromAcc);

        // Conservative auto-pairing rules:
        // 1. Both already transfers -> link with transferPairId
        // 2. One is transfer & other was NOT manually edited -> mark other as transfer & link
        // 3. Neither is transfer -> only auto-pair if NEITHER was manually edited AND strong signal exists
        const nonTransferLegUserModified =
          (outTx.type !== 'transfer' && outTx.userModified) ||
          (inTx.type !== 'transfer' && inTx.userModified);

        if (!bothTransfer && nonTransferLegUserModified) continue;
        if (!bothTransfer && !oneTransfer && !(keywordMatch || isDebtLeg)) continue;

        let score = 0;
        if (bothTransfer) score += 1000;
        else if (oneTransfer) score += 600;
        if (keywordMatch) score += 200;
        if (isDebtLeg) score += 100;
        score += (maxDays - diffDays) * 30;
        if (outMs <= parseIsoDateMs(inTx.date)) score += 10;

        candidates.push({ outTx, inTx, isDebtLeg, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const updates = [];
  const nowIso = new Date().toISOString();
  let pairedCount = 0;

  for (const c of candidates) {
    if (claimedIds.has(c.outTx.id) || claimedIds.has(c.inTx.id)) continue;
    claimedIds.add(c.outTx.id);
    claimedIds.add(c.inTx.id);

    const pairId = `tp_${crypto
      .createHash('sha256')
      .update([c.outTx.id, c.inTx.id].sort().join('|'))
      .digest('hex')
      .slice(0, 16)}`;
    const categoryId =
      c.isDebtLeg || c.outTx.categoryId === 'cc_payment' || c.inTx.categoryId === 'cc_payment'
        ? 'cc_payment'
        : 'inv_transfer';

    for (const tx of [c.outTx, c.inTx]) {
      const nextData = {
        transferPairId: pairId,
        updatedAt: nowIso,
      };
      if (tx.type !== 'transfer') {
        nextData.type = 'transfer';
        nextData.categoryId = categoryId;
      }
      updates.push({ ref: tx.ref, data: nextData });
    }
    pairedCount++;
  }

  for (let i = 0; i < updates.length; i += 400) {
    const batch = adminDb.batch();
    for (const upd of updates.slice(i, i + 400)) {
      batch.set(upd.ref, upd.data, { merge: true });
    }
    await batch.commit();
  }

  return pairedCount;
}

async function recordDailySnapshot(ownerId) {
  const accSnap = await adminDb
    .collection('accounts')
    .where('ownerId', '==', ownerId)
    .get();

  let assetsCents = 0;
  let liabilitiesCents = 0;
  let cashCents = 0;
  let investmentsCents = 0;
  let manualCents = 0;
  let creditCents = 0;
  let loansCents = 0;

  accSnap.docs.forEach((d) => {
    const a = d.data();
    if (a.includeInNetWorth === false) return;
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
  });

  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const snapId = `${ownerId}_${today}`;

  await adminDb.collection('snapshots').doc(snapId).set(
    {
      ownerId,
      date: today,
      netWorthCents: assetsCents - liabilitiesCents,
      assetsCents,
      liabilitiesCents,
      cashCents,
      investmentsCents,
      manualCents,
      creditCents,
      loansCents,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  return { date: today, netWorthCents: assetsCents - liabilitiesCents };
}

// ============================================================================
// Express App, Platform Allowlist & Auth Middleware
// ============================================================================
const app = express();
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

function timingSafeSecretMatch(expected, provided) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(provided || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

let platformAccessCache = { value: null, expiresAt: 0 };

function isQuotaExhaustedError(err) {
  return Boolean(
    err &&
      (err.code === 8 ||
        String(err.code || '').includes('RESOURCE_EXHAUSTED') ||
        String(err.message || '').includes('RESOURCE_EXHAUSTED') ||
        String(err.message || '').includes('Quota exceeded'))
  );
}

async function getPlatformAccessConfig(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && platformAccessCache.value && now < platformAccessCache.expiresAt) {
    return platformAccessCache.value;
  }
  const doc = await adminDb.collection('platformConfig').doc('access').get();
  const data = doc.exists ? doc.data() || {} : {};
  // Default true so approved or new Google users can self-create their own isolated BYOK workspace
  const allowSelfSignup =
    data.allowSelfSignup !== undefined ? Boolean(data.allowSelfSignup) : true;

  const approvedOwnerEmails = new Set([PRIMARY_OWNER_EMAIL]);
  if (Array.isArray(data.approvedOwnerEmails)) {
    for (const raw of data.approvedOwnerEmails) {
      const normalized = String(raw || '').trim().toLowerCase();
      if (normalized && EMAIL_REGEX.test(normalized)) {
        approvedOwnerEmails.add(normalized);
      }
    }
  }

  const revokedOwnerEmails = new Set();
  if (Array.isArray(data.revokedOwnerEmails)) {
    for (const raw of data.revokedOwnerEmails) {
      const normalized = String(raw || '').trim().toLowerCase();
      if (normalized && EMAIL_REGEX.test(normalized) && normalized !== PRIMARY_OWNER_EMAIL) {
        revokedOwnerEmails.add(normalized);
      }
    }
  }

  const result = { allowSelfSignup, approvedOwnerEmails, revokedOwnerEmails };
  platformAccessCache = { value: result, expiresAt: now + 60_000 };
  return result;
}

async function verifyBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return adminAuth.verifyIdToken(match[1]);
}

async function resolveWorkspaceForUser(decoded) {
  const email = (decoded.email || '').trim().toLowerCase();
  const verified = decoded.email_verified === true;
  if (!email || !verified) return null;

  const isPlatformAdmin = email === PRIMARY_OWNER_EMAIL;
  const accessCfg = await getPlatformAccessConfig();

  // Revoked users are blocked even when open self-signup is enabled
  if (!isPlatformAdmin && accessCfg.revokedOwnerEmails.has(email)) {
    return null;
  }

  const wsRef = adminDb.collection('workspaces').doc(decoded.uid);
  const wsDoc = await wsRef.get();
  const existingData = wsDoc.exists ? wsDoc.data() || {} : null;
  const hasActiveOwnWorkspace = Boolean(
    existingData &&
      existingData.ownerId === decoded.uid &&
      existingData.active !== false
  );

  // 1. Platform Admin, Existing Active Owner (self-created or invited), or Pre-Approved Owner
  if (isPlatformAdmin || hasActiveOwnWorkspace || accessCfg.approvedOwnerEmails.has(email)) {
    const nowIso = new Date().toISOString();
    if (!wsDoc.exists) {
      await wsRef.set({
        ownerId: decoded.uid,
        ownerEmail: email,
        workspaceName: 'Personal Wealth',
        active: true,
        signupMethod: isPlatformAdmin ? 'admin' : 'invited',
        sharedWithEmails: [],
        editorEmails: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return {
        role: 'owner',
        isPlatformAdmin,
        workspaceOwnerId: decoded.uid,
        ownerEmail: email,
        workspaceName: 'Personal Wealth',
        sharedWithEmails: [],
        editorEmails: [],
      };
    }
    const d = existingData || {};
    if (d.active === false || !d.ownerEmail) {
      await wsRef.set(
        {
          ownerId: decoded.uid,
          ownerEmail: d.ownerEmail || email,
          active: true,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }
    return {
      role: 'owner',
      isPlatformAdmin,
      workspaceOwnerId: decoded.uid,
      ownerEmail: d.ownerEmail || email,
      workspaceName: d.workspaceName || 'Personal Wealth',
      sharedWithEmails: Array.isArray(d.sharedWithEmails) ? d.sharedWithEmails : [],
      editorEmails: Array.isArray(d.editorEmails) ? d.editorEmails : [],
    };
  }

  // 2. Shared Household Member (invited to an active owner's workspace — never sees Create Workspace or BYOK Plaid setup)
  const sharedSnap = await adminDb
    .collection('workspaces')
    .where('sharedWithEmails', 'array-contains', email)
    .get();
  const activeSharedDoc = sharedSnap.docs.find((doc) => doc.data()?.active !== false);
  if (!activeSharedDoc) return null;

  const d = activeSharedDoc.data() || {};
  const editors = Array.isArray(d.editorEmails) ? d.editorEmails : [];
  return {
    role: editors.includes(email) ? 'editor' : 'viewer',
    isPlatformAdmin: false,
    workspaceOwnerId: activeSharedDoc.id,
    ownerEmail: d.ownerEmail || PRIMARY_OWNER_EMAIL,
    workspaceName: d.workspaceName || 'Shared Household',
    sharedWithEmails: [],
    editorEmails: [],
  };
}

async function requireAuth(req, res, next) {
  let decoded;
  try {
    decoded = await verifyBearerToken(req);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
  if (!decoded) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token' });
  }
  try {
    const ws = await resolveWorkspaceForUser(decoded);
    if (!ws) {
      return res.status(403).json({ error: 'Account is not authorized for this workspace.' });
    }
    req.user = decoded;
    req.workspaceOwnerId = ws.workspaceOwnerId;
    req.role = ws.role;
    req.isPlatformAdmin = Boolean(ws.isPlatformAdmin);
    req.workspace = ws;
    return next();
  } catch (err) {
    console.error('Workspace auth resolution error:', err.message);
    if (isQuotaExhaustedError(err)) {
      return res.status(503).json({
        error: 'quota_exceeded',
        message:
          'Cloud Firestore reached its daily free-tier quota during bank syncing. Quota resets automatically at midnight Pacific Time.',
      });
    }
    return res.status(500).json({ error: 'Temporary error loading workspace.' });
  }
}

function requireOwner(req, res, next) {
  if (req.role !== 'owner') {
    return res.status(403).json({ error: 'Only the workspace owner can perform this action.' });
  }
  return next();
}

function requirePlatformAdmin(req, res, next) {
  const email = (req.user?.email || '').trim().toLowerCase();
  if (!req.isPlatformAdmin || email !== PRIMARY_OWNER_EMAIL) {
    return res.status(403).json({ error: 'Platform admin permission is required.' });
  }
  return next();
}

function requireEditor(req, res, next) {
  if (req.role !== 'owner' && req.role !== 'editor') {
    return res.status(403).json({ error: 'Editor permission is required for this action.' });
  }
  return next();
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', plaidConfigured: isServerDefaultPlaidConfigured(), plaidEnv: PLAID_ENV });
});

// Resolve whether the signed-in Google account is authorized (owner, editor, viewer) or eligible to create a workspace
app.get('/api/workspace/context', async (req, res) => {
  let decoded;
  try {
    decoded = await verifyBearerToken(req);
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
  if (!decoded) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token' });
  }
  try {
    const email = (decoded.email || '').trim().toLowerCase();
    const verified = decoded.email_verified === true;
    const ws = await resolveWorkspaceForUser(decoded);
    if (!ws) {
      const accessCfg = await getPlatformAccessConfig();
      const revoked = accessCfg.revokedOwnerEmails.has(email);
      return res.json({
        authorized: false,
        email,
        canCreateWorkspace: Boolean(email && verified && !revoked && accessCfg.allowSelfSignup),
        revoked,
      });
    }
    return res.json({
      authorized: true,
      email,
      role: ws.role,
      isPlatformAdmin: Boolean(ws.isPlatformAdmin),
      workspaceOwnerId: ws.workspaceOwnerId,
      ownerEmail: ws.ownerEmail,
      workspaceName: ws.workspaceName || 'Personal Wealth',
      sharedWithEmails: ws.sharedWithEmails,
      editorEmails: ws.editorEmails,
    });
  } catch (err) {
    console.error('Workspace context error:', err.message);
    if (isQuotaExhaustedError(err)) {
      return res.status(503).json({
        error: 'quota_exceeded',
        message:
          'Cloud Firestore reached its daily free-tier quota during bank syncing. Quota resets automatically at midnight Pacific Time.',
      });
    }
    return res.status(500).json({ error: 'Temporary error loading workspace.' });
  }
});

// Self-service workspace creation for any verified Google user (when allowSelfSignup is enabled)
// Strictly isolated: never inherits the admin's data or Plaid credentials.
app.post('/api/workspace/create', async (req, res) => {
  try {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      return res.status(401).json({ error: 'Missing Authorization Bearer token' });
    }
    const email = (decoded.email || '').trim().toLowerCase();
    if (!email || decoded.email_verified !== true || !EMAIL_REGEX.test(email)) {
      return res.status(403).json({ error: 'A verified Google email address is required.' });
    }

    // If user already has an authorized workspace (owner or shared member), return it directly
    const existing = await resolveWorkspaceForUser(decoded);
    if (existing) {
      return res.json({
        authorized: true,
        email,
        role: existing.role,
        isPlatformAdmin: Boolean(existing.isPlatformAdmin),
        workspaceOwnerId: existing.workspaceOwnerId,
        ownerEmail: existing.ownerEmail,
        workspaceName: existing.workspaceName || 'Personal Wealth',
        sharedWithEmails: existing.sharedWithEmails,
        editorEmails: existing.editorEmails,
      });
    }

    const accessCfg = await getPlatformAccessConfig();
    if (accessCfg.revokedOwnerEmails.has(email)) {
      return res.status(403).json({
        error: 'Workspace access for this account has been revoked by the platform admin.',
      });
    }
    if (!accessCfg.allowSelfSignup && !accessCfg.approvedOwnerEmails.has(email)) {
      return res.status(403).json({
        error: 'Self-service workspace creation is currently paused (invite-only mode).',
      });
    }

    const rawName = String(req.body?.workspaceName || '').trim().slice(0, 60);
    const workspaceName = rawName || 'Personal Wealth';
    const nowIso = new Date().toISOString();

    await adminDb.collection('workspaces').doc(decoded.uid).set(
      {
        ownerId: decoded.uid,
        ownerEmail: email,
        workspaceName,
        active: true,
        signupMethod: 'self_service',
        sharedWithEmails: [],
        editorEmails: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    return res.json({
      authorized: true,
      email,
      role: 'owner',
      isPlatformAdmin: false,
      workspaceOwnerId: decoded.uid,
      ownerEmail: email,
      workspaceName,
      sharedWithEmails: [],
      editorEmails: [],
    });
  } catch (err) {
    console.error('Failed to create workspace:', err.message);
    return res.status(500).json({ error: 'Failed to create workspace. Please try again.' });
  }
});

// Owner-only: rename workspace display name
app.put('/api/workspace/name', requireAuth, requireOwner, async (req, res) => {
  try {
    const rawName = String(req.body?.workspaceName || '').trim();
    if (!rawName || rawName.length > 60) {
      return res.status(400).json({ error: 'Enter a workspace name between 1 and 60 characters.' });
    }
    const nowIso = new Date().toISOString();
    await adminDb.collection('workspaces').doc(req.workspaceOwnerId).set(
      {
        workspaceName: rawName,
        updatedAt: nowIso,
      },
      { merge: true }
    );
    res.json({ ok: true, workspaceName: rawName });
  } catch (err) {
    console.error('Failed to rename workspace:', err.message);
    res.status(500).json({ error: 'Failed to rename workspace.' });
  }
});

// Owner-only: update shared household members & their roles (viewer vs editor)
app.put('/api/workspace/members', requireAuth, requireOwner, async (req, res) => {
  try {
    const members = Array.isArray(req.body?.members) ? req.body.members : null;
    if (!members || members.length > 10) {
      return res.status(400).json({ error: 'Provide up to 10 valid email entries.' });
    }
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const [accessCfg, allWorkspacesSnap] = await Promise.all([
      getPlatformAccessConfig(),
      adminDb.collection('workspaces').get(),
    ]);

    const otherSharedEmails = new Set();
    const otherActiveOwnerEmails = new Set();
    for (const doc of allWorkspacesSnap.docs) {
      if (doc.id === req.workspaceOwnerId) continue;
      const d = doc.data() || {};
      if (d.active === false) continue;
      const ownerEm = String(d.ownerEmail || '').trim().toLowerCase();
      if (ownerEm) otherActiveOwnerEmails.add(ownerEm);
      if (Array.isArray(d.sharedWithEmails)) {
        for (const em of d.sharedWithEmails) {
          otherSharedEmails.add(String(em || '').trim().toLowerCase());
        }
      }
    }

    const sharedSet = new Set();
    const editorSet = new Set();
    for (const entry of members) {
      const email = String(entry?.email || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(email) || email.length > 320) {
        return res.status(400).json({ error: `Invalid email address: ${entry?.email || ''}` });
      }
      if (email === myEmail) continue;
      if (accessCfg.approvedOwnerEmails.has(email) || otherActiveOwnerEmails.has(email)) {
        return res.status(400).json({
          error: `${email} already has an independent Sampat workspace and cannot be added to a shared household.`,
        });
      }
      if (otherSharedEmails.has(email)) {
        return res.status(400).json({
          error: `${email} is already a member of another Sampat household workspace.`,
        });
      }
      sharedSet.add(email);
      if (entry?.role === 'editor') {
        editorSet.add(email);
      }
    }
    const sharedWithEmails = Array.from(sharedSet);
    const editorEmails = Array.from(editorSet);
    const nowIso = new Date().toISOString();

    await adminDb.collection('workspaces').doc(req.workspaceOwnerId).set(
      {
        ownerId: req.workspaceOwnerId,
        ownerEmail: myEmail,
        active: true,
        sharedWithEmails,
        editorEmails,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    res.json({ ok: true, sharedWithEmails, editorEmails });
  } catch (err) {
    console.error('Failed to update shared workspace members:', err.message);
    res.status(500).json({ error: 'Failed to update shared access settings.' });
  }
});

// ============================================================================
// Platform Admin: Workspaces, Sign-Up Mode & Approved Users (/platformConfig/access)
// ============================================================================
async function buildApprovedUsersPayload() {
  const [accessCfg, wsSnap, plaidCfgSnap, connSnap] = await Promise.all([
    getPlatformAccessConfig(),
    adminDb.collection('workspaces').get(),
    adminDb.collection('userPlaidConfigs').get(),
    adminDb.collection('plaidConnections').get(),
  ]);

  const wsByEmail = new Map();
  for (const doc of wsSnap.docs) {
    const data = doc.data() || {};
    const email = String(data.ownerEmail || '').trim().toLowerCase();
    if (email) wsByEmail.set(email, { id: doc.id, ...data });
  }

  const byokByOwnerId = new Map();
  for (const doc of plaidCfgSnap.docs) {
    byokByOwnerId.set(doc.id, doc.data() || {});
  }

  const connCountByOwnerId = new Map();
  for (const doc of connSnap.docs) {
    const oid = doc.data()?.ownerId;
    if (oid) connCountByOwnerId.set(oid, (connCountByOwnerId.get(oid) || 0) + 1);
  }

  // Union of admin + active/existing workspace owners + pre-approved emails + revoked emails
  const emailSet = new Set([PRIMARY_OWNER_EMAIL]);
  for (const em of wsByEmail.keys()) emailSet.add(em);
  for (const em of accessCfg.approvedOwnerEmails) emailSet.add(em);
  for (const em of accessCfg.revokedOwnerEmails) emailSet.add(em);

  const users = Array.from(emailSet)
    .map((email) => {
      const isAdmin = email === PRIMARY_OWNER_EMAIL;
      const ws = wsByEmail.get(email);
      const isRevoked = !isAdmin && (accessCfg.revokedOwnerEmails.has(email) || ws?.active === false);
      const status = isRevoked ? 'revoked' : ws ? 'active' : 'invited';
      const byok = ws ? byokByOwnerId.get(ws.id) : null;
      const hasByok = Boolean(byok?.plaidClientId && byok?.encryptedPlaidSecret);
      const hasServerDefault = isAdmin && isServerDefaultPlaidConfigured();
      const plaidSource = hasByok ? 'byok' : hasServerDefault ? 'server_default' : 'none';
      const plaidEnv = hasByok
        ? String(byok.plaidEnv || 'production').toLowerCase()
        : hasServerDefault
          ? PLAID_ENV
          : null;
      return {
        email,
        isAdmin,
        status,
        signupMethod: isAdmin
          ? 'admin'
          : ws?.signupMethod === 'self_service'
            ? 'self_service'
            : 'invited',
        workspaceName: ws?.workspaceName || '',
        plaidConfigured: plaidSource !== 'none',
        plaidSource,
        plaidEnv,
        connectedBanksCount: ws ? connCountByOwnerId.get(ws.id) || 0 : 0,
        sharedMembersCount: ws && Array.isArray(ws.sharedWithEmails) ? ws.sharedWithEmails.length : 0,
      };
    })
    .sort((a, b) => {
      if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
      const rank = { active: 0, invited: 1, revoked: 2 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return a.email.localeCompare(b.email);
    });

  return {
    adminEmail: PRIMARY_OWNER_EMAIL,
    appUrl: APP_PUBLIC_URL,
    allowSelfSignup: accessCfg.allowSelfSignup,
    users,
  };
}

app.get('/api/admin/approved-users', requireAuth, requirePlatformAdmin, async (_req, res) => {
  try {
    const payload = await buildApprovedUsersPayload();
    res.json(payload);
  } catch (err) {
    console.error('Failed to load approved users:', err.message);
    res.status(500).json({ error: 'Failed to load approved users.' });
  }
});

app.put('/api/admin/approved-users', requireAuth, requirePlatformAdmin, async (req, res) => {
  try {
    const current = await getPlatformAccessConfig();
    let allowSelfSignup = current.allowSelfSignup;
    const approvedSet = new Set(current.approvedOwnerEmails);
    approvedSet.delete(PRIMARY_OWNER_EMAIL);
    const revokedSet = new Set(current.revokedOwnerEmails);

    const adminWsDoc = await adminDb.collection('workspaces').doc(req.workspaceOwnerId).get();
    const adminSharedSet = new Set(
      (adminWsDoc.exists && Array.isArray(adminWsDoc.data()?.sharedWithEmails)
        ? adminWsDoc.data().sharedWithEmails
        : []
      ).map((e) => String(e || '').trim().toLowerCase())
    );

    const nowIso = new Date().toISOString();
    const wsSnap = await adminDb.collection('workspaces').get();
    const wsDocsByEmail = new Map();
    for (const doc of wsSnap.docs) {
      const em = String(doc.data()?.ownerEmail || '').trim().toLowerCase();
      if (em) wsDocsByEmail.set(em, doc);
    }

    if (typeof req.body?.allowSelfSignup === 'boolean') {
      allowSelfSignup = req.body.allowSelfSignup;
    }

    if (typeof req.body?.addEmail === 'string' && req.body.addEmail.trim()) {
      const email = req.body.addEmail.trim().toLowerCase();
      if (!EMAIL_REGEX.test(email) || email.length > 320) {
        return res.status(400).json({ error: `Invalid email address: ${req.body.addEmail}` });
      }
      if (email === PRIMARY_OWNER_EMAIL) {
        return res.status(400).json({ error: 'Your admin account is always approved.' });
      }
      if (adminSharedSet.has(email)) {
        return res.status(400).json({
          error: `${email} is currently in your Shared Household. Remove them from Shared Access first if you want them to have an independent workspace.`,
        });
      }
      approvedSet.add(email);
      revokedSet.delete(email);
      const existingWs = wsDocsByEmail.get(email);
      if (existingWs) {
        await existingWs.ref.set({ active: true, updatedAt: nowIso }, { merge: true });
      }
    }

    if (typeof req.body?.revokeEmail === 'string' && req.body.revokeEmail.trim()) {
      const email = req.body.revokeEmail.trim().toLowerCase();
      if (email !== PRIMARY_OWNER_EMAIL && EMAIL_REGEX.test(email)) {
        approvedSet.delete(email);
        const existingWs = wsDocsByEmail.get(email);
        if (existingWs) {
          revokedSet.add(email);
          await existingWs.ref.set({ active: false, updatedAt: nowIso }, { merge: true });
        } else {
          // Was only an unused invite — remove cleanly
          revokedSet.delete(email);
        }
      }
    }

    if (typeof req.body?.restoreEmail === 'string' && req.body.restoreEmail.trim()) {
      const email = req.body.restoreEmail.trim().toLowerCase();
      if (email !== PRIMARY_OWNER_EMAIL && EMAIL_REGEX.test(email)) {
        revokedSet.delete(email);
        approvedSet.add(email);
        const existingWs = wsDocsByEmail.get(email);
        if (existingWs) {
          await existingWs.ref.set({ active: true, updatedAt: nowIso }, { merge: true });
        }
      }
    }

    // Backwards-compatible bulk emails list support
    if (Array.isArray(req.body?.emails)) {
      if (req.body.emails.length > 50) {
        return res.status(400).json({ error: 'Provide up to 50 valid email addresses.' });
      }
      approvedSet.clear();
      for (const raw of req.body.emails) {
        const email = String(raw || '').trim().toLowerCase();
        if (!EMAIL_REGEX.test(email) || email.length > 320) {
          return res.status(400).json({ error: `Invalid email address: ${raw || ''}` });
        }
        if (email === PRIMARY_OWNER_EMAIL) continue;
        if (adminSharedSet.has(email)) {
          return res.status(400).json({
            error: `${email} is currently in your Shared Household. Remove them from Shared Access first.`,
          });
        }
        approvedSet.add(email);
        revokedSet.delete(email);
      }
    }

    await adminDb.collection('platformConfig').doc('access').set(
      {
        adminEmail: PRIMARY_OWNER_EMAIL,
        allowSelfSignup,
        approvedOwnerEmails: Array.from(approvedSet),
        revokedOwnerEmails: Array.from(revokedSet),
        updatedAt: nowIso,
      },
      { merge: true }
    );
    platformAccessCache = { value: null, expiresAt: 0 };

    const payload = await buildApprovedUsersPayload();
    res.json({ ok: true, ...payload });
  } catch (err) {
    console.error('Failed to update approved users:', err.message);
    res.status(500).json({ error: 'Failed to update workspace access settings.' });
  }
});

// ============================================================================
// Workspace Owner BYOK Plaid API Configuration (/userPlaidConfigs/{ownerId})
// Strictly owner-only: Shared Household members NEVER see or modify this.
// ============================================================================
app.get('/api/settings/plaid-config', requireAuth, requireOwner, async (req, res) => {
  try {
    const [cfg, connSnap] = await Promise.all([
      getPlaidConfigForWorkspace(req.workspaceOwnerId),
      adminDb.collection('plaidConnections').where('ownerId', '==', req.workspaceOwnerId).get(),
    ]);
    res.json({
      configured: cfg.configured,
      source: cfg.source,
      env: cfg.env,
      maskedClientId: cfg.maskedClientId,
      redirectUri: APP_PUBLIC_URL,
      redirectUriConfigured: cfg.redirectUriConfigured,
      verifiedAt: cfg.verifiedAt,
      updatedAt: cfg.updatedAt,
      connectedBanksCount: connSnap.size,
      hasServerFallback: req.isPlatformAdmin && isServerDefaultPlaidConfigured(),
    });
  } catch (err) {
    console.error('Failed to read Plaid config:', err.message);
    res.status(500).json({ error: 'Failed to load Plaid API configuration.' });
  }
});

app.put('/api/settings/plaid-config', requireAuth, requireOwner, async (req, res) => {
  if (!process.env.TOKEN_ENCRYPTION_KEY) {
    return res.status(503).json({
      error: 'Server encryption key is not configured. Contact the platform admin.',
    });
  }

  const rawEnv = String(req.body?.plaidEnv || 'production').trim().toLowerCase();
  const plaidEnv = rawEnv === 'sandbox' ? 'sandbox' : rawEnv === 'production' ? 'production' : '';
  const plaidClientId = String(req.body?.plaidClientId || '').trim();
  const plaidSecret = String(req.body?.plaidSecret || '').trim();

  if (!plaidEnv) {
    return res.status(400).json({ error: 'Environment must be either production or sandbox.' });
  }
  if (!plaidClientId || plaidClientId.length < 10 || plaidClientId.length > 120 || /\s/.test(plaidClientId)) {
    return res.status(400).json({ error: 'Enter a valid Plaid Client ID (no spaces).' });
  }
  if (!plaidSecret || plaidSecret.length < 10 || plaidSecret.length > 160 || /\s/.test(plaidSecret)) {
    return res.status(400).json({ error: 'Enter a valid Plaid Secret key (no spaces).' });
  }

  try {
    const testPlaid = createPlaidClient({
      env: plaidEnv,
      clientId: plaidClientId,
      secret: plaidSecret,
    });

    // Live-verify credentials against Plaid before encrypting & saving
    const baseTestPayload = {
      user: { client_user_id: req.workspaceOwnerId },
      client_name: 'Sampat Personal Finance',
      products: [Products.Transactions],
      country_codes: [CountryCode.Us],
      language: 'en',
    };

    let redirectUriConfigured = true;
    try {
      await testPlaid.linkTokenCreate({
        ...baseTestPayload,
        redirect_uri: APP_PUBLIC_URL,
      });
    } catch (firstErr) {
      const errData = firstErr.response?.data || {};
      const errCode = String(errData.error_code || '');
      const errMsg = String(errData.error_message || '');
      if (errCode === 'INVALID_FIELD' && errMsg.toLowerCase().includes('redirect_uri')) {
        // Retry without redirect_uri so users can still verify keys & link non-OAuth banks
        await testPlaid.linkTokenCreate(baseTestPayload);
        redirectUriConfigured = false;
      } else {
        throw firstErr;
      }
    }

    const nowIso = new Date().toISOString();
    const myEmail = (req.user.email || '').trim().toLowerCase();

    await adminDb.collection('userPlaidConfigs').doc(req.workspaceOwnerId).set({
      ownerId: req.workspaceOwnerId,
      ownerEmail: myEmail,
      plaidEnv,
      plaidClientId,
      encryptedPlaidSecret: encryptSecret(plaidSecret),
      redirectUriConfigured,
      verifiedAt: nowIso,
      updatedAt: nowIso,
    });

    const connSnap = await adminDb
      .collection('plaidConnections')
      .where('ownerId', '==', req.workspaceOwnerId)
      .get();

    res.json({
      ok: true,
      configured: true,
      source: 'byok',
      env: plaidEnv,
      maskedClientId: maskClientId(plaidClientId),
      redirectUri: APP_PUBLIC_URL,
      redirectUriConfigured,
      verifiedAt: nowIso,
      updatedAt: nowIso,
      connectedBanksCount: connSnap.size,
      hasServerFallback: req.isPlatformAdmin && isServerDefaultPlaidConfigured(),
      redirectUriWarning: redirectUriConfigured
        ? null
        : `Keys verified! Tip: add ${APP_PUBLIC_URL} under Team Settings → API → Allowed redirect URIs in Plaid Dashboard if you connect OAuth banks (Chase, Bank of America, Capital One), then click Verify & Save again.`,
    });
  } catch (err) {
    const errData = err.response?.data || {};
    const errCode = errData.error_code || '';
    const envLabel = plaidEnv === 'production' ? 'Production' : 'Sandbox';
    console.warn('BYOK Plaid verification failed:', errCode || err.message);

    if (errCode === 'INVALID_API_KEYS' || errCode === 'UNAUTHORIZED') {
      return res.status(400).json({
        error: `Plaid rejected these ${envLabel} credentials (${errCode}). Double-check that your Client ID and ${envLabel} Secret match the selected environment.`,
      });
    }
    if (errCode === 'INVALID_PRODUCT') {
      return res.status(400).json({
        error: `Your Plaid account does not have Transactions enabled in ${envLabel} yet. Request Limited Production access in the Plaid Dashboard or test with Sandbox first.`,
      });
    }
    return res.status(400).json({
      error: errData.error_message
        ? `Plaid verification failed: ${errData.error_message}`
        : `Could not verify Plaid ${envLabel} credentials. Check your Client ID, Secret, and environment.`,
    });
  }
});

app.delete('/api/settings/plaid-config', requireAuth, requireOwner, async (req, res) => {
  try {
    await adminDb.collection('userPlaidConfigs').doc(req.workspaceOwnerId).delete();
    const [cfg, connSnap] = await Promise.all([
      getPlaidConfigForWorkspace(req.workspaceOwnerId),
      adminDb.collection('plaidConnections').where('ownerId', '==', req.workspaceOwnerId).get(),
    ]);
    res.json({
      ok: true,
      configured: cfg.configured,
      source: cfg.source,
      env: cfg.env,
      maskedClientId: cfg.maskedClientId,
      redirectUri: APP_PUBLIC_URL,
      redirectUriConfigured: cfg.redirectUriConfigured,
      verifiedAt: cfg.verifiedAt,
      updatedAt: cfg.updatedAt,
      connectedBanksCount: connSnap.size,
      hasServerFallback: req.isPlatformAdmin && isServerDefaultPlaidConfigured(),
    });
  } catch (err) {
    console.error('Failed to remove Plaid config:', err.message);
    res.status(500).json({ error: 'Failed to remove Plaid API keys.' });
  }
});

// Return non-sensitive Plaid configuration status & linked institution summaries
app.get('/api/plaid/status', requireAuth, async (req, res) => {
  try {
    const [cfg, snap] = await Promise.all([
      getPlaidConfigForWorkspace(req.workspaceOwnerId),
      adminDb.collection('plaidConnections').where('ownerId', '==', req.workspaceOwnerId).get(),
    ]);
    const connections = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        institutionName: data.institutionName,
        status: data.status,
        lastSyncedAt: data.lastSyncedAt,
        historyDaysRequested: Number(data.historyDaysRequested || 90),
      };
    });
    res.json({
      configured: cfg.configured,
      source: cfg.source,
      env: cfg.env,
      connections,
    });
  } catch (err) {
    console.error('Failed to read Plaid status:', err.message);
    res.status(500).json({ error: 'Failed to load bank connection status.' });
  }
});

// Create a Plaid Link token (Owner-only; supports banks/brokerages OR Update Mode via connectionId)
app.post('/api/plaid/link-token', requireAuth, requireOwner, async (req, res) => {
  try {
    const plaidCtx = await getPlaidClientForWorkspace(req.workspaceOwnerId);
    if (!plaidCtx) {
      return res.status(400).json({
        error: 'Set up your personal Plaid API keys under Settings → Plaid API Setup first.',
        setupRequired: true,
      });
    }
    const { plaid, config } = plaidCtx;
    const { connectionId, mode } = req.body || {};
    const redirectUri =
      config.source === 'byok'
        ? config.redirectUriConfigured
          ? APP_PUBLIC_URL
          : ''
        : PLAID_REDIRECT_URI;

    const requestPayload = {
      user: { client_user_id: req.workspaceOwnerId },
      client_name: 'Sampat Personal Finance',
      country_codes: [CountryCode.Us],
      language: 'en',
      ...(PLAID_WEBHOOK_URL ? { webhook: PLAID_WEBHOOK_URL } : {}),
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
    };

    if (connectionId) {
      const connDoc = await adminDb.collection('plaidConnections').doc(connectionId).get();
      if (!connDoc.exists || connDoc.data().ownerId !== req.workspaceOwnerId) {
        return res.status(404).json({ error: 'Connection not found.' });
      }
      requestPayload.access_token = decryptSecret(connDoc.data().encryptedAccessToken);
      requestPayload.additional_consented_products = [Products.Investments];
      requestPayload.update = { account_selection_enabled: true };
    } else if (mode === 'investments') {
      // Dedicated Brokerage / 401(k) / IRA mode (e.g., Vanguard, Schwab, Fidelity)
      requestPayload.products = [Products.Investments];
      requestPayload.optional_products = [Products.Transactions];
      requestPayload.transactions = { days_requested: 730 };
    } else {
      // Default Bank + Cards + Investments when supported (e.g., Chase, Robinhood)
      requestPayload.products = [Products.Transactions];
      requestPayload.optional_products = [Products.Investments];
      requestPayload.transactions = { days_requested: 730 };
    }

    let resp;
    try {
      resp = await plaid.linkTokenCreate(requestPayload);
    } catch (firstErr) {
      const errCode = firstErr.response?.data?.error_code;
      const errMsg = String(firstErr.response?.data?.error_message || '').toLowerCase();
      if (errCode === 'INVALID_FIELD' && errMsg.includes('redirect_uri') && requestPayload.redirect_uri) {
        delete requestPayload.redirect_uri;
        resp = await plaid.linkTokenCreate(requestPayload);
      } else if (
        errCode === 'INVALID_FIELD' &&
        (errMsg.includes('days_requested') || errMsg.includes('transactions')) &&
        requestPayload.transactions
      ) {
        delete requestPayload.transactions;
        resp = await plaid.linkTokenCreate(requestPayload);
      } else if (
        (errCode === 'INVALID_FIELD' || errCode === 'INVALID_PRODUCT') &&
        mode !== 'investments'
      ) {
        delete requestPayload.optional_products;
        delete requestPayload.additional_consented_products;
        resp = await plaid.linkTokenCreate(requestPayload);
      } else {
        throw firstErr;
      }
    }

    res.json({ link_token: resp.data.link_token, expiration: resp.data.expiration });
  } catch (err) {
    console.error('Plaid linkTokenCreate error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Failed to initialize Plaid Link token. Check your Plaid API keys in Settings.' });
  }
});

// Exchange Plaid public_token -> encrypted access_token + initial sync (Owner-only)
app.post('/api/plaid/exchange', requireAuth, requireOwner, async (req, res) => {
  const { public_token, institution_name, replace_connection_id } = req.body || {};
  if (!public_token) {
    return res.status(400).json({ error: 'public_token is required.' });
  }
  try {
    const plaidCtx = await getPlaidClientForWorkspace(req.workspaceOwnerId);
    if (!plaidCtx) {
      return res.status(400).json({ error: 'Plaid API keys are not configured for this workspace.' });
    }
    const { plaid } = plaidCtx;

    // Validate optional replace_connection_id ownership before exchanging
    let legacyConnDoc = null;
    if (replace_connection_id && typeof replace_connection_id === 'string') {
      const candidateDoc = await adminDb
        .collection('plaidConnections')
        .doc(replace_connection_id)
        .get();
      if (candidateDoc.exists && candidateDoc.data().ownerId === req.workspaceOwnerId) {
        legacyConnDoc = candidateDoc;
      }
    }

    const exchangeResp = await plaid.itemPublicTokenExchange({ public_token });
    const { access_token, item_id } = exchangeResp.data;
    const nowIso = new Date().toISOString();
    const dedupOverlapUntil = legacyConnDoc
      ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      : '';

    const connRef = adminDb.collection('plaidConnections').doc(`item_${item_id}`);
    await connRef.set({
      ownerId: req.workspaceOwnerId,
      itemId: item_id,
      institutionName: String(
        institution_name || legacyConnDoc?.data()?.institutionName || 'Connected Institution'
      ).slice(0, 120),
      encryptedAccessToken: encryptSecret(access_token),
      syncCursor: '',
      status: 'healthy',
      historyDaysRequested: 730,
      ...(dedupOverlapUntil ? { dedupOverlapUntil } : {}),
      lastSyncedAt: nowIso,
      createdAt: nowIso,
    });

    const freshDoc = await connRef.get();
    const summary = await syncPlaidConnection(req.workspaceOwnerId, freshDoc, {
      replaceConnectionId: legacyConnDoc ? legacyConnDoc.id : '',
    });

    // Retire old 90-day Plaid Item once its accounts migrated (or if no accounts remain on it)
    let replacedOldConnection = false;
    if (legacyConnDoc && legacyConnDoc.id !== connRef.id) {
      const remainingOnOldSnap = await adminDb
        .collection('accounts')
        .where('ownerId', '==', req.workspaceOwnerId)
        .where('connectionId', '==', legacyConnDoc.id)
        .limit(1)
        .get();
      if (summary.migratedAccountsCount > 0 || remainingOnOldSnap.empty) {
        try {
          await plaid.itemRemove({
            access_token: decryptSecret(legacyConnDoc.data().encryptedAccessToken),
          });
        } catch (remErr) {
          console.warn(
            'Legacy Plaid itemRemove warning:',
            remErr.response?.data?.error_code || remErr.message
          );
        }
        await legacyConnDoc.ref.delete();
        replacedOldConnection = true;
      }
    }

    res.json({ ok: true, connectionId: connRef.id, replacedOldConnection, ...summary });
  } catch (err) {
    console.error('Plaid exchange error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Failed to exchange Plaid token.' });
  }
});

// Trigger on-demand sync for all (or a single) Plaid connection (Owner or Editor)
app.post('/api/plaid/sync', requireAuth, requireEditor, async (req, res) => {
  try {
    const plaidCfg = await getPlaidConfigForWorkspace(req.workspaceOwnerId);
    if (!plaidCfg.configured) {
      // Still update today's net worth snapshot for manual/CSV users!
      const snap = await recordDailySnapshot(req.workspaceOwnerId);
      return res.json({ ok: true, plaidConfigured: false, snapshot: snap });
    }

    const targetConnId = req.body?.connectionId;
    const forceRefresh = Boolean(req.body?.forceRefresh);
    let docsToSync = [];
    if (targetConnId) {
      const singleDoc = await adminDb.collection('plaidConnections').doc(targetConnId).get();
      if (singleDoc.exists && singleDoc.data().ownerId === req.workspaceOwnerId) {
        docsToSync = [singleDoc];
      }
    } else {
      const snap = await adminDb
        .collection('plaidConnections')
        .where('ownerId', '==', req.workspaceOwnerId)
        .get();
      docsToSync = snap.docs;
    }

    if (docsToSync.length === 0) {
      const snap = await recordDailySnapshot(req.workspaceOwnerId);
      return res.json({ ok: true, plaidConfigured: true, results: [], snapshot: snap });
    }

    const results = [];
    for (const doc of docsToSync) {
      const instName = doc.data()?.institutionName || 'Institution';
      try {
        const resItem = await syncPlaidConnection(req.workspaceOwnerId, doc, { forceRefresh });
        results.push({ connectionId: doc.id, institutionName: instName, status: 'ok', ...resItem });
      } catch (err) {
        const code = err.response?.data?.error_code;
        if (code === 'ITEM_LOGIN_REQUIRED') {
          await doc.ref.set({ status: 'needs_reauth' }, { merge: true });
          const accSnap = await adminDb
            .collection('accounts')
            .where('ownerId', '==', req.workspaceOwnerId)
            .where('connectionId', '==', doc.id)
            .get();
          const b = adminDb.batch();
          accSnap.docs.forEach((a) => b.update(a.ref, { status: 'needs_reauth' }));
          await b.commit();
        }
        results.push({
          connectionId: doc.id,
          institutionName: instName,
          status: 'error',
          code: code || 'SYNC_FAILED',
        });
      }
    }
    // Evaluate alerts on freshly synced accounts & transactions (non-fatal)
    await evaluateWorkspaceAlerts(adminDb, req.workspaceOwnerId, {
      fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
    }).catch((err) => console.warn('Post-sync alert check warning:', err.message));

    res.json({ ok: true, plaidConfigured: true, results });
  } catch (err) {
    console.error('Sync error:', err.message);
    res.status(500).json({ error: 'Failed to sync accounts.' });
  }
});

const plaidWebhookJwkCache = new Map();

async function verifyPlaidWebhookJwt(plaid, ownerId, jwtToken, rawBody) {
  if (!jwtToken || typeof jwtToken !== 'string' || typeof rawBody !== 'string') {
    return false;
  }
  const parts = jwtToken.split('.');
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = parts;

  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return false;
  }

  if (header?.alg !== 'ES256' || !header?.kid) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload?.iat !== 'number' || Math.abs(nowSec - payload.iat) > 300) {
    return false;
  }

  const expectedHash = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
  if (!timingSafeSecretMatch(expectedHash, payload?.request_body_sha256)) {
    return false;
  }

  const cacheKey = `${ownerId}:${header.kid}`;
  let jwk = plaidWebhookJwkCache.get(cacheKey);
  if (!jwk) {
    const keyResp = await plaid.webhookVerificationKeyGet({ key_id: header.kid });
    jwk = keyResp.data?.key;
    if (!jwk || jwk.expired_at) return false;
    plaidWebhookJwkCache.set(cacheKey, jwk);
  }

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  return crypto.verify(
    'sha256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(sigB64, 'base64url')
  );
}

const lastWebhookSyncAt = new Map();
const lastWebhookAlertCheckAt = new Map();

// Plaid Webhook receiver (SYNC_UPDATES_AVAILABLE, HOLDINGS, NEW_ACCOUNTS_AVAILABLE, ITEM_LOGIN_REQUIRED)
app.post('/api/plaid/webhook', async (req, res) => {
  try {
    const { webhook_type, webhook_code, item_id } = req.body || {};
    const verificationJwt = req.headers['plaid-verification'];
    if (!item_id || !verificationJwt) {
      return res.status(401).json({ error: 'Missing Plaid webhook verification header.' });
    }
    const connSnap = await adminDb
      .collection('plaidConnections')
      .where('itemId', '==', item_id)
      .limit(1)
      .get();
    if (connSnap.empty) {
      return res.status(200).json({ received: true });
    }
    const connDoc = connSnap.docs[0];
    const ownerId = connDoc.data().ownerId;

    // Skip revoked / inactive workspaces
    const wsDoc = await adminDb.collection('workspaces').doc(ownerId).get();
    if (wsDoc.exists && wsDoc.data()?.active === false) {
      return res.status(200).json({ received: true });
    }

    const plaidCtx = await getPlaidClientForWorkspace(ownerId);
    if (!plaidCtx) {
      return res.status(200).json({ received: true });
    }
    const isValidSig = await verifyPlaidWebhookJwt(
      plaidCtx.plaid,
      ownerId,
      String(verificationJwt),
      req.rawBody || ''
    );
    if (!isValidSig) {
      console.warn('Rejected Plaid webhook with invalid signature for item:', item_id);
      return res.status(401).json({ error: 'Invalid Plaid webhook signature.' });
    }

    if (
      (webhook_type === 'TRANSACTIONS' && webhook_code === 'SYNC_UPDATES_AVAILABLE') ||
      (webhook_type === 'HOLDINGS' && webhook_code === 'DEFAULT_UPDATE') ||
      (webhook_type === 'ITEM' && webhook_code === 'NEW_ACCOUNTS_AVAILABLE')
    ) {
      const nowMs = Date.now();
      const prevSyncMs = lastWebhookSyncAt.get(connDoc.id) || 0;
      if (nowMs - prevSyncMs >= 20_000) {
        lastWebhookSyncAt.set(connDoc.id, nowMs);
        await syncPlaidConnection(ownerId, connDoc);
        const prevAlertMs = lastWebhookAlertCheckAt.get(ownerId) || 0;
        if (nowMs - prevAlertMs >= 5 * 60_000) {
          lastWebhookAlertCheckAt.set(ownerId, nowMs);
          await evaluateWorkspaceAlerts(adminDb, ownerId, {
            fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
          }).catch((err) => console.warn('Post-webhook alert check warning:', err.message));
        }
      }
    } else if (webhook_type === 'ITEM' && webhook_code === 'ERROR') {
      await connDoc.ref.set({ status: 'needs_reauth' }, { merge: true });
      const accSnap = await adminDb
        .collection('accounts')
        .where('ownerId', '==', ownerId)
        .where('connectionId', '==', connDoc.id)
        .get();
      const b = adminDb.batch();
      accSnap.docs.forEach((a) => b.update(a.ref, { status: 'needs_reauth' }));
      await b.commit();
      await evaluateWorkspaceAlerts(adminDb, ownerId, {
        fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
      }).catch((err) => console.warn('Post-webhook reauth alert warning:', err.message));
    }
    res.status(200).json({ received: true });
  } catch (err) {
    console.error('Plaid webhook processing error:', err.message);
    res.status(200).json({ received: true });
  }
});

// Delete an account AND cascade-delete its transactions (+ unlink Plaid Item if no accounts remain) (Owner-only)
app.delete('/api/accounts/:accountId', requireAuth, requireOwner, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const accountId = req.params.accountId;
    const accRef = adminDb.collection('accounts').doc(accountId);
    const accDoc = await accRef.get();
    if (!accDoc.exists || accDoc.data().ownerId !== uid) {
      return res.status(404).json({ error: 'Account not found.' });
    }
    const connectionId = accDoc.data().connectionId;

    // Delete account doc
    await accRef.delete();

    // Cascade-delete all transactions & holdings tied to this account
    const [txSnap, holdSnap] = await Promise.all([
      adminDb
        .collection('transactions')
        .where('ownerId', '==', uid)
        .where('accountId', '==', accountId)
        .get(),
      adminDb
        .collection('holdings')
        .where('ownerId', '==', uid)
        .where('accountId', '==', accountId)
        .get(),
    ]);
    await deleteDocRefsInBatches([...txSnap.docs.map((d) => d.ref), ...holdSnap.docs.map((d) => d.ref)]);

    // If this was the last account under a Plaid connection, remove the Plaid Item & connection doc
    let removedConnection = false;
    if (connectionId) {
      const siblingSnap = await adminDb
        .collection('accounts')
        .where('ownerId', '==', uid)
        .where('connectionId', '==', connectionId)
        .limit(1)
        .get();
      if (siblingSnap.empty) {
        const connRef = adminDb.collection('plaidConnections').doc(connectionId);
        const connDoc = await connRef.get();
        if (connDoc.exists && connDoc.data().ownerId === uid) {
          const plaidCtx = await getPlaidClientForWorkspace(uid);
          if (plaidCtx) {
            try {
              await plaidCtx.plaid.itemRemove({
                access_token: decryptSecret(connDoc.data().encryptedAccessToken),
              });
            } catch (err) {
              console.warn('Plaid itemRemove warning:', err.response?.data?.error_code || err.message);
            }
          }
          await connRef.delete();
          removedConnection = true;
        }
      }
    }

    await recordDailySnapshot(uid);
    res.json({ ok: true, deletedTransactions: txSnap.size, removedConnection });
  } catch (err) {
    console.error('Delete account error:', err.message);
    res.status(500).json({ error: 'Failed to delete account.' });
  }
});

// Remove orphaned transactions/holdings (no matching account) and disconnected zombie Plaid Items (Owner-only)
app.post('/api/data/cleanup-orphans', requireAuth, requireOwner, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const [accSnap, txSnap, holdSnap, connSnap, plaidCtx] = await Promise.all([
      adminDb.collection('accounts').where('ownerId', '==', uid).get(),
      adminDb.collection('transactions').where('ownerId', '==', uid).get(),
      adminDb.collection('holdings').where('ownerId', '==', uid).get(),
      adminDb.collection('plaidConnections').where('ownerId', '==', uid).get(),
      getPlaidClientForWorkspace(uid),
    ]);

    const activeAccountIds = new Set(accSnap.docs.map((d) => d.id));
    const activeConnectionIds = new Set(
      accSnap.docs.map((d) => d.data().connectionId).filter(Boolean)
    );

    // 1. Collect orphaned transactions (missing account) + superseded pending duplicates + orphaned holdings
    const settledPendingIds = new Set(
      txSnap.docs
        .map((d) => d.data().pendingTransactionId)
        .filter((pid) => typeof pid === 'string' && pid.length > 0)
    );

    const txRefsToDelete = [];
    for (const d of txSnap.docs) {
      const data = d.data();
      const isOrphan = !activeAccountIds.has(data.accountId);
      const isStalePending = Boolean(data.pending && data.externalId && settledPendingIds.has(data.externalId));
      if (isOrphan || isStalePending) {
        txRefsToDelete.push(d.ref);
      }
    }
    const orphanHoldingRefs = holdSnap.docs
      .filter((d) => !activeAccountIds.has(d.data().accountId))
      .map((d) => d.ref);
    await deleteDocRefsInBatches([...txRefsToDelete, ...orphanHoldingRefs]);

    // 2. Remove zombie plaidConnections with 0 remaining accounts
    let deletedConnections = 0;
    for (const cDoc of connSnap.docs) {
      if (!activeConnectionIds.has(cDoc.id)) {
        if (plaidCtx) {
          try {
            await plaidCtx.plaid.itemRemove({
              access_token: decryptSecret(cDoc.data().encryptedAccessToken),
            });
          } catch (err) {
            console.warn('Plaid zombie itemRemove warning:', err.response?.data?.error_code || err.message);
          }
        }
        await cDoc.ref.delete();
        deletedConnections++;
      }
    }

    res.json({
      ok: true,
      deletedTransactions: txRefsToDelete.length,
      deletedConnections,
    });
  } catch (err) {
    console.error('Cleanup orphans error:', err.message);
    res.status(500).json({ error: 'Failed to clean up orphaned data.' });
  }
});

// Clear all user data INCLUDING server-only plaidConnections (Owner-only)
app.post('/api/data/clear', requireAuth, requireOwner, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const [connSnap, plaidCtx] = await Promise.all([
      adminDb.collection('plaidConnections').where('ownerId', '==', uid).get(),
      getPlaidClientForWorkspace(uid),
    ]);

    for (const cDoc of connSnap.docs) {
      if (plaidCtx) {
        try {
          await plaidCtx.plaid.itemRemove({
            access_token: decryptSecret(cDoc.data().encryptedAccessToken),
          });
        } catch (err) {
          console.warn('Plaid itemRemove on clear warning:', err.response?.data?.error_code || err.message);
        }
      }
      await cDoc.ref.delete();
    }

    const collections = ['accounts', 'holdings', 'transactions', 'budgets', 'rules', 'snapshots'];
    for (const col of collections) {
      const snap = await adminDb.collection(col).where('ownerId', '==', uid).get();
      await deleteDocRefsInBatches(snap.docs.map((d) => d.ref));
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Clear data error:', err.message);
    res.status(500).json({ error: 'Failed to clear user data.' });
  }
});

// Nightly Net Worth Snapshot & Fallback Sync (callable by Cloud Scheduler or authenticated editor/owner)
app.post('/api/cron/daily-snapshot', async (req, res) => {
  const cronSecret = process.env.CRON_SECRET || '';
  const provided = req.headers['x-cron-secret'];
  if (timingSafeSecretMatch(cronSecret, provided)) {
    const wsSnap = await adminDb.collection('workspaces').get();
    const snapshots = [];
    for (const wsDoc of wsSnap.docs) {
      if (wsDoc.data()?.active === false) continue;
      snapshots.push(await recordDailySnapshot(wsDoc.id));
    }
    return res.json({ ok: true, count: snapshots.length });
  }
  return requireAuth(req, res, () =>
    requireEditor(req, res, async () => {
      const snap = await recordDailySnapshot(req.workspaceOwnerId);
      return res.json({ ok: true, snapshot: snap });
    })
  );
});

// ============================================================================
// Monthly Wealth Summary & Per-Member Opt-In Email Settings (Default: OFF)
// ============================================================================
app.get('/api/summaries/monthly', requireAuth, async (req, res) => {
  try {
    const requestedMonth = typeof req.query?.month === 'string' ? req.query.month : undefined;
    const summary = await buildMonthlySummaryData(adminDb, req.workspaceOwnerId, requestedMonth);
    res.json(summary);
  } catch (err) {
    console.error('Failed to build monthly summary:', err.message);
    res.status(500).json({ error: 'Failed to load monthly summary.' });
  }
});

app.get('/api/settings/monthly-summary', requireAuth, async (req, res) => {
  try {
    const wsDoc = await adminDb.collection('workspaces').doc(req.workspaceOwnerId).get();
    const wsData = wsDoc.exists ? wsDoc.data() : {};
    const cfg = normalizeSummaryConfig(wsData.monthlySummary);
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const myPref = cfg.memberPrefs.find((p) => p.email === myEmail);
    const smtp = getSmtpConfig(PRIMARY_OWNER_EMAIL);

    const payload = {
      myEmail,
      myEnabled: Boolean(myPref?.enabled),
      myLastSentMonthKey: myPref?.lastSentMonthKey || null,
      mySections: normalizeMemberSections(myPref?.sections),
      sendDayOfMonth: cfg.sendDayOfMonth,
      emailConfigured: smtp.configured,
      senderEmail: smtp.user || PRIMARY_OWNER_EMAIL,
      isOwner: req.role === 'owner',
    };

    if (req.role === 'owner') {
      const ownerEmail = (wsData.ownerEmail || PRIMARY_OWNER_EMAIL).trim().toLowerCase();
      const shared = Array.isArray(wsData.sharedWithEmails) ? wsData.sharedWithEmails : [];
      const allMembers = Array.from(new Set([ownerEmail, ...shared.map((e) => String(e).toLowerCase())]));
      const prefMap = new Map(cfg.memberPrefs.map((p) => [p.email, p]));
      payload.memberStatuses = allMembers.map((email) => ({
        email,
        isOwner: email === ownerEmail,
        enabled: Boolean(prefMap.get(email)?.enabled),
        lastSentMonthKey: prefMap.get(email)?.lastSentMonthKey || null,
      }));
    }

    res.json(payload);
  } catch (err) {
    console.error('Failed to load monthly summary settings:', err.message);
    res.status(500).json({ error: 'Failed to load email summary settings.' });
  }
});

app.put('/api/settings/monthly-summary', requireAuth, async (req, res) => {
  try {
    const wsRef = adminDb.collection('workspaces').doc(req.workspaceOwnerId);
    const wsDoc = await wsRef.get();
    const wsData = wsDoc.exists ? wsDoc.data() : {};
    const cfg = normalizeSummaryConfig(wsData.monthlySummary);
    const myEmail = (req.user.email || '').trim().toLowerCase();

    const ensureMyPref = () => {
      let idx = cfg.memberPrefs.findIndex((p) => p.email === myEmail);
      if (idx < 0) {
        cfg.memberPrefs.push({
          email: myEmail,
          enabled: false,
          lastSentMonthKey: null,
          sections: normalizeMemberSections(),
        });
        idx = cfg.memberPrefs.length - 1;
      }
      return idx;
    };

    // Every authorized member (owner, editor, or viewer) manages their own opt-in toggle independently
    if (typeof req.body?.myEnabled === 'boolean') {
      const idx = ensureMyPref();
      cfg.memberPrefs[idx] = { ...cfg.memberPrefs[idx], enabled: req.body.myEnabled };
    }

    // Every authorized member can customize which sections appear in their own summary email
    if (req.body?.mySections && typeof req.body.mySections === 'object') {
      const idx = ensureMyPref();
      const nextSections = normalizeMemberSections({
        ...cfg.memberPrefs[idx].sections,
        ...req.body.mySections,
      });
      if (
        !nextSections.wealthGrowth &&
        !nextSections.cashFlowGap &&
        !nextSections.topCategories &&
        !nextSections.needsReview
      ) {
        return res.status(400).json({ error: 'Keep at least one summary section enabled.' });
      }
      cfg.memberPrefs[idx] = { ...cfg.memberPrefs[idx], sections: nextSections };
    }

    // Only workspace owner can update the shared send day of month (1..5)
    if (req.body?.sendDayOfMonth !== undefined) {
      if (req.role !== 'owner') {
        return res.status(403).json({ error: 'Only the workspace owner can change the monthly send day.' });
      }
      const parsedDay = Number(req.body.sendDayOfMonth);
      if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 5) {
        return res.status(400).json({ error: 'Send day must be between 1 and 5.' });
      }
      cfg.sendDayOfMonth = parsedDay;
    }

    const nowIso = new Date().toISOString();
    await wsRef.set(
      {
        monthlySummary: cfg,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    const myPref = cfg.memberPrefs.find((p) => p.email === myEmail);
    res.json({
      ok: true,
      myEmail,
      myEnabled: Boolean(myPref?.enabled),
      myLastSentMonthKey: myPref?.lastSentMonthKey || null,
      mySections: normalizeMemberSections(myPref?.sections),
      sendDayOfMonth: cfg.sendDayOfMonth,
    });
  } catch (err) {
    console.error('Failed to save monthly summary settings:', err.message);
    res.status(500).json({ error: 'Failed to save email summary settings.' });
  }
});

app.post('/api/summaries/monthly/send-test', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    if (!myEmail) {
      return res.status(400).json({ error: 'No verified email address found on your account.' });
    }
    const wsDoc = await adminDb.collection('workspaces').doc(req.workspaceOwnerId).get();
    const cfg = normalizeSummaryConfig(wsDoc.exists ? wsDoc.data()?.monthlySummary : undefined);
    const myPref = cfg.memberPrefs.find((p) => p.email === myEmail);
    const sections = normalizeMemberSections(req.body?.sections || myPref?.sections);

    const requestedMonth = typeof req.body?.monthKey === 'string' ? req.body.monthKey : undefined;
    const summary = await buildMonthlySummaryData(adminDb, req.workspaceOwnerId, requestedMonth);
    await sendMonthlySummaryEmail({
      to: myEmail,
      summary,
      sections,
      fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
    });
    res.json({ ok: true, sentTo: myEmail, monthKey: summary.monthKey });
  } catch (err) {
    if (err.code === 'EMAIL_NOT_CONFIGURED') {
      return res.status(503).json({
        error: 'Email delivery is not configured on the server yet. Add your Gmail App Password to activate sending.',
        setupRequired: true,
      });
    }
    console.error('Failed to send test monthly summary email:', err.message);
    res.status(500).json({ error: 'Failed to send test email. Check Gmail SMTP credentials and try again.' });
  }
});

// Scheduled Monthly Summary Sender (invoked by Cloud Scheduler on days 1-5 at 8:00 AM PT)
app.post('/api/cron/monthly-summary', async (req, res) => {
  const cronSecret = process.env.CRON_SECRET || '';
  const provided = req.headers['x-cron-secret'];
  if (!timingSafeSecretMatch(cronSecret, provided)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const smtp = getSmtpConfig(PRIMARY_OWNER_EMAIL);
  if (!smtp.configured) {
    return res.json({ ok: true, skipped: true, reason: 'EMAIL_NOT_CONFIGURED' });
  }

  try {
    const pt = getPacificDateParts();
    const targetMonthKey = pt.prevMonthKey;
    const wsSnap = await adminDb.collection('workspaces').get();
    let sentCount = 0;
    const details = [];

    for (const wsDoc of wsSnap.docs) {
      const wsData = wsDoc.data();
      if (wsData.active === false) continue;
      const cfg = normalizeSummaryConfig(wsData.monthlySummary);
      if (pt.day < cfg.sendDayOfMonth) continue;

      const ownerEmail = (wsData.ownerEmail || PRIMARY_OWNER_EMAIL).trim().toLowerCase();
      const allowedSet = new Set([
        ownerEmail,
        ...(Array.isArray(wsData.sharedWithEmails)
          ? wsData.sharedWithEmails.map((e) => String(e).trim().toLowerCase())
          : []),
      ]);

      const dueRecipients = cfg.memberPrefs.filter(
        (p) => p.enabled && allowedSet.has(p.email) && p.lastSentMonthKey !== targetMonthKey
      );
      if (dueRecipients.length === 0) continue;

      const summary = await buildMonthlySummaryData(adminDb, wsDoc.id, targetMonthKey);
      let updatedAny = false;

      for (const pref of dueRecipients) {
        try {
          await sendMonthlySummaryEmail({
            to: pref.email,
            summary,
            sections: pref.sections,
            fallbackOwnerEmail: ownerEmail,
          });
          pref.lastSentMonthKey = targetMonthKey;
          updatedAny = true;
          sentCount++;
          details.push({ workspaceId: wsDoc.id, email: pref.email, status: 'sent', monthKey: targetMonthKey });
        } catch (sendErr) {
          console.error(`Failed monthly summary send to ${pref.email}:`, sendErr.message);
          details.push({ workspaceId: wsDoc.id, email: pref.email, status: 'error' });
        }
      }

      if (updatedAny) {
        await wsDoc.ref.set(
          {
            monthlySummary: cfg,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      }
    }

    res.json({ ok: true, targetMonthKey, sentCount, details });
  } catch (err) {
    console.error('Cron monthly-summary failed:', err.message);
    res.status(500).json({ error: 'Monthly summary cron failed.' });
  }
});

// ============================================================================
// Smart Alerts & Per-Member Alert Settings (Emails Default: OFF)
// ============================================================================
app.get('/api/settings/alerts', requireAuth, async (req, res) => {
  try {
    const wsDoc = await adminDb.collection('workspaces').doc(req.workspaceOwnerId).get();
    const wsData = wsDoc.exists ? wsDoc.data() : {};
    const cfg = normalizeAlertsConfig(wsData.alertSettings);
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const pref = cfg.memberPrefs.find((p) => p.email === myEmail) || createDefaultMemberAlertPref(myEmail);
    const smtp = getSmtpConfig(PRIMARY_OWNER_EMAIL);

    res.json({
      myEmail,
      inAppEnabled: pref.inAppEnabled,
      emailEnabled: pref.emailEnabled,
      rules: pref.rules,
      emailConfigured: smtp.configured,
      senderEmail: smtp.user || PRIMARY_OWNER_EMAIL,
    });
  } catch (err) {
    console.error('Failed to load alert settings:', err.message);
    res.status(500).json({ error: 'Failed to load alert settings.' });
  }
});

app.put('/api/settings/alerts', requireAuth, async (req, res) => {
  try {
    const wsRef = adminDb.collection('workspaces').doc(req.workspaceOwnerId);
    const wsDoc = await wsRef.get();
    const wsData = wsDoc.exists ? wsDoc.data() : {};
    const cfg = normalizeAlertsConfig(wsData.alertSettings);
    const myEmail = (req.user.email || '').trim().toLowerCase();

    let idx = cfg.memberPrefs.findIndex((p) => p.email === myEmail);
    if (idx < 0) {
      cfg.memberPrefs.push(createDefaultMemberAlertPref(myEmail));
      idx = cfg.memberPrefs.length - 1;
    }

    const current = cfg.memberPrefs[idx];
    const nextPref = {
      email: myEmail,
      inAppEnabled:
        typeof req.body?.inAppEnabled === 'boolean' ? req.body.inAppEnabled : current.inAppEnabled,
      emailEnabled:
        typeof req.body?.emailEnabled === 'boolean' ? req.body.emailEnabled : current.emailEnabled,
      rules:
        req.body?.rules && typeof req.body.rules === 'object'
          ? normalizeAlertRules({
              largeTransaction: { ...current.rules.largeTransaction, ...(req.body.rules.largeTransaction || {}) },
              bankReauth: { ...current.rules.bankReauth, ...(req.body.rules.bankReauth || {}) },
              lowCash: { ...current.rules.lowCash, ...(req.body.rules.lowCash || {}) },
              duplicateCharge: { ...current.rules.duplicateCharge, ...(req.body.rules.duplicateCharge || {}) },
              netWorthSwing: { ...current.rules.netWorthSwing, ...(req.body.rules.netWorthSwing || {}) },
              highCreditCard: { ...current.rules.highCreditCard, ...(req.body.rules.highCreditCard || {}) },
              needsReviewWeekly: { ...current.rules.needsReviewWeekly, ...(req.body.rules.needsReviewWeekly || {}) },
              recurringHike: { ...current.rules.recurringHike, ...(req.body.rules.recurringHike || {}) },
            })
          : current.rules,
    };

    cfg.memberPrefs[idx] = nextPref;
    await wsRef.set(
      {
        alertSettings: cfg,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    const smtp = getSmtpConfig(PRIMARY_OWNER_EMAIL);
    res.json({
      ok: true,
      myEmail,
      inAppEnabled: nextPref.inAppEnabled,
      emailEnabled: nextPref.emailEnabled,
      rules: nextPref.rules,
      emailConfigured: smtp.configured,
      senderEmail: smtp.user || PRIMARY_OWNER_EMAIL,
    });
  } catch (err) {
    console.error('Failed to save alert settings:', err.message);
    res.status(500).json({ error: 'Failed to save alert settings.' });
  }
});

async function loadMemberAlerts(ownerId, recipientEmail) {
  const snap = await adminDb
    .collection('alerts')
    .where('ownerId', '==', ownerId)
    .get();
  const items = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => a.recipientEmail === recipientEmail && !a.dismissed)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 50);
  const unreadCount = items.filter((a) => !a.read).length;
  return { alerts: items, unreadCount };
}

app.get('/api/alerts', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const data = await loadMemberAlerts(req.workspaceOwnerId, myEmail);
    res.json(data);
  } catch (err) {
    console.error('Failed to load alerts:', err.message);
    res.status(500).json({ error: 'Failed to load alerts.' });
  }
});

app.post('/api/alerts/check', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const evalResult = await evaluateWorkspaceAlerts(adminDb, req.workspaceOwnerId, {
      targetEmail: myEmail,
      fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
      forceWeekly: true,
      sendEmails: true,
    });
    const data = await loadMemberAlerts(req.workspaceOwnerId, myEmail);
    res.json({ ok: true, ...evalResult, ...data });
  } catch (err) {
    console.error('Alert check failed:', err.message);
    res.status(500).json({ error: 'Failed to evaluate alerts.' });
  }
});

app.post('/api/alerts/test-email', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    if (!myEmail) {
      return res.status(400).json({ error: 'No verified email address found on your account.' });
    }
    const sampleAlerts = [
      {
        severity: 'warning',
        title: 'Large charge: $642.50 at Sample Merchant',
        message: 'Sample alert preview — you will receive emails like this only for alert types you opt into under Settings → Alerts.',
      },
      {
        severity: 'info',
        title: 'Net worth up +3.4% (+$14,200)',
        message: 'Multiple alerts triggered during the same check are bundled cleanly into a single digest email.',
      },
    ];
    await sendAlertDigestEmail({
      to: myEmail,
      alerts: sampleAlerts,
      isTest: true,
      fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
    });
    res.json({ ok: true, sentTo: myEmail });
  } catch (err) {
    if (err.code === 'EMAIL_NOT_CONFIGURED') {
      return res.status(503).json({
        error: 'Email delivery is not configured on the server yet.',
        setupRequired: true,
      });
    }
    console.error('Test alert email failed:', err.message);
    res.status(500).json({ error: 'Failed to send test alert email.' });
  }
});

app.post('/api/alerts/mark-all-read', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const snap = await adminDb
      .collection('alerts')
      .where('ownerId', '==', req.workspaceOwnerId)
      .get();
    const unreadDocs = snap.docs.filter((d) => {
      const data = d.data();
      return data.recipientEmail === myEmail && !data.read && !data.dismissed;
    });
    for (let i = 0; i < unreadDocs.length; i += 400) {
      const b = adminDb.batch();
      unreadDocs.slice(i, i + 400).forEach((d) => b.update(d.ref, { read: true }));
      await b.commit();
    }
    res.json({ ok: true, updated: unreadDocs.length });
  } catch (err) {
    console.error('Mark all alerts read failed:', err.message);
    res.status(500).json({ error: 'Failed to mark alerts as read.' });
  }
});

app.post('/api/alerts/:alertId/read', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const ref = adminDb.collection('alerts').doc(req.params.alertId);
    const doc = await ref.get();
    if (!doc.exists || doc.data().ownerId !== req.workspaceOwnerId || doc.data().recipientEmail !== myEmail) {
      return res.status(404).json({ error: 'Alert not found.' });
    }
    await ref.update({ read: true });
    res.json({ ok: true });
  } catch (err) {
    console.error('Mark alert read failed:', err.message);
    res.status(500).json({ error: 'Failed to mark alert as read.' });
  }
});

app.post('/api/alerts/:alertId/dismiss', requireAuth, async (req, res) => {
  try {
    const myEmail = (req.user.email || '').trim().toLowerCase();
    const ref = adminDb.collection('alerts').doc(req.params.alertId);
    const doc = await ref.get();
    if (!doc.exists || doc.data().ownerId !== req.workspaceOwnerId || doc.data().recipientEmail !== myEmail) {
      return res.status(404).json({ error: 'Alert not found.' });
    }
    await ref.update({ dismissed: true, read: true });
    res.json({ ok: true });
  } catch (err) {
    console.error('Dismiss alert failed:', err.message);
    res.status(500).json({ error: 'Failed to dismiss alert.' });
  }
});

// Scheduled Daily Alerts Sweep (invoked by Cloud Scheduler daily at 9:00 AM PT)
app.post('/api/cron/alerts', async (req, res) => {
  const cronSecret = process.env.CRON_SECRET || '';
  const provided = req.headers['x-cron-secret'];
  if (!timingSafeSecretMatch(cronSecret, provided)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const wsSnap = await adminDb.collection('workspaces').get();
    let totalCreated = 0;
    let totalEmailed = 0;
    for (const wsDoc of wsSnap.docs) {
      if (wsDoc.data()?.active === false) continue;
      const resItem = await evaluateWorkspaceAlerts(adminDb, wsDoc.id, {
        fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
      });
      totalCreated += resItem.createdCount;
      totalEmailed += resItem.emailedCount;
    }
    res.json({ ok: true, workspacesChecked: wsSnap.docs.length, totalCreated, totalEmailed });
  } catch (err) {
    console.error('Cron alerts failed:', err.message);
    res.status(500).json({ error: 'Daily alerts cron failed.' });
  }
});

// Ask Sampat AI financial assistant (read-only; available to owner and shared household members)
const assistantRateLimit = new Map(); // ownerId -> timestamps[]
app.post('/api/assistant/chat', requireAuth, async (req, res) => {
  try {
    const ownerId = req.workspaceOwnerId;
    const now = Date.now();
    const recent = (assistantRateLimit.get(ownerId) || []).filter((ts) => now - ts < 3600_000);
    if (recent.length >= 40) {
      return res.status(429).json({
        error: 'Hourly AI assistant limit reached (40 questions/hour). Please try again shortly.',
      });
    }
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages array is required.' });
    }
    recent.push(now);
    assistantRateLimit.set(ownerId, recent);

    const result = await runSampatAssistant({
      adminDb,
      projectId: firebaseConfig.projectId,
      ownerId,
      workspaceName: req.workspace?.workspaceName || 'Personal Wealth',
      messages,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('Assistant chat error:', err.message);
    res.status(500).json({
      error: 'Ask Sampat ran into a temporary error. Please try again in a moment.',
    });
  }
});

// Full JSON backup export for any authorized member of the workspace
app.get('/api/export', requireAuth, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const collections = ['accounts', 'holdings', 'transactions', 'categories', 'budgets', 'rules', 'snapshots'];
    const payload = { exportedAt: new Date().toISOString() };
    for (const col of collections) {
      const snap = await adminDb.collection(col).where('ownerId', '==', uid).get();
      payload[col] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }
    res.setHeader('Content-Disposition', `attachment; filename="sampat-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(payload);
  } catch (err) {
    console.error('Export failed:', err.message);
    res.status(500).json({ error: 'Failed to export financial data.' });
  }
});

// Serve Vite production build
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`Sampat server running at http://localhost:${PORT}`);
});
