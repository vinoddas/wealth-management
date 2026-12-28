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
// Plaid Client Factory (BankSyncProvider Adapter)
// ============================================================================
const PLAID_ENV = (process.env.PLAID_ENV || 'sandbox').toLowerCase();
const PLAID_CLIENT_ID = process.env.PLAID_CLIENT_ID || '';
const PLAID_SECRET = process.env.PLAID_SECRET || '';
const PLAID_WEBHOOK_URL = process.env.PLAID_WEBHOOK_URL || '';
const PLAID_REDIRECT_URI = process.env.PLAID_REDIRECT_URI || '';

function isPlaidConfigured() {
  return Boolean(PLAID_CLIENT_ID && PLAID_SECRET && process.env.TOKEN_ENCRYPTION_KEY);
}

function getPlaidClient() {
  const basePath =
    PLAID_ENV === 'production'
      ? PlaidEnvironments.production
      : PLAID_ENV === 'development'
        ? PlaidEnvironments.development
        : PlaidEnvironments.sandbox;

  const configuration = new Configuration({
    basePath,
    baseOptions: {
      headers: {
        'PLAID-CLIENT-ID': PLAID_CLIENT_ID,
        'PLAID-SECRET': PLAID_SECRET,
      },
    },
  });
  return new PlaidApi(configuration);
}

// Map Plaid account types into Meridian's Stage 1 account groups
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

// Map Plaid personal_finance_category into Meridian category slugs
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

async function runPlaidConnectionSync(ownerId, connectionDoc, { forceRefresh = false } = {}) {
  // Re-read connection doc inside lock so we always use the latest syncCursor
  const freshConnDoc = await connectionDoc.ref.get();
  if (!freshConnDoc.exists) {
    return { addedCount: 0, modifiedCount: 0, removedCount: 0, accountsSynced: 0 };
  }
  const plaid = getPlaidClient();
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
  let cursor = conn.syncCursor || '';
  let hasMore = true;
  const added = [];
  const modified = [];
  const removed = [];
  const accountsByExternalId = new Map();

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
  } catch (err) {
    const code = err.response?.data?.error_code;
    if (code === 'ITEM_LOGIN_REQUIRED') throw err;
    console.warn('Plaid transactionsSync skipped/warning:', code || err.message);
  }

  // 2b. Pull investment account balances via /investments/holdings/get (also activates consented Investments on Update Mode Items like Robinhood)
  try {
    const holdResp = await plaid.investmentsHoldingsGet({ access_token: accessToken });
    for (const acc of holdResp.data.accounts || []) {
      accountsByExternalId.set(acc.account_id, acc);
    }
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

  // 3. Upsert Accounts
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

  const accBatch = adminDb.batch();
  for (const acc of latestAccounts) {
    const mapped = mapPlaidAccountGroup(acc.type, acc.subtype);
    const balDollars = Number(acc.balances?.current ?? acc.balances?.available ?? 0);
    const balanceCents = Math.round(Math.abs(balDollars) * 100);
    const existingDoc = existingByExternal.get(acc.account_id);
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

  // 4. Upsert Transactions (preserving userModified edits & migrating pending -> posted)
  const existingTxSnap = await adminDb
    .collection('transactions')
    .where('ownerId', '==', ownerId)
    .get();
  const txByExternal = new Map();
  existingTxSnap.docs.forEach((d) => {
    const ext = d.data().externalId;
    if (ext) txByExternal.set(ext, d);
  });

  let addedCount = 0;
  let modifiedCount = 0;
  let removedCount = 0;
  const alreadyDeletedIds = new Set();

  for (const tx of [...added, ...modified]) {
    const existing = txByExternal.get(tx.transaction_id);
    const pendingMatch = tx.pending_transaction_id
      ? txByExternal.get(tx.pending_transaction_id)
      : null;

    // Plaid convention: positive = outflow, negative = inflow -> normalize to Meridian convention (negative = outflow, positive = inflow)
    const normalizedCents = -Math.round(Number(tx.amount || 0) * 100);
    const dateStr = tx.date || tx.authorized_date || nowIso.slice(0, 10);
    const monthKey = dateStr.slice(0, 7);
    const rawName = (tx.name || tx.original_description || 'Bank Transaction').slice(0, 240);
    const defaultMerchant = (tx.merchant_name || tx.name || 'Merchant').slice(0, 160);
    const accountDocId = accountIdMap.get(tx.account_id) || `plaid_${tx.account_id}`;

    // Determine category/type: preserve user edits first, then pending edits, then rules, then Plaid PFC
    const inherited = existing?.data()?.userModified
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
      userModified = true;
      notes = inherited.notes || '';
    } else {
      const upperHay = `${defaultMerchant} ${rawName}`.toUpperCase();
      const matchedRule = rules.find((r) => r.pattern && upperHay.includes(r.pattern.toUpperCase()));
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

    await docRef.set(
      {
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
      },
      { merge: true }
    );

    // Delete superseded pending transaction immediately so pending + posted never duplicate
    if (pendingMatch && pendingMatch.ref.id !== docRef.id && !alreadyDeletedIds.has(pendingMatch.ref.id)) {
      await pendingMatch.ref.delete();
      alreadyDeletedIds.add(pendingMatch.ref.id);
      removedCount++;
    }

    if (existing) modifiedCount++;
    else addedCount++;
  }

  for (const rem of removed) {
    const existing = txByExternal.get(rem.transaction_id);
    if (existing && !alreadyDeletedIds.has(existing.ref.id)) {
      await existing.ref.delete();
      alreadyDeletedIds.add(existing.ref.id);
      removedCount++;
    }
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

  // 6. Record today's Net Worth snapshot
  await recordDailySnapshot(ownerId);

  return { addedCount, modifiedCount, removedCount, accountsSynced: latestAccounts.length };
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
// Express App & Auth Middleware
// ============================================================================
const app = express();
app.use(express.json({ limit: '2mb' }));

const PRIMARY_OWNER_EMAIL = ALLOWED_USER_EMAIL || 'vinod.krishnan@gmail.com';
const EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

async function verifyBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return adminAuth.verifyIdToken(match[1]);
}

async function resolveWorkspaceForUser(decoded) {
  const email = (decoded.email || '').trim().toLowerCase();
  const verified = decoded.email_verified !== false;
  if (!email || !verified) return null;

  if (email === PRIMARY_OWNER_EMAIL) {
    const wsRef = adminDb.collection('workspaces').doc(decoded.uid);
    const wsDoc = await wsRef.get();
    const nowIso = new Date().toISOString();
    if (!wsDoc.exists) {
      await wsRef.set({
        ownerId: decoded.uid,
        ownerEmail: email,
        sharedWithEmails: [],
        editorEmails: [],
        updatedAt: nowIso,
      });
      return {
        role: 'owner',
        workspaceOwnerId: decoded.uid,
        ownerEmail: email,
        sharedWithEmails: [],
        editorEmails: [],
      };
    }
    const d = wsDoc.data();
    return {
      role: 'owner',
      workspaceOwnerId: decoded.uid,
      ownerEmail: d.ownerEmail || email,
      sharedWithEmails: Array.isArray(d.sharedWithEmails) ? d.sharedWithEmails : [],
      editorEmails: Array.isArray(d.editorEmails) ? d.editorEmails : [],
    };
  }

  // Check if invited to the owner's workspace
  const sharedSnap = await adminDb
    .collection('workspaces')
    .where('sharedWithEmails', 'array-contains', email)
    .limit(1)
    .get();
  if (sharedSnap.empty) return null;
  const wsDoc = sharedSnap.docs[0];
  const d = wsDoc.data();
  const editors = Array.isArray(d.editorEmails) ? d.editorEmails : [];
  return {
    role: editors.includes(email) ? 'editor' : 'viewer',
    workspaceOwnerId: wsDoc.id,
    ownerEmail: d.ownerEmail || PRIMARY_OWNER_EMAIL,
    sharedWithEmails: [],
    editorEmails: [],
  };
}

async function requireAuth(req, res, next) {
  try {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      return res.status(401).json({ error: 'Missing Authorization Bearer token' });
    }
    const ws = await resolveWorkspaceForUser(decoded);
    if (!ws) {
      return res.status(403).json({ error: 'Account is not authorized for this workspace.' });
    }
    req.user = decoded;
    req.workspaceOwnerId = ws.workspaceOwnerId;
    req.role = ws.role;
    req.workspace = ws;
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
}

function requireOwner(req, res, next) {
  if (req.role !== 'owner') {
    return res.status(403).json({ error: 'Only the workspace owner can perform this action.' });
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
  res.json({ status: 'ok', plaidConfigured: isPlaidConfigured(), plaidEnv: PLAID_ENV });
});

// Resolve whether the signed-in Google account is authorized (owner, editor, viewer, or unauthorized)
app.get('/api/workspace/context', async (req, res) => {
  try {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      return res.status(401).json({ error: 'Missing Authorization Bearer token' });
    }
    const ws = await resolveWorkspaceForUser(decoded);
    if (!ws) {
      return res.json({
        authorized: false,
        email: (decoded.email || '').toLowerCase(),
      });
    }
    return res.json({
      authorized: true,
      email: (decoded.email || '').toLowerCase(),
      role: ws.role,
      workspaceOwnerId: ws.workspaceOwnerId,
      ownerEmail: ws.ownerEmail,
      sharedWithEmails: ws.sharedWithEmails,
      editorEmails: ws.editorEmails,
    });
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
  }
});

// Owner-only: update shared household members & their roles (viewer vs editor)
app.put('/api/workspace/members', requireAuth, requireOwner, async (req, res) => {
  try {
    const members = Array.isArray(req.body?.members) ? req.body.members : null;
    if (!members || members.length > 10) {
      return res.status(400).json({ error: 'Provide up to 10 valid email entries.' });
    }
    const sharedSet = new Set();
    const editorSet = new Set();
    for (const entry of members) {
      const email = String(entry?.email || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(email) || email.length > 320) {
        return res.status(400).json({ error: `Invalid email address: ${entry?.email || ''}` });
      }
      if (email === PRIMARY_OWNER_EMAIL) continue;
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
        ownerEmail: PRIMARY_OWNER_EMAIL,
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

// Return non-sensitive Plaid configuration status & linked institution summaries
app.get('/api/plaid/status', requireAuth, async (req, res) => {
  try {
    const snap = await adminDb
      .collection('plaidConnections')
      .where('ownerId', '==', req.workspaceOwnerId)
      .get();
    const connections = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        itemId: data.itemId,
        institutionName: data.institutionName,
        status: data.status,
        lastSyncedAt: data.lastSyncedAt,
      };
    });
    res.json({
      configured: isPlaidConfigured(),
      env: PLAID_ENV,
      connections,
    });
  } catch (err) {
    console.error('Failed to read Plaid status:', err.message);
    res.status(500).json({ error: 'Failed to load bank connection status.' });
  }
});

// Create a Plaid Link token (Owner-only; supports banks/brokerages OR Update Mode via connectionId)
app.post('/api/plaid/link-token', requireAuth, requireOwner, async (req, res) => {
  if (!isPlaidConfigured()) {
    return res.status(400).json({
      error: 'Plaid credentials are not configured yet on the server.',
      setupRequired: true,
    });
  }
  try {
    const plaid = getPlaidClient();
    const { connectionId, mode } = req.body || {};
    const requestPayload = {
      user: { client_user_id: req.workspaceOwnerId },
      client_name: 'Sampat Personal Finance',
      country_codes: [CountryCode.Us],
      language: 'en',
      ...(PLAID_WEBHOOK_URL ? { webhook: PLAID_WEBHOOK_URL } : {}),
      ...(PLAID_REDIRECT_URI ? { redirect_uri: PLAID_REDIRECT_URI } : {}),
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
    } else {
      // Default Bank + Cards + Investments when supported (e.g., Chase, Robinhood)
      requestPayload.products = [Products.Transactions];
      requestPayload.optional_products = [Products.Investments];
    }

    let resp;
    try {
      resp = await plaid.linkTokenCreate(requestPayload);
    } catch (firstErr) {
      const errCode = firstErr.response?.data?.error_code;
      // Graceful fallback if an Update Mode item or non-investment plan rejects additional_consented_products / optional_products
      if (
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
    res.status(500).json({ error: 'Failed to initialize Plaid Link token.' });
  }
});

// Exchange Plaid public_token -> encrypted access_token + initial sync (Owner-only)
app.post('/api/plaid/exchange', requireAuth, requireOwner, async (req, res) => {
  if (!isPlaidConfigured()) {
    return res.status(400).json({ error: 'Plaid credentials are not configured.' });
  }
  const { public_token, institution_name } = req.body || {};
  if (!public_token) {
    return res.status(400).json({ error: 'public_token is required.' });
  }
  try {
    const plaid = getPlaidClient();
    const exchangeResp = await plaid.itemPublicTokenExchange({ public_token });
    const { access_token, item_id } = exchangeResp.data;
    const nowIso = new Date().toISOString();

    const connRef = adminDb.collection('plaidConnections').doc(`item_${item_id}`);
    await connRef.set({
      ownerId: req.workspaceOwnerId,
      itemId: item_id,
      institutionName: String(institution_name || 'Connected Institution').slice(0, 120),
      encryptedAccessToken: encryptSecret(access_token),
      syncCursor: '',
      status: 'healthy',
      lastSyncedAt: nowIso,
      createdAt: nowIso,
    });

    const freshDoc = await connRef.get();
    const summary = await syncPlaidConnection(req.workspaceOwnerId, freshDoc);
    res.json({ ok: true, connectionId: connRef.id, ...summary });
  } catch (err) {
    console.error('Plaid exchange error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Failed to exchange Plaid token.' });
  }
});

// Trigger on-demand sync for all (or a single) Plaid connection (Owner or Editor)
app.post('/api/plaid/sync', requireAuth, requireEditor, async (req, res) => {
  if (!isPlaidConfigured()) {
    // Still update today's net worth snapshot for manual/CSV users!
    const snap = await recordDailySnapshot(req.workspaceOwnerId);
    return res.json({ ok: true, plaidConfigured: false, snapshot: snap });
  }
  try {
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

// Plaid Webhook receiver (SYNC_UPDATES_AVAILABLE, HOLDINGS, NEW_ACCOUNTS_AVAILABLE, ITEM_LOGIN_REQUIRED)
app.post('/api/plaid/webhook', async (req, res) => {
  try {
    const { webhook_type, webhook_code, item_id } = req.body || {};
    if (!item_id || !isPlaidConfigured()) {
      return res.status(200).json({ received: true });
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

    if (
      (webhook_type === 'TRANSACTIONS' && webhook_code === 'SYNC_UPDATES_AVAILABLE') ||
      (webhook_type === 'HOLDINGS' && webhook_code === 'DEFAULT_UPDATE') ||
      (webhook_type === 'ITEM' && webhook_code === 'NEW_ACCOUNTS_AVAILABLE')
    ) {
      await syncPlaidConnection(ownerId, connDoc);
      await evaluateWorkspaceAlerts(adminDb, ownerId, {
        fallbackOwnerEmail: PRIMARY_OWNER_EMAIL,
      }).catch((err) => console.warn('Post-webhook alert check warning:', err.message));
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

    // Cascade-delete all transactions tied to this account
    const txSnap = await adminDb
      .collection('transactions')
      .where('ownerId', '==', uid)
      .where('accountId', '==', accountId)
      .get();
    await deleteDocRefsInBatches(txSnap.docs.map((d) => d.ref));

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
          if (isPlaidConfigured()) {
            try {
              const plaid = getPlaidClient();
              await plaid.itemRemove({ access_token: decryptSecret(connDoc.data().encryptedAccessToken) });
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

// Remove orphaned transactions (no matching account) and disconnected zombie Plaid Items (Owner-only)
app.post('/api/data/cleanup-orphans', requireAuth, requireOwner, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const [accSnap, txSnap, connSnap] = await Promise.all([
      adminDb.collection('accounts').where('ownerId', '==', uid).get(),
      adminDb.collection('transactions').where('ownerId', '==', uid).get(),
      adminDb.collection('plaidConnections').where('ownerId', '==', uid).get(),
    ]);

    const activeAccountIds = new Set(accSnap.docs.map((d) => d.id));
    const activeConnectionIds = new Set(
      accSnap.docs.map((d) => d.data().connectionId).filter(Boolean)
    );

    // 1. Collect orphaned transactions (missing account) + superseded pending duplicates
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
    await deleteDocRefsInBatches(txRefsToDelete);

    // 2. Remove zombie plaidConnections with 0 remaining accounts
    let deletedConnections = 0;
    for (const cDoc of connSnap.docs) {
      if (!activeConnectionIds.has(cDoc.id)) {
        if (isPlaidConfigured()) {
          try {
            const plaid = getPlaidClient();
            await plaid.itemRemove({ access_token: decryptSecret(cDoc.data().encryptedAccessToken) });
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
    const connSnap = await adminDb
      .collection('plaidConnections')
      .where('ownerId', '==', uid)
      .get();

    for (const cDoc of connSnap.docs) {
      if (isPlaidConfigured()) {
        try {
          const plaid = getPlaidClient();
          await plaid.itemRemove({ access_token: decryptSecret(cDoc.data().encryptedAccessToken) });
        } catch (err) {
          console.warn('Plaid itemRemove on clear warning:', err.response?.data?.error_code || err.message);
        }
      }
      await cDoc.ref.delete();
    }

    const collections = ['accounts', 'transactions', 'budgets', 'rules', 'snapshots'];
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
  if (cronSecret && provided === cronSecret) {
    const accSnap = await adminDb.collection('accounts').get();
    const ownerIds = new Set(accSnap.docs.map((d) => d.data().ownerId).filter(Boolean));
    const snapshots = [];
    for (const uid of ownerIds) {
      snapshots.push(await recordDailySnapshot(uid));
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
  if (!cronSecret || provided !== cronSecret) {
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
  if (!cronSecret || provided !== cronSecret) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const wsSnap = await adminDb.collection('workspaces').get();
    let totalCreated = 0;
    let totalEmailed = 0;
    for (const wsDoc of wsSnap.docs) {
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

// Full JSON backup export for any authorized member of the workspace
app.get('/api/export', requireAuth, async (req, res) => {
  try {
    const uid = req.workspaceOwnerId;
    const collections = ['accounts', 'transactions', 'categories', 'budgets', 'rules', 'snapshots'];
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
