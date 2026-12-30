import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { collection, onSnapshot, query, where, type Unsubscribe } from 'firebase/firestore';
import {
  Bell,
  Briefcase,
  CreditCard,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  ListOrdered,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  PlusCircle,
  Redo2,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  TrendingUp,
  Undo2,
  Users,
} from 'lucide-react';
import {
  auth,
  db,
  getAuthHeaders,
  getStandaloneBrowserUrl,
  handleFirestoreError,
  isEmbeddedIframe,
  OperationType,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import {
  computeWealthSummary,
  DEFAULT_BUDGET_TARGETS_CENTS,
  DEFAULT_CATEGORIES,
  formatCents,
  getCurrentMonthKey,
  type ParsedCsvRow,
} from './data/defaults';
import {
  buildDemoWorkspaceData,
  computeDemoMonthlySummary,
  DEMO_OWNER_ID,
  DEMO_USER_EMAIL,
  DEMO_USER_NAME,
  runDemoAssistant,
  type DemoWorkspaceData,
} from './data/demoDataset';
import {
  addManualAccount,
  addManualTransaction,
  bulkUpdateTransactions,
  clearUserCollections,
  createCustomCategory,
  deleteAccount,
  deleteCategoryAndReassign,
  deleteHistoricalSnapshot,
  deleteRule,
  deleteTransaction,
  ensureDefaultCategories,
  ensureMissingDefaultCategories,
  importCsvTransactions,
  pairTransactionsAsTransfers,
  recreateTransaction,
  restoreRule,
  restoreTransactionSnapshots,
  saveBudgetTarget,
  saveHistoricalSnapshot,
  saveRuleAndBackfill,
  seedSamplePortfolio,
  splitTransaction,
  undoSplitTransaction,
  unpairTransferPair,
  updateAccountBalance,
  updateCategory,
  updateHoldingFundingSource,
  updateTransaction,
} from './services/financeStore';
import { findBestMatchingRule, matchesRule, resolveRuleMatchType, type RuleInput } from './data/ruleMatcher';
import {
  generateTransferPairId,
  pickTransferCategoryId,
  type TransferPairMatch,
} from './data/transferMatcher';
import { OverviewView } from './components/OverviewView';
import { CashFlowView } from './components/CashFlowView';
import { InvestmentsView } from './components/InvestmentsView';
import { TransactionsView, type QuickFilter } from './components/TransactionsView';
import { BudgetsView } from './components/BudgetsView';
import { AccountsView } from './components/AccountsView';
import { SettingsView } from './components/SettingsView';
import { ShareModal, type SharedMember } from './components/ShareModal';
import { CategoriesModal, type CategoryInput } from './components/CategoriesModal';
import { type OpenCategoriesOptions } from './components/CategorySelect';
import { RulesModal, type RuleDraft } from './components/RulesModal';
import { MonthlySummaryModal } from './components/MonthlySummaryModal';
import { AlertsModal } from './components/AlertsModal';
import { AskSampatDrawer } from './components/AskSampatDrawer';
import { useEscapeKey } from './hooks/useEscapeKey';
import { useUndoStack } from './hooks/useUndoStack';
import type {
  Account,
  AccountGroup,
  ActiveTab,
  AlertItem,
  CategorizationRule,
  Category,
  Holding,
  HoldingSource,
  MonthlyBudget,
  NetWorthSnapshot,
  PlaidStatusResponse,
  Transaction,
  TxType,
  WorkspaceContext,
} from './types';

declare global {
  interface Window {
    Plaid?: {
      create: (config: {
        token: string;
        onSuccess: (public_token: string, metadata: { institution?: { name?: string } }) => void;
        onExit?: (err: unknown) => void;
      }) => { open: () => void };
    };
  }
}

function loadPlaidLinkScript(): Promise<void> {
  if (window.Plaid) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Plaid Link widget.'));
    document.head.appendChild(script);
  });
}

function getInitials(displayName?: string | null, email?: string | null): string {
  const src = (displayName || '').trim();
  if (src) {
    const parts = src.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }
  const em = (email || 'U').trim();
  return em.slice(0, 2).toUpperCase();
}

function detectDemoMode(): boolean {
  if (typeof window === 'undefined') return false;
  const normalizedPath = window.location.pathname.replace(/\/+$/, '');
  if (normalizedPath === '/demo') return true;
  const params = new URLSearchParams(window.location.search);
  return params.get('demo') === '1' || params.get('demo') === 'true';
}

export function App() {
  const [isDemoMode] = useState<boolean>(detectDemoMode);
  const [demoBundle, setDemoBundle] = useState<DemoWorkspaceData | null>(() =>
    detectDemoMode() ? buildDemoWorkspaceData() : null
  );
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(() => detectDemoMode());
  const [workspaceCtx, setWorkspaceCtx] = useState<WorkspaceContext | null>(
    () => demoBundle?.workspaceCtx ?? null
  );
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceLoadError, setWorkspaceLoadError] = useState<{
    quotaExceeded?: boolean;
    message: string;
  } | null>(null);
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [createWorkspaceError, setCreateWorkspaceError] = useState<string | null>(null);
  const [authAlert, setAuthAlert] = useState<{ message: string; showExternalLink?: boolean } | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    message: string;
    showUndo?: boolean;
    showRedo?: boolean;
  } | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [categoriesModal, setCategoriesModal] = useState<{
    open: boolean;
    mode: 'list' | 'create';
    editCategory: Category | null;
    onCreated?: (newSlug: string) => void;
  }>({ open: false, mode: 'list', editCategory: null });
  const [summaryModal, setSummaryModal] = useState<{
    open: boolean;
    tab: 'preview' | 'settings';
  }>({ open: false, tab: 'preview' });
  const [showAlertsModal, setShowAlertsModal] = useState(false);
  const [showAssistantDrawer, setShowAssistantDrawer] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>(() => demoBundle?.alerts ?? []);
  const [unreadAlertCount, setUnreadAlertCount] = useState<number>(
    () => demoBundle?.alerts.filter((a) => !a.read && !a.dismissed).length ?? 0
  );
  const [checkingAlerts, setCheckingAlerts] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const familyCatsSeededRef = useRef<string | null>(null);
  const recentlyCreatedCatsRef = useRef<Map<string, { name: string; defaultType: TxType }>>(
    new Map()
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [monthKey, setMonthKey] = useState<string>(getCurrentMonthKey);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [lightTheme, setLightTheme] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sampat_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sampat_sidebar_collapsed', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);
  const [syncing, setSyncing] = useState(false);

  // Live Firestore state (populated after sign-in + authorization, or seeded in-memory in /demo)
  const [liveAccounts, setLiveAccounts] = useState<Account[]>(() => demoBundle?.accounts ?? []);
  const [liveHoldings, setLiveHoldings] = useState<Holding[]>(() => demoBundle?.holdings ?? []);
  const [liveTransactions, setLiveTransactions] = useState<Transaction[]>(
    () => demoBundle?.transactions ?? []
  );
  const [liveCategories, setLiveCategories] = useState<Category[]>(
    () => demoBundle?.categories ?? []
  );
  const [liveBudgets, setLiveBudgets] = useState<MonthlyBudget[]>(() => demoBundle?.budgets ?? []);
  const [liveRules, setLiveRules] = useState<CategorizationRule[]>(() => demoBundle?.rules ?? []);
  const [liveSnapshots, setLiveSnapshots] = useState<NetWorthSnapshot[]>(
    () => demoBundle?.snapshots ?? []
  );
  const [plaidStatus, setPlaidStatus] = useState<PlaidStatusResponse | null>(
    () => demoBundle?.plaidStatus ?? null
  );
  const [upgradingConnectionId, setUpgradingConnectionId] = useState<string | null>(null);
  const [dismissed24MoBanner, setDismissed24MoBanner] = useState<boolean>(() => {
    try {
      return localStorage.getItem('sampat_dismiss_24mo_banner') === 'true';
    } catch {
      return false;
    }
  });

  const [rulesModal, setRulesModal] = useState<{ open: boolean; draft: RuleDraft | null }>({
    open: false,
    draft: null,
  });

  // Rule prompt toast after inline category/type edit
  const [rulePrompt, setRulePrompt] = useState<{
    merchant: string;
    accountId: string;
    amountCents: number;
    categoryId: string;
    categoryName: string;
    type: TxType;
  } | null>(null);

  useEscapeKey(showAccountMenu, () => setShowAccountMenu(false));
  useEscapeKey(Boolean(rulePrompt), () => setRulePrompt(null));

  // Theme class toggle + mobile browser theme-color sync
  useEffect(() => {
    document.documentElement.classList.toggle('theme-light', lightTheme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', lightTheme ? '#f2fdff' : '#08171c');
    }
  }, [lightTheme]);

  // Fetch non-sensitive Plaid status from backend when authorized
  const refreshPlaidStatus = useCallback(async () => {
    if (!auth.currentUser) {
      setPlaidStatus(null);
      return;
    }
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/plaid/status', { headers });
      if (resp.ok) {
        setPlaidStatus(await resp.json());
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const refreshAlerts = useCallback(async () => {
    if (!auth.currentUser) {
      setAlerts([]);
      setUnreadAlertCount(0);
      return;
    }
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/alerts', { headers });
      if (resp.ok) {
        const data = await resp.json();
        setAlerts(Array.isArray(data.alerts) ? data.alerts : []);
        setUnreadAlertCount(Number(data.unreadCount || 0));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadWorkspaceContext = useCallback(async (u: User) => {
    setWorkspaceLoading(true);
    setWorkspaceLoadError(null);
    try {
      let token = await u.getIdToken();
      let resp = await fetch('/api/workspace/context', {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });
      if (resp.status === 401) {
        token = await u.getIdToken(true);
        resp = await fetch('/api/workspace/context', {
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        });
      }
      if (resp.ok) {
        const ctx: WorkspaceContext = await resp.json();
        setWorkspaceCtx(ctx);
        setWorkspaceLoadError(null);
      } else {
        const errBody = await resp.json().catch(() => ({}));
        setWorkspaceCtx(null);
        setWorkspaceLoadError({
          quotaExceeded: resp.status === 503 && errBody?.error === 'quota_exceeded',
          message:
            errBody?.message ||
            errBody?.error ||
            'Unable to reach Sampat right now. Please try again in a moment.',
        });
      }
    } catch {
      setWorkspaceCtx(null);
      setWorkspaceLoadError({
        message: 'Network error while loading your workspace. Please retry.',
      });
    } finally {
      setWorkspaceLoading(false);
    }
  }, []);

  const applyDemoBundle = useCallback((bundle: DemoWorkspaceData) => {
    setWorkspaceCtx(bundle.workspaceCtx);
    setLiveAccounts(bundle.accounts);
    setLiveHoldings(bundle.holdings);
    setLiveTransactions(bundle.transactions);
    setLiveCategories(bundle.categories);
    setLiveBudgets(bundle.budgets);
    setLiveRules(bundle.rules);
    setLiveSnapshots(bundle.snapshots);
    setPlaidStatus(bundle.plaidStatus);
    setAlerts(bundle.alerts);
    setUnreadAlertCount(bundle.alerts.filter((a) => !a.read && !a.dismissed).length);
    setAuthReady(true);
    setWorkspaceLoading(false);
    setWorkspaceLoadError(null);
  }, []);

  // Auth lifecycle: verify Google Sign-In, then resolve workspace role (skipped completely in /demo mode)
  useEffect(() => {
    if (isDemoMode) {
      if (demoBundle) applyDemoBundle(demoBundle);
      return;
    }

    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      setAuthReady(true);
      setAuthAlert(null);

      if (!u) {
        setWorkspaceCtx(null);
        setWorkspaceLoadError(null);
        setWorkspaceLoading(false);
        setLiveAccounts([]);
        setLiveHoldings([]);
        setLiveTransactions([]);
        setLiveCategories([]);
        setLiveBudgets([]);
        setLiveRules([]);
        setLiveSnapshots([]);
        setPlaidStatus(null);
        setAlerts([]);
        setUnreadAlertCount(0);
        return;
      }

      await loadWorkspaceContext(u);
    });

    return () => unsubAuth();
  }, [isDemoMode, demoBundle, applyDemoBundle, loadWorkspaceContext]);

  // Attach scoped Firestore listeners ONLY after workspace authorization resolves (never in /demo mode)
  useEffect(() => {
    if (isDemoMode) return;
    if (!user || !workspaceCtx?.authorized || !workspaceCtx.workspaceOwnerId) {
      setLiveAccounts([]);
      setLiveHoldings([]);
      setLiveTransactions([]);
      setLiveCategories([]);
      setLiveBudgets([]);
      setLiveRules([]);
      setLiveSnapshots([]);
      return;
    }

    const ownerUid = workspaceCtx.workspaceOwnerId;
    refreshPlaidStatus();
    refreshAlerts();

    const unsubs: Unsubscribe[] = [
      onSnapshot(
        query(collection(db, 'accounts'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveAccounts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Account, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'accounts')
      ),
      onSnapshot(
        query(collection(db, 'holdings'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveHoldings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Holding, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'holdings')
      ),
      onSnapshot(
        query(collection(db, 'transactions'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveTransactions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Transaction, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'transactions')
      ),
      onSnapshot(
        query(collection(db, 'categories'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveCategories(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Category, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'categories')
      ),
      onSnapshot(
        query(collection(db, 'budgets'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveBudgets(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MonthlyBudget, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'budgets')
      ),
      onSnapshot(
        query(collection(db, 'rules'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveRules(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CategorizationRule, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'rules')
      ),
      onSnapshot(
        query(collection(db, 'snapshots'), where('ownerId', '==', ownerUid)),
        (snap) => setLiveSnapshots(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NetWorthSnapshot, 'id'>) }))),
        (err) => handleFirestoreError(err, OperationType.LIST, 'snapshots')
      ),
    ];

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [isDemoMode, user, workspaceCtx?.authorized, workspaceCtx?.workspaceOwnerId, refreshPlaidStatus]);

  async function handleGoogleSignIn() {
    const res = await signInWithGoogle();
    if (res.user) {
      setAuthAlert(null);
      return;
    }
    if (res.errorMessage || res.needsExternalBrowser) {
      setAuthAlert({
        message: res.errorMessage || 'Sign in with Google to continue.',
        showExternalLink: Boolean(res.needsExternalBrowser || isEmbeddedIframe()),
      });
    }
  }

  const flashStatus = useCallback(
    (msg: string, opts?: { showUndo?: boolean; showRedo?: boolean }) => {
      if (statusTimerRef.current) {
        window.clearTimeout(statusTimerRef.current);
      }
      setStatusBanner({
        message: msg,
        showUndo: Boolean(opts?.showUndo),
        showRedo: Boolean(opts?.showRedo),
      });
      statusTimerRef.current = window.setTimeout(() => {
        setStatusBanner(null);
        statusTimerRef.current = null;
      }, 5500);
    },
    []
  );

  const role = workspaceCtx?.role;
  const isOwner = role === 'owner';
  const canEdit = role === 'owner' || role === 'editor';
  const workspaceOwnerId = workspaceCtx?.workspaceOwnerId || '';
  const activeDisplayName = isDemoMode ? DEMO_USER_NAME : user?.displayName || '';
  const activeEmail = isDemoMode ? DEMO_USER_EMAIL : user?.email || '';
  const activePhotoURL = isDemoMode ? null : user?.photoURL || null;

  const undoStack = useUndoStack({
    enabled: Boolean((isDemoMode || user) && workspaceCtx?.authorized && canEdit),
    onStatus: (msg, opts) => {
      setRulePrompt(null);
      flashStatus(msg, opts);
    },
  });

  useEffect(() => {
    undoStack.clear();
  }, [workspaceOwnerId, undoStack.clear]);

  function requireEditAccess(): string | null {
    if (isDemoMode) return DEMO_OWNER_ID;
    if (!user || !workspaceOwnerId) return null;
    if (!canEdit) {
      flashStatus('You have read-only (Viewer) access to this workspace.');
      return null;
    }
    return workspaceOwnerId;
  }

  function handleResetDemo() {
    const fresh = buildDemoWorkspaceData();
    setDemoBundle(fresh);
    applyDemoBundle(fresh);
    undoStack.clear();
    setRulePrompt(null);
    setQuickFilter('all');
    setCategoryFilter('all');
    flashStatus('Reset interactive demo back to fresh sample household data.');
  }

  function handleExitDemo() {
    window.location.assign('/');
  }

  // In-memory state mutation helpers (used exclusively in /demo mode)
  function applyLocalTxPatch(
    txId: string,
    patch: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
    options: { preserveUserModified?: boolean } = {}
  ) {
    const nowIso = new Date().toISOString();
    setLiveTransactions((prev) =>
      prev.map((t) => {
        if (t.id !== txId) return t;
        const next: Transaction = { ...t, updatedAt: nowIso };
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'transferPairId' && !v) {
            delete next.transferPairId;
          } else if (v !== undefined) {
            (next as unknown as Record<string, unknown>)[k] = v;
          }
        }
        if (!options.preserveUserModified && patch.userModified === undefined) {
          next.userModified = true;
        }
        return next;
      })
    );
  }

  function restoreLocalTxSnapshots(
    snapshots: Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }>
  ) {
    if (snapshots.length === 0) return;
    const byId = new Map(snapshots.map((s) => [s.id, s.patch]));
    const nowIso = new Date().toISOString();
    setLiveTransactions((prev) =>
      prev.map((t) => {
        const patch = byId.get(t.id);
        if (!patch) return t;
        const next: Transaction = { ...t, updatedAt: nowIso };
        for (const [k, v] of Object.entries(patch)) {
          if (k === 'transferPairId' && !v) {
            delete next.transferPairId;
          } else if (v !== undefined) {
            (next as unknown as Record<string, unknown>)[k] = v;
          }
        }
        return next;
      })
    );
  }

  function syncLocalTodaySnapshot(nextAccounts: Account[]) {
    const today = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const w = computeWealthSummary(nextAccounts);
    const snap: NetWorthSnapshot = {
      id: `${DEMO_OWNER_ID}_${today}`,
      ownerId: DEMO_OWNER_ID,
      date: today,
      ...w,
      updatedAt: nowIso,
    };
    setLiveSnapshots((prev) => {
      const idx = prev.findIndex((s) => s.date === today);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = snap;
        return copy;
      }
      return [...prev, snap].sort((a, b) => a.date.localeCompare(b.date));
    });
  }

  const sharedMembers: SharedMember[] = useMemo(() => {
    const shared = workspaceCtx?.sharedWithEmails || [];
    const editors = new Set(workspaceCtx?.editorEmails || []);
    return shared.map((email) => ({
      email,
      role: editors.has(email) ? 'editor' : 'viewer',
    }));
  }, [workspaceCtx?.sharedWithEmails, workspaceCtx?.editorEmails]);

  const categories = useMemo(() => {
    if (liveCategories.length > 0) {
      return [...liveCategories].sort((a, b) => a.sortOrder - b.sortOrder);
    }
    return DEFAULT_CATEGORIES.map((c) => ({
      ...c,
      id: `default_${c.slug}`,
      ownerId: workspaceOwnerId,
    }));
  }, [liveCategories, workspaceOwnerId]);

  // One-time upgrade for existing workspaces so newly added Kids & Kids Education defaults appear automatically
  useEffect(() => {
    if (isDemoMode) return;
    if (!workspaceOwnerId || !canEdit || liveCategories.length === 0) return;
    if (familyCatsSeededRef.current === workspaceOwnerId) return;
    const storageKey = `meridian_seeded_kids_cats_v1_${workspaceOwnerId}`;
    try {
      if (window.localStorage.getItem(storageKey)) {
        familyCatsSeededRef.current = workspaceOwnerId;
        return;
      }
    } catch {
      // Ignore storage access restrictions
    }
    familyCatsSeededRef.current = workspaceOwnerId;
    ensureMissingDefaultCategories(workspaceOwnerId, liveCategories, ['kids', 'kids_education'])
      .then(() => {
        try {
          window.localStorage.setItem(storageKey, '1');
        } catch {
          // Ignore
        }
      })
      .catch(() => {
        // Non-fatal
      });
  }, [isDemoMode, workspaceOwnerId, canEdit, liveCategories]);

  function openCategoriesModal(
    modeOrOpts: 'list' | 'create' | OpenCategoriesOptions = 'list',
    editCategory?: Category
  ) {
    if (typeof modeOrOpts === 'object' && modeOrOpts !== null) {
      setCategoriesModal({
        open: true,
        mode: modeOrOpts.mode || 'list',
        editCategory: modeOrOpts.editCategory || null,
        onCreated: modeOrOpts.onCreated,
      });
      return;
    }
    setCategoriesModal({
      open: true,
      mode: modeOrOpts,
      editCategory: editCategory || null,
      onCreated: undefined,
    });
  }

  async function handleCreateCategory(input: CategoryInput): Promise<string | void> {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    if (isDemoMode) {
      const baseSlug =
        input.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'custom_cat';
      const existingSlugs = new Set(categories.map((c) => c.slug));
      let slug = baseSlug;
      let idx = 2;
      while (existingSlugs.has(slug)) {
        slug = `${baseSlug}_${idx++}`;
      }
      const maxOrder = categories.reduce((m, c) => Math.max(m, c.sortOrder), 0);
      const newCat: Category = {
        id: `${DEMO_OWNER_ID}_cat_${slug}`,
        ownerId: DEMO_OWNER_ID,
        slug,
        name: input.name.trim(),
        group: input.group,
        defaultType: input.defaultType,
        color: input.color,
        sortOrder: maxOrder + 1,
      };
      setLiveCategories((prev) => [...prev, newCat]);
      recentlyCreatedCatsRef.current.set(slug, {
        name: newCat.name,
        defaultType: newCat.defaultType,
      });
      flashStatus(`Created category "${newCat.name}".`);
      return slug;
    }
    await ensureDefaultCategories(ownerUid, liveCategories);
    const createdSlug = await createCustomCategory(ownerUid, input, categories);
    if (createdSlug) {
      recentlyCreatedCatsRef.current.set(createdSlug, {
        name: input.name.trim(),
        defaultType: input.defaultType,
      });
    }
    flashStatus(`Created category "${input.name}".`);
    return createdSlug;
  }

  async function handleUpdateCategory(category: Category, patch: CategoryInput) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    const prevPatch: CategoryInput = {
      name: category.name,
      group: category.group,
      defaultType: category.defaultType,
      color: category.color,
    };
    if (isDemoMode) {
      const applyCat = (p: CategoryInput) =>
        setLiveCategories((prev) =>
          prev.map((c) =>
            c.id === category.id || c.slug === category.slug
              ? {
                  ...c,
                  name: p.name.trim(),
                  group: p.group,
                  defaultType: p.defaultType,
                  color: p.color,
                }
              : c
          )
        );
      applyCat(patch);
      undoStack.push({
        label: `Edit category "${patch.name}"`,
        undo: async () => applyCat(prevPatch),
        redo: async () => applyCat(patch),
      });
      flashStatus(`Updated category "${patch.name}".`, { showUndo: true });
      return;
    }
    await ensureDefaultCategories(ownerUid, liveCategories);
    await updateCategory(ownerUid, category, patch);
    undoStack.push({
      label: `Edit category "${patch.name}"`,
      undo: async () => {
        await updateCategory(ownerUid, category, prevPatch);
      },
      redo: async () => {
        await updateCategory(ownerUid, category, patch);
      },
    });
    flashStatus(`Updated category "${patch.name}".`, { showUndo: true });
  }

  async function handleDeleteCategory(category: Category) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    if (category.slug === 'uncategorized') return;
    if (isDemoMode) {
      const reassignedTxCount = liveTransactions.filter((t) => t.categoryId === category.slug).length;
      setLiveCategories((prev) => prev.filter((c) => c.slug !== category.slug));
      if (reassignedTxCount > 0) {
        setLiveTransactions((prev) =>
          prev.map((t) => (t.categoryId === category.slug ? { ...t, categoryId: 'uncategorized' } : t))
        );
      }
      setLiveRules((prev) =>
        prev.map((r) => (r.setCategoryId === category.slug ? { ...r, setCategoryId: 'uncategorized' } : r))
      );
      if (categoryFilter === category.slug) {
        setCategoryFilter('all');
      }
      flashStatus(
        reassignedTxCount > 0
          ? `Deleted "${category.name}" and moved ${reassignedTxCount} transaction${
              reassignedTxCount === 1 ? '' : 's'
            } to Uncategorized.`
          : `Deleted category "${category.name}".`
      );
      return;
    }
    await ensureDefaultCategories(ownerUid, liveCategories);
    const { reassignedTxCount } = await deleteCategoryAndReassign(
      ownerUid,
      category,
      liveTransactions,
      liveRules
    );
    if (categoryFilter === category.slug) {
      setCategoryFilter('all');
    }
    flashStatus(
      reassignedTxCount > 0
        ? `Deleted "${category.name}" and moved ${reassignedTxCount} transaction${
            reassignedTxCount === 1 ? '' : 's'
          } to Uncategorized.`
        : `Deleted category "${category.name}".`
    );
  }

  async function handleUpdateHoldingSource(holding: Holding, nextSource: HoldingSource) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    const prevSource: HoldingSource = holding.fundingSource === 'rsu' ? 'rsu' : 'cash';
    if (prevSource === nextSource) return;

    const applySource = async (src: HoldingSource) => {
      if (isDemoMode) {
        const nowIso = new Date().toISOString();
        setLiveHoldings((prev) =>
          prev.map((h) => (h.id === holding.id ? { ...h, fundingSource: src, updatedAt: nowIso } : h))
        );
      } else {
        await updateHoldingFundingSource(holding.id, src);
      }
    };

    const labelFor = (src: HoldingSource) => (src === 'rsu' ? 'RSU Grant' : 'Cash Invested');
    await applySource(nextSource);
    undoStack.push({
      label: `Tag "${holding.ticker}" as ${labelFor(nextSource)}`,
      undo: async () => {
        await applySource(prevSource);
      },
      redo: async () => {
        await applySource(nextSource);
      },
    });
    flashStatus(`Tagged "${holding.ticker}" as ${labelFor(nextSource)}.`, { showUndo: true });
  }

  const currentBudget = useMemo(
    () => liveBudgets.find((b) => b.monthKey === monthKey),
    [liveBudgets, monthKey]
  );

  const wealth = useMemo(() => computeWealthSummary(liveAccounts), [liveAccounts]);
  const reviewCount = useMemo(
    () => liveTransactions.filter((t) => !t.reviewed).length,
    [liveTransactions]
  );
  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.slug, c])), [categories]);

  // =========================================================================
  // Mutation Handlers (all scoped to workspaceOwnerId & role-checked)
  // =========================================================================
  async function handleUpdateTxType(tx: Transaction, newType: TxType) {
    const ownerUid = requireEditAccess();
    if (!ownerUid || tx.ownerId !== ownerUid) return;
    const linkedPartner =
      tx.transferPairId && newType !== 'transfer'
        ? liveTransactions.find((t) => t.id !== tx.id && t.transferPairId === tx.transferPairId)
        : undefined;
    const prevPatch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      type: tx.type,
      categoryId: tx.categoryId,
      amountCents: tx.amountCents,
      reviewed: tx.reviewed,
      userModified: tx.userModified,
      ...(tx.transferPairId ? { transferPairId: tx.transferPairId } : {}),
    };
    const patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      type: newType,
      reviewed: true,
      userModified: true,
      ...(tx.transferPairId && newType !== 'transfer' ? { transferPairId: undefined } : {}),
    };
    if (newType === 'income' && tx.amountCents < 0) patch.amountCents = Math.abs(tx.amountCents);
    if (newType === 'expense' && tx.amountCents > 0) patch.amountCents = -Math.abs(tx.amountCents);
    if (newType === 'transfer' && !['cc_payment', 'inv_transfer'].includes(tx.categoryId)) {
      patch.categoryId = 'cc_payment';
    }
    const doUpdate = async (
      id: string,
      p: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
      opts?: { preserveUserModified?: boolean }
    ) => {
      if (isDemoMode) {
        applyLocalTxPatch(id, p, opts);
      } else {
        await updateTransaction(id, p, opts);
      }
    };
    await doUpdate(tx.id, patch);
    if (linkedPartner) {
      await doUpdate(linkedPartner.id, { transferPairId: undefined }, { preserveUserModified: true });
    }
    undoStack.push({
      label: `Change "${tx.merchant}" type to ${newType}`,
      undo: async () => {
        await doUpdate(tx.id, prevPatch, { preserveUserModified: true });
        if (linkedPartner && tx.transferPairId) {
          await doUpdate(
            linkedPartner.id,
            { transferPairId: tx.transferPairId },
            { preserveUserModified: true }
          );
        }
      },
      redo: async () => {
        await doUpdate(tx.id, patch);
        if (linkedPartner) {
          await doUpdate(linkedPartner.id, { transferPairId: undefined }, { preserveUserModified: true });
        }
      },
    });
    const catId = patch.categoryId || tx.categoryId;
    setRulePrompt({
      merchant: tx.merchant,
      accountId: tx.accountId,
      amountCents: patch.amountCents ?? tx.amountCents,
      categoryId: catId,
      categoryName: categoryMap.get(catId)?.name || catId,
      type: newType,
    });
  }

  async function handlePairTransfers(pairs: TransferPairMatch[]) {
    if (!requireEditAccess() || pairs.length === 0) return;
    const accMap = new Map(liveAccounts.map((a) => [a.id, a]));
    const payload = pairs.map((p) => ({
      outflow: p.outflow,
      inflow: p.inflow,
      categoryId: pickTransferCategoryId(p.outflow, p.inflow, accMap),
    }));

    let beforeSnapshots: Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }>;
    if (isDemoMode) {
      const applyPairLocal = () => {
        const snaps: Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }> = [];
        const updates = new Map<string, Partial<Omit<Transaction, 'id' | 'ownerId'>>>();
        for (const pair of payload) {
          const pairId =
            pair.outflow.transferPairId && pair.outflow.transferPairId === pair.inflow.transferPairId
              ? pair.outflow.transferPairId
              : generateTransferPairId(pair.outflow.id, pair.inflow.id);
          for (const tx of [pair.outflow, pair.inflow]) {
            snaps.push({
              id: tx.id,
              patch: {
                type: tx.type,
                categoryId: tx.categoryId,
                reviewed: tx.reviewed,
                userModified: tx.userModified,
                transferPairId: tx.transferPairId,
              },
            });
            updates.set(tx.id, {
              type: 'transfer',
              categoryId: pair.categoryId,
              transferPairId: pairId,
              reviewed: true,
              userModified: true,
            });
          }
        }
        const nowIso = new Date().toISOString();
        setLiveTransactions((prev) =>
          prev.map((t) => {
            const u = updates.get(t.id);
            return u ? { ...t, ...u, updatedAt: nowIso } : t;
          })
        );
        return snaps;
      };
      beforeSnapshots = applyPairLocal();
      if (beforeSnapshots.length > 0) {
        const label =
          pairs.length === 1
            ? `Pair transfer (${formatCents(pairs[0].amountCents)})`
            : `Pair ${pairs.length} transfer pairs`;
        undoStack.push({
          label,
          undo: async () => restoreLocalTxSnapshots(beforeSnapshots),
          redo: async () => {
            applyPairLocal();
          },
        });
      }
    } else {
      beforeSnapshots = await pairTransactionsAsTransfers(payload);
      if (beforeSnapshots.length > 0) {
        const label =
          pairs.length === 1
            ? `Pair transfer (${formatCents(pairs[0].amountCents)})`
            : `Pair ${pairs.length} transfer pairs`;
        undoStack.push({
          label,
          undo: async () => {
            await restoreTransactionSnapshots(beforeSnapshots);
          },
          redo: async () => {
            await pairTransactionsAsTransfers(payload);
          },
        });
      }
    }
    flashStatus(
      pairs.length === 1
        ? `Paired both legs (${formatCents(pairs[0].amountCents)}) as a single Transfer.`
        : `Paired ${pairs.length} transfer pairs (${pairs.length * 2} transactions) as Transfers.`,
      { showUndo: beforeSnapshots.length > 0 }
    );
  }

  async function handleUnpairTransfer(pair: TransferPairMatch) {
    if (!requireEditAccess()) return;
    let beforeSnapshots: Array<{ id: string; patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> }>;
    if (isDemoMode) {
      const isTransferCat = (slug: string) => ['cc_payment', 'inv_transfer'].includes(slug);
      beforeSnapshots = [pair.outflow, pair.inflow].map((tx) => ({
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
      const applyUnpairLocal = () => {
        applyLocalTxPatch(pair.outflow.id, {
          type: 'expense',
          categoryId: isTransferCat(pair.outflow.categoryId)
            ? 'uncategorized'
            : pair.outflow.categoryId,
          amountCents: -Math.abs(pair.outflow.amountCents),
          transferPairId: undefined,
          userModified: true,
        });
        applyLocalTxPatch(pair.inflow.id, {
          type: 'income',
          categoryId: isTransferCat(pair.inflow.categoryId)
            ? 'side_income'
            : pair.inflow.categoryId,
          amountCents: Math.abs(pair.inflow.amountCents),
          transferPairId: undefined,
          userModified: true,
        });
      };
      applyUnpairLocal();
      undoStack.push({
        label: `Unpair transfer (${formatCents(pair.amountCents)})`,
        undo: async () => restoreLocalTxSnapshots(beforeSnapshots),
        redo: async () => applyUnpairLocal(),
      });
    } else {
      beforeSnapshots = await unpairTransferPair(pair.outflow, pair.inflow);
      if (beforeSnapshots.length > 0) {
        undoStack.push({
          label: `Unpair transfer (${formatCents(pair.amountCents)})`,
          undo: async () => {
            await restoreTransactionSnapshots(beforeSnapshots);
          },
          redo: async () => {
            await unpairTransferPair(pair.outflow, pair.inflow);
          },
        });
      }
    }
    flashStatus(
      `Unpaired ${formatCents(pair.amountCents)} — restored as separate Expense & Income rows.`,
      { showUndo: beforeSnapshots.length > 0 }
    );
  }

  async function handleUpdateTxCategory(tx: Transaction, categoryId: string) {
    const ownerUid = requireEditAccess();
    if (!ownerUid || tx.ownerId !== ownerUid) return;
    const cat = categoryMap.get(categoryId) || recentlyCreatedCatsRef.current.get(categoryId);
    const nextType = cat ? cat.defaultType : tx.type;
    const prevPatch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      categoryId: tx.categoryId,
      type: tx.type,
      amountCents: tx.amountCents,
      reviewed: tx.reviewed,
      userModified: tx.userModified,
    };
    const patch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      categoryId,
      type: nextType,
      reviewed: true,
      userModified: true,
    };
    if (nextType === 'income' && tx.amountCents < 0) patch.amountCents = Math.abs(tx.amountCents);
    if (nextType === 'expense' && tx.amountCents > 0) patch.amountCents = -Math.abs(tx.amountCents);
    const doUpdate = async (
      id: string,
      p: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
      opts?: { preserveUserModified?: boolean }
    ) => {
      if (isDemoMode) {
        applyLocalTxPatch(id, p, opts);
      } else {
        await updateTransaction(id, p, opts);
      }
    };
    await doUpdate(tx.id, patch);
    const catName = cat?.name || categoryId;
    undoStack.push({
      label: `Categorize "${tx.merchant}" as ${catName}`,
      undo: async () => {
        await doUpdate(tx.id, prevPatch, { preserveUserModified: true });
      },
      redo: async () => {
        await doUpdate(tx.id, patch);
      },
    });
    setRulePrompt({
      merchant: tx.merchant,
      accountId: tx.accountId,
      amountCents: patch.amountCents ?? tx.amountCents,
      categoryId,
      categoryName: catName,
      type: nextType,
    });
  }

  async function handleUpdateTxMeta(tx: Transaction, patch: { merchant?: string; notes?: string }) {
    const ownerUid = requireEditAccess();
    if (!ownerUid || tx.ownerId !== ownerUid) return;
    const prevPatch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      merchant: tx.merchant,
      notes: tx.notes,
      userModified: tx.userModified,
    };
    const doUpdate = async (
      id: string,
      p: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
      opts?: { preserveUserModified?: boolean }
    ) => {
      if (isDemoMode) {
        applyLocalTxPatch(id, p, opts);
      } else {
        await updateTransaction(id, p, opts);
      }
    };
    await doUpdate(tx.id, patch);
    undoStack.push({
      label: `Edit "${patch.merchant || tx.merchant}" details`,
      undo: async () => {
        await doUpdate(tx.id, prevPatch, { preserveUserModified: true });
      },
      redo: async () => {
        await doUpdate(tx.id, patch);
      },
    });
    flashStatus(`Updated "${patch.merchant || tx.merchant}".`, { showUndo: true });
  }

  async function handleMarkReviewed(tx: Transaction) {
    const ownerUid = requireEditAccess();
    if (!ownerUid || tx.ownerId !== ownerUid) return;
    const prevPatch: Partial<Omit<Transaction, 'id' | 'ownerId'>> = {
      reviewed: tx.reviewed,
      userModified: tx.userModified,
    };
    const doUpdate = async (
      id: string,
      p: Partial<Omit<Transaction, 'id' | 'ownerId'>>,
      opts?: { preserveUserModified?: boolean }
    ) => {
      if (isDemoMode) {
        applyLocalTxPatch(id, p, opts);
      } else {
        await updateTransaction(id, p, opts);
      }
    };
    await doUpdate(tx.id, { reviewed: true });
    undoStack.push({
      label: `Mark "${tx.merchant}" reviewed`,
      undo: async () => {
        await doUpdate(tx.id, prevPatch, { preserveUserModified: true });
      },
      redo: async () => {
        await doUpdate(tx.id, { reviewed: true });
      },
    });
    flashStatus(`Marked "${tx.merchant}" reviewed.`, { showUndo: true });
    const dir = tx.amountCents < 0 ? 'outflow' : tx.amountCents > 0 ? 'inflow' : 'any';
    const normMerchant = tx.merchant.trim().toUpperCase();
    const alreadyHasStrictRule = liveRules.some(
      (r) =>
        r.pattern.trim().toUpperCase() === normMerchant &&
        (r.matchType || 'contains') === 'exact' &&
        (r.accountId || '') === tx.accountId &&
        (r.direction || 'any') === dir &&
        r.setCategoryId === tx.categoryId &&
        r.setType === tx.type
    );
    if (!alreadyHasStrictRule && normMerchant && tx.categoryId !== 'uncategorized') {
      setRulePrompt({
        merchant: tx.merchant,
        accountId: tx.accountId,
        amountCents: tx.amountCents,
        categoryId: tx.categoryId,
        categoryName: categoryMap.get(tx.categoryId)?.name || tx.categoryId,
        type: tx.type,
      });
    }
  }

  async function handleDeleteTx(txId: string) {
    if (!requireEditAccess()) return;
    const target = liveTransactions.find((t) => t.id === txId);
    if (isDemoMode) {
      setLiveTransactions((prev) => prev.filter((t) => t.id !== txId));
      if (target) {
        const snapshot = { ...target };
        undoStack.push({
          label: `Delete "${snapshot.merchant}"`,
          undo: async () => {
            setLiveTransactions((prev) =>
              [snapshot, ...prev].sort((a, b) => b.date.localeCompare(a.date))
            );
          },
          redo: async () => {
            setLiveTransactions((prev) => prev.filter((t) => t.id !== snapshot.id));
          },
        });
        flashStatus(`Deleted "${snapshot.merchant}".`, { showUndo: true });
      } else {
        flashStatus('Transaction deleted.');
      }
      return;
    }
    await deleteTransaction(txId);
    if (target) {
      const snapshot = { ...target };
      undoStack.push({
        label: `Delete "${snapshot.merchant}"`,
        undo: async () => {
          await recreateTransaction(snapshot);
        },
        redo: async () => {
          await deleteTransaction(snapshot.id);
        },
      });
      flashStatus(`Deleted "${snapshot.merchant}".`, { showUndo: true });
    } else {
      flashStatus('Transaction deleted.');
    }
  }

  async function handleBulkUpdate(
    ids: string[],
    patch: { type?: TxType; categoryId?: string; reviewed?: boolean }
  ) {
    if (!requireEditAccess()) return;
    const txMap = new Map(liveTransactions.map((t) => [t.id, t]));
    const beforeSnapshots = ids
      .map((id) => txMap.get(id))
      .filter((t): t is Transaction => Boolean(t))
      .map((t) => ({
        id: t.id,
        patch: {
          categoryId: t.categoryId,
          type: t.type,
          amountCents: t.amountCents,
          reviewed: t.reviewed,
          userModified: t.userModified,
        },
      }));
    const affectedTxs = ids
      .map((id) => txMap.get(id))
      .filter((t): t is Transaction => Boolean(t));

    if (isDemoMode) {
      const idSet = new Set(ids);
      const applyBulkLocal = () => {
        const nowIso = new Date().toISOString();
        setLiveTransactions((prev) =>
          prev.map((t) => {
            if (!idSet.has(t.id)) return t;
            let nextAmt = t.amountCents;
            if (patch.type === 'income' && nextAmt < 0) nextAmt = Math.abs(nextAmt);
            if (patch.type === 'expense' && nextAmt > 0) nextAmt = -Math.abs(nextAmt);
            return {
              ...t,
              ...(patch.type ? { type: patch.type } : {}),
              ...(patch.categoryId ? { categoryId: patch.categoryId } : {}),
              ...(patch.reviewed !== undefined ? { reviewed: patch.reviewed } : {}),
              amountCents: nextAmt,
              userModified: true,
              updatedAt: nowIso,
            };
          })
        );
      };
      applyBulkLocal();
      if (beforeSnapshots.length > 0) {
        undoStack.push({
          label: `Bulk update ${beforeSnapshots.length} transaction${beforeSnapshots.length === 1 ? '' : 's'}`,
          undo: async () => restoreLocalTxSnapshots(beforeSnapshots),
          redo: async () => applyBulkLocal(),
        });
      }
      flashStatus(`Updated ${ids.length} transaction${ids.length === 1 ? '' : 's'}.`, {
        showUndo: beforeSnapshots.length > 0,
      });
      return;
    }

    await bulkUpdateTransactions(ids, patch, liveTransactions);
    if (beforeSnapshots.length > 0) {
      undoStack.push({
        label: `Bulk update ${beforeSnapshots.length} transaction${beforeSnapshots.length === 1 ? '' : 's'}`,
        undo: async () => {
          await restoreTransactionSnapshots(beforeSnapshots);
        },
        redo: async () => {
          await bulkUpdateTransactions(ids, patch, affectedTxs);
        },
      });
    }
    flashStatus(`Updated ${ids.length} transaction${ids.length === 1 ? '' : 's'}.`, {
      showUndo: beforeSnapshots.length > 0,
    });
  }

  async function handleSplitTx(
    original: Transaction,
    parts: { categoryId: string; amountCents: number }[]
  ) {
    const ownerUid = requireEditAccess();
    if (!ownerUid || original.ownerId !== ownerUid) return;
    const originalSnapshot = { ...original };
    const partsCopy = parts.map((p) => ({ ...p }));
    if (isDemoMode) {
      const nowIso = new Date().toISOString();
      const sign = originalSnapshot.amountCents < 0 ? -1 : 1;
      const children: Transaction[] = partsCopy.map((p, idx) => ({
        ...originalSnapshot,
        id: `${originalSnapshot.id}_split_${Date.now()}_${idx}`,
        categoryId: p.categoryId,
        amountCents: sign * Math.abs(p.amountCents),
        isSplit: true,
        parentTxId: originalSnapshot.id,
        reviewed: true,
        userModified: true,
        updatedAt: nowIso,
      }));
      const childIds = new Set(children.map((c) => c.id));
      const doSplitLocal = () => {
        setLiveTransactions((prev) =>
          [...prev.filter((t) => t.id !== originalSnapshot.id), ...children].sort((a, b) =>
            b.date.localeCompare(a.date)
          )
        );
      };
      doSplitLocal();
      undoStack.push({
        label: `Split "${originalSnapshot.merchant}"`,
        undo: async () => {
          setLiveTransactions((prev) =>
            [...prev.filter((t) => !childIds.has(t.id)), originalSnapshot].sort((a, b) =>
              b.date.localeCompare(a.date)
            )
          );
        },
        redo: async () => doSplitLocal(),
      });
      flashStatus(`Split "${original.merchant}" into ${parts.length} entries.`, { showUndo: true });
      return;
    }
    let createdIds = await splitTransaction(ownerUid, originalSnapshot, partsCopy);
    undoStack.push({
      label: `Split "${originalSnapshot.merchant}"`,
      undo: async () => {
        await undoSplitTransaction(originalSnapshot, createdIds);
      },
      redo: async () => {
        createdIds = await splitTransaction(ownerUid, originalSnapshot, partsCopy);
      },
    });
    flashStatus(`Split "${original.merchant}" into ${parts.length} entries.`, { showUndo: true });
  }

  async function handleAddManualTx(input: {
    accountId: string;
    date: string;
    merchant: string;
    type: TxType;
    categoryId: string;
    amountDollars: number;
    notes: string;
  }) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    if (isDemoMode) {
      const nowIso = new Date().toISOString();
      const absCents = Math.round(Math.abs(input.amountDollars) * 100);
      const signed = input.type === 'income' ? absCents : -absCents;
      const newTx: Transaction = {
        id: `${DEMO_OWNER_ID}_tx_manual_${Date.now()}`,
        ownerId: DEMO_OWNER_ID,
        accountId: input.accountId,
        date: input.date,
        monthKey: input.date.slice(0, 7),
        merchant: input.merchant.trim(),
        rawName: input.merchant.trim(),
        type: input.type,
        categoryId: input.categoryId,
        amountCents: signed,
        pending: false,
        reviewed: true,
        userModified: true,
        isSplit: false,
        notes: input.notes.trim(),
        updatedAt: nowIso,
      };
      setLiveTransactions((prev) => [newTx, ...prev].sort((a, b) => b.date.localeCompare(a.date)));
      flashStatus(`Added "${newTx.merchant}".`);
      return;
    }
    await ensureDefaultCategories(ownerUid, liveCategories);
    await addManualTransaction(ownerUid, input);
    flashStatus(`Added "${input.merchant}".`);
  }

  async function handleImportCsv(accountId: string, rows: ParsedCsvRow[]) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    if (isDemoMode) {
      const nowIso = new Date().toISOString();
      const existingKeys = new Set(
        liveTransactions.map(
          (t) => `${t.accountId}|${t.date}|${t.amountCents}|${t.merchant.toUpperCase()}`
        )
      );
      const added: Transaction[] = [];
      let skippedDuplicates = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const key = `${accountId}|${row.date}|${row.amountCents}|${row.merchant.toUpperCase()}`;
        if (existingKeys.has(key)) {
          skippedDuplicates++;
          continue;
        }
        existingKeys.add(key);
        const matchedRule = findBestMatchingRule(liveRules, {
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
          : row.amountCents > 0
            ? 'side_income'
            : 'uncategorized';
        added.push({
          id: `${DEMO_OWNER_ID}_csv_${Date.now()}_${i}`,
          ownerId: DEMO_OWNER_ID,
          accountId,
          date: row.date,
          monthKey: row.date.slice(0, 7),
          merchant: row.merchant,
          rawName: row.rawName,
          type,
          categoryId,
          amountCents: row.amountCents,
          pending: false,
          reviewed: Boolean(matchedRule),
          userModified: false,
          isSplit: false,
          notes: '',
          updatedAt: nowIso,
        });
      }
      if (added.length > 0) {
        setLiveTransactions((prev) =>
          [...added, ...prev].sort((a, b) => b.date.localeCompare(a.date))
        );
      }
      flashStatus(
        `Imported ${added.length} transaction${added.length === 1 ? '' : 's'}${
          skippedDuplicates ? ` (${skippedDuplicates} duplicates skipped)` : ''
        }.`
      );
      return;
    }
    await ensureDefaultCategories(ownerUid, liveCategories);
    const result = await importCsvTransactions(ownerUid, accountId, rows, liveRules, liveTransactions);
    flashStatus(
      `Imported ${result.imported} transaction${result.imported === 1 ? '' : 's'}${
        result.skippedDuplicates ? ` (${result.skippedDuplicates} duplicates skipped)` : ''
      }.`
    );
  }

  async function handleSaveRule(
    input: RuleInput,
    options: { editRuleId?: string; applyToExisting: boolean }
  ) {
    const ownerUid = requireEditAccess();
    if (!ownerUid) return;
    if (isDemoMode) {
      const nowIso = new Date().toISOString();
      const prevRule = options.editRuleId
        ? liveRules.find((r) => r.id === options.editRuleId) || null
        : null;
      const ruleId = prevRule ? prevRule.id : `${DEMO_OWNER_ID}_rule_${Date.now()}`;
      const matchType = resolveRuleMatchType(input);
      const matchingTxs = options.applyToExisting
        ? liveTransactions.filter((t) => matchesRule({ ...input, matchType }, t))
        : [];
      const affectedBefore = matchingTxs.map((t) => ({
        id: t.id,
        patch: {
          categoryId: t.categoryId,
          type: t.type,
          amountCents: t.amountCents,
          reviewed: t.reviewed,
          userModified: t.userModified,
        },
      }));
      const nextRule: CategorizationRule = {
        id: ruleId,
        ownerId: DEMO_OWNER_ID,
        pattern: input.pattern.trim(),
        matchType,
        ...(input.accountId ? { accountId: input.accountId } : {}),
        ...(input.direction && input.direction !== 'any' ? { direction: input.direction } : {}),
        ...(input.minAmountCents !== undefined ? { minAmountCents: input.minAmountCents } : {}),
        ...(input.maxAmountCents !== undefined ? { maxAmountCents: input.maxAmountCents } : {}),
        setCategoryId: input.setCategoryId,
        setType: input.setType,
        appliedCount: matchingTxs.length,
        createdAt: prevRule?.createdAt || nowIso,
      };
      const applyRuleLocal = () => {
        setLiveRules((prev) =>
          prevRule
            ? prev.map((r) => (r.id === ruleId ? nextRule : r))
            : [nextRule, ...prev]
        );
        if (options.applyToExisting && matchingTxs.length > 0) {
          const matchIds = new Set(matchingTxs.map((t) => t.id));
          setLiveTransactions((prev) =>
            prev.map((t) => {
              if (!matchIds.has(t.id)) return t;
              let amt = t.amountCents;
              if (input.setType === 'income' && amt < 0) amt = Math.abs(amt);
              if (input.setType === 'expense' && amt > 0) amt = -Math.abs(amt);
              return {
                ...t,
                categoryId: input.setCategoryId,
                type: input.setType,
                amountCents: amt,
                reviewed: true,
                userModified: true,
                updatedAt: nowIso,
              };
            })
          );
        }
      };
      applyRuleLocal();
      undoStack.push({
        label: `Rule "${input.pattern}" (${matchingTxs.length} match${matchingTxs.length === 1 ? '' : 'es'})`,
        undo: async () => {
          if (affectedBefore.length > 0) restoreLocalTxSnapshots(affectedBefore);
          if (prevRule) {
            setLiveRules((prev) => prev.map((r) => (r.id === ruleId ? prevRule : r)));
          } else {
            setLiveRules((prev) => prev.filter((r) => r.id !== ruleId));
          }
        },
        redo: async () => applyRuleLocal(),
      });
      flashStatus(
        options.applyToExisting
          ? `Rule saved and applied to ${matchingTxs.length} matching transaction${matchingTxs.length === 1 ? '' : 's'}.`
          : 'Rule saved for future synced transactions.',
        { showUndo: true }
      );
      return;
    }

    const txSnapshot = [...liveTransactions];
    const rulesSnapshot = [...liveRules];
    const result = await saveRuleAndBackfill(ownerUid, input, txSnapshot, rulesSnapshot, options);
    if (result.ruleId) {
      undoStack.push({
        label: `Rule "${input.pattern}" (${result.matchedCount} match${result.matchedCount === 1 ? '' : 'es'})`,
        undo: async () => {
          if (result.affectedBefore.length > 0) {
            await restoreTransactionSnapshots(result.affectedBefore);
          }
          if (result.previousRule) {
            await restoreRule(result.previousRule);
          } else {
            await deleteRule(result.ruleId);
          }
        },
        redo: async () => {
          await saveRuleAndBackfill(ownerUid, input, txSnapshot, rulesSnapshot, {
            ...options,
            editRuleId: result.previousRule ? result.ruleId : options.editRuleId,
          });
        },
      });
    }
    flashStatus(
      options.applyToExisting
        ? `Rule saved and applied to ${result.matchedCount} matching transaction${result.matchedCount === 1 ? '' : 's'}.`
        : 'Rule saved for future synced transactions.',
      { showUndo: Boolean(result.ruleId) }
    );
  }

  async function handleCreateRuleFromPrompt() {
    if (!rulePrompt) return;
    const direction =
      rulePrompt.amountCents < 0 ? 'outflow' : rulePrompt.amountCents > 0 ? 'inflow' : 'any';
    await handleSaveRule(
      {
        pattern: rulePrompt.merchant,
        matchType: 'exact',
        accountId: rulePrompt.accountId,
        direction,
        setCategoryId: rulePrompt.categoryId,
        setType: rulePrompt.type,
      },
      { applyToExisting: true }
    );
    setRulePrompt(null);
  }

  async function handleSync(connectionId?: string) {
    if (!requireEditAccess()) return;
    if (isDemoMode) {
      setSyncing(true);
      await new Promise((r) => window.setTimeout(r, 450));
      const nowIso = new Date().toISOString();
      setLiveAccounts((prev) =>
        prev.map((a) =>
          !connectionId || a.connectionId === connectionId ? { ...a, lastSyncedAt: nowIso } : a
        )
      );
      setPlaidStatus((prev) =>
        prev
          ? {
              ...prev,
              connections: prev.connections.map((c) =>
                !connectionId || c.id === connectionId ? { ...c, lastSyncedAt: nowIso } : c
              ),
            }
          : prev
      );
      setSyncing(false);
      flashStatus(
        connectionId
          ? 'Demo Mode: Simulated bank refresh — balances are up to date.'
          : 'Demo Mode: Simulated syncing 4 institutions (9 linked accounts) — balances are up to date.'
      );
      return;
    }
    setSyncing(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/plaid/sync', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(connectionId ? { connectionId } : {}),
          forceRefresh: true,
        }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.plaidConfigured && Array.isArray(data.results) && data.results.length > 0) {
          const okItems = data.results.filter((r: { status: string }) => r.status === 'ok');
          const errItems = data.results.filter((r: { status: string }) => r.status !== 'ok');
          const totalAccounts = okItems.reduce(
            (sum: number, r: { accountsSynced?: number }) => sum + (r.accountsSynced || 0),
            0
          );
          const totalAdded = okItems.reduce(
            (sum: number, r: { addedCount?: number }) => sum + (r.addedCount || 0),
            0
          );
          const reauthCount = errItems.filter(
            (r: { code?: string }) => r.code === 'ITEM_LOGIN_REQUIRED'
          ).length;

          const parts: string[] = [];
          if (okItems.length > 0) {
            parts.push(
              `Refreshed ${okItems.length} ${okItems.length === 1 ? 'institution' : 'institutions'}${
                totalAccounts > 0 ? ` (${totalAccounts} ${totalAccounts === 1 ? 'account' : 'accounts'})` : ''
              }`
            );
          }
          if (totalAdded > 0) {
            parts.push(`${totalAdded} new ${totalAdded === 1 ? 'transaction' : 'transactions'}`);
          }
          if (reauthCount > 0) {
            parts.push(`${reauthCount} need re-authentication`);
          } else if (errItems.length > 0) {
            parts.push(`${errItems.length} failed to refresh`);
          }
          flashStatus(`${parts.join(' · ')} — Net Worth updated.`);
        } else {
          flashStatus('Refreshed accounts and updated today’s net worth snapshot.');
        }
        await refreshPlaidStatus();
        await refreshAlerts();
      } else {
        flashStatus('Refresh failed. Please check your connection and try again.');
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleCheckAlertsNow() {
    if (isDemoMode) {
      setCheckingAlerts(true);
      await new Promise((r) => window.setTimeout(r, 350));
      setCheckingAlerts(false);
      flashStatus('Demo Mode: Alert scan complete — all active sample alerts are up to date.');
      return;
    }
    if (!user) return;
    setCheckingAlerts(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/alerts/check', { method: 'POST', headers });
      if (resp.ok) {
        const data = await resp.json();
        setAlerts(Array.isArray(data.alerts) ? data.alerts : []);
        setUnreadAlertCount(Number(data.unreadCount || 0));
        flashStatus(
          data.createdCount > 0
            ? `Found ${data.createdCount} new ${data.createdCount === 1 ? 'alert' : 'alerts'}.`
            : 'Alert check complete — no new alerts.'
        );
      } else {
        flashStatus('Alert check failed. Please try again.');
      }
    } finally {
      setCheckingAlerts(false);
    }
  }

  async function handleMarkAllAlertsRead() {
    if (!isDemoMode && !user) return;
    setAlerts((prev) => prev.map((a) => ({ ...a, read: true })));
    setUnreadAlertCount(0);
    if (isDemoMode) return;
    const headers = await getAuthHeaders();
    await fetch('/api/alerts/mark-all-read', { method: 'POST', headers });
  }

  async function handleMarkAlertRead(alertId: string) {
    if (!isDemoMode && !user) return;
    setAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, read: true } : a)));
    setUnreadAlertCount((c) => Math.max(0, c - 1));
    if (isDemoMode) return;
    const headers = await getAuthHeaders();
    await fetch(`/api/alerts/${encodeURIComponent(alertId)}/read`, { method: 'POST', headers });
  }

  async function handleDismissAlert(alertId: string) {
    if (!isDemoMode && !user) return;
    const target = alerts.find((a) => a.id === alertId);
    setAlerts((prev) => prev.filter((a) => a.id !== alertId));
    if (target && !target.read) {
      setUnreadAlertCount((c) => Math.max(0, c - 1));
    }
    if (isDemoMode) return;
    const headers = await getAuthHeaders();
    await fetch(`/api/alerts/${encodeURIComponent(alertId)}/dismiss`, { method: 'POST', headers });
  }

  function handleNavigateAlert(alert: AlertItem) {
    if (alert.actionTab === 'transactions') {
      setQuickFilter(alert.actionFilter === 'needs_review' ? 'needs_review' : 'all');
      setCategoryFilter('all');
      setActiveTab('transactions');
    } else if (alert.actionTab === 'accounts') {
      setActiveTab('accounts');
    } else {
      setActiveTab('overview');
    }
  }

  async function handleConnectPlaid(
    connectionId?: string,
    mode: 'all' | 'investments' = 'all',
    replaceConnectionId?: string
  ) {
    if (isDemoMode) {
      flashStatus(
        'Demo Mode: Live Plaid bank linking is disabled for sample data. Sign in to connect your own banks.'
      );
      return;
    }
    if (!isOwner || !workspaceOwnerId) {
      flashStatus('Only the workspace owner can connect or manage bank links.');
      return;
    }
    if (replaceConnectionId) setUpgradingConnectionId(replaceConnectionId);
    const headers = await getAuthHeaders();
    const resp = await fetch('/api/plaid/link-token', {
      method: 'POST',
      headers,
      body: JSON.stringify({ connectionId, mode }),
    });
    if (!resp.ok) {
      setUpgradingConnectionId(null);
      const errData = await resp.json().catch(() => ({}));
      if (errData.setupRequired) {
        setActiveTab('settings');
        setTimeout(() => {
          document.getElementById('settings-plaid-api')?.scrollIntoView({ behavior: 'smooth' });
        }, 80);
        flashStatus('Set up your Plaid API keys in Settings first to connect banks.');
        return;
      }
      flashStatus(errData.error || 'Unable to start Plaid Link. Verify your Plaid API credentials.');
      return;
    }
    const { link_token } = await resp.json();
    await loadPlaidLinkScript();
    if (!window.Plaid) {
      setUpgradingConnectionId(null);
      flashStatus('Plaid Link script could not be loaded.');
      return;
    }
    const isUpdateMode = Boolean(connectionId);
    const handler = window.Plaid.create({
      token: link_token,
      onExit: () => {
        setUpgradingConnectionId(null);
      },
      onSuccess: async (public_token, metadata) => {
        try {
          if (isUpdateMode) {
            const syncResp = await fetch('/api/plaid/sync', {
              method: 'POST',
              headers: await getAuthHeaders(),
              body: JSON.stringify({ connectionId }),
            });
            await refreshPlaidStatus();
            if (syncResp.ok) {
              flashStatus(
                `Updated ${metadata?.institution?.name || 'connection'} and synced accounts.`
              );
            } else {
              flashStatus('Permissions updated, but sync failed—click Sync & Snapshot to retry.');
            }
            return;
          }

          const exch = await fetch('/api/plaid/exchange', {
            method: 'POST',
            headers: await getAuthHeaders(),
            body: JSON.stringify({
              public_token,
              institution_name: metadata?.institution?.name || 'Connected Institution',
              ...(replaceConnectionId ? { replace_connection_id: replaceConnectionId } : {}),
            }),
          });
          if (exch.ok) {
            await ensureDefaultCategories(workspaceOwnerId, liveCategories);
            await refreshPlaidStatus();
            const instLabel = metadata?.institution?.name || 'institution';
            flashStatus(
              replaceConnectionId
                ? `Upgraded ${instLabel} to 24-month history (existing edits preserved). Older transactions may finish syncing over the next 1–2 minutes.`
                : `Connected ${instLabel} and synced accounts.`
            );
          } else {
            flashStatus('Connected institution, but token exchange failed.');
          }
        } finally {
          setUpgradingConnectionId(null);
        }
      },
    });
    handler.open();
  }

  async function handleSaveSharedMembers(nextMembers: SharedMember[]) {
    if (isDemoMode) {
      const sharedWithEmails = nextMembers.map((m) => m.email.trim().toLowerCase()).filter(Boolean);
      const editorEmails = nextMembers
        .filter((m) => m.role === 'editor')
        .map((m) => m.email.trim().toLowerCase());
      setWorkspaceCtx((prev) =>
        prev ? { ...prev, sharedWithEmails, editorEmails } : prev
      );
      flashStatus('Updated shared access permissions (Demo — stays in browser).');
      return;
    }
    const headers = await getAuthHeaders();
    const resp = await fetch('/api/workspace/members', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ members: nextMembers }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to update shared access.');
    }
    setWorkspaceCtx((prev) =>
      prev
        ? {
            ...prev,
            sharedWithEmails: data.sharedWithEmails,
            editorEmails: data.editorEmails,
          }
        : prev
    );
    flashStatus('Updated shared access permissions.');
  }

  async function handleRenameWorkspace(nextName: string) {
    if (isDemoMode) {
      const trimmed = nextName.trim();
      setWorkspaceCtx((prev) => (prev ? { ...prev, workspaceName: trimmed } : prev));
      flashStatus(`Workspace renamed to "${trimmed}" (Demo — stays in browser).`);
      return;
    }
    const headers = await getAuthHeaders();
    const resp = await fetch('/api/workspace/name', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ workspaceName: nextName }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to rename workspace.');
    }
    setWorkspaceCtx((prev) => (prev ? { ...prev, workspaceName: data.workspaceName } : prev));
    flashStatus(`Workspace renamed to "${data.workspaceName}".`);
  }

  async function handleExportBackup() {
    if (isDemoMode) {
      const payload = {
        exportedAt: new Date().toISOString(),
        demo: true,
        workspaceName: workspaceCtx?.workspaceName,
        accounts: liveAccounts,
        transactions: liveTransactions,
        categories,
        budgets: liveBudgets,
        rules: liveRules,
        snapshots: liveSnapshots,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sampat-demo-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      flashStatus('Downloaded sample Demo JSON backup.');
      return;
    }
    if (!user) return;
    const headers = await getAuthHeaders();
    const resp = await fetch('/api/export', { headers });
    if (!resp.ok) {
      flashStatus('Export failed.');
      return;
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sampat-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    flashStatus('Downloaded JSON backup.');
  }

  // =========================================================================
  // GATE 1: Initial Auth / Workspace Resolution Loading
  // =========================================================================
  if (!isDemoMode && (!authReady || (user && workspaceLoading))) {
    return (
      <div className="min-h-screen surface-bg text-fg flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-bold text-base flex items-center justify-center mx-auto">
            S
          </div>
          <div className="text-xs text-muted">Verifying secure session...</div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // GATE 2: Dedicated Login Screen (Zero financial data shown when signed out)
  // =========================================================================
  if (!isDemoMode && !user) {
    return (
      <div className="min-h-screen surface-bg text-fg flex items-center justify-center p-6">
        <div className="surface-card border rounded-2xl w-full max-w-md p-7 shadow-2xl space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center brand-gradient font-bold text-base">
                S
              </div>
              <div>
                <h1 className="text-lg font-bold leading-tight">Sampat</h1>
                <p className="text-xs text-muted">Private Wealth &amp; Cash Flow</p>
              </div>
            </div>
            <button
              onClick={() => setLightTheme((v) => !v)}
              title="Toggle light/dark theme"
              className="p-2 rounded-lg text-muted hover:text-fg cursor-pointer"
            >
              {lightTheme ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
          </div>

          <div className="space-y-2 text-xs text-muted leading-relaxed">
            <div className="flex items-center gap-2 text-fg font-semibold text-sm">
              <ShieldCheck className="w-4 h-4 text-[var(--success)]" />
              Private, Isolated Workspaces
            </div>
            <p>
              Sign in with Google to open your workspace, join an invited household, or create a
              brand-new private Sampat workspace.
            </p>
          </div>

          {authAlert && (
            <div
              role="alert"
              className="p-3 rounded-xl border border-[var(--warning)] soft-warning space-y-2 text-xs"
            >
              <div>{authAlert.message}</div>
              {authAlert.showExternalLink && (
                <a
                  href={getStandaloneBrowserUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] font-medium"
                >
                  Open in Browser to Sign In
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <button
              onClick={handleGoogleSignIn}
              className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-semibold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              Sign in with Google
            </button>

            <a
              href="/demo"
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border border-theme surface-bg text-fg hover:border-[var(--primary)] transition"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--primary)]" />
              Try Interactive Demo (Sample Data · No Sign-In)
            </a>
          </div>

          <p className="text-xs text-muted text-center">
            Each workspace is strictly isolated — only you and household members you explicitly
            invite can see your financial data.
          </p>
        </div>
      </div>
    );
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!user || creatingWorkspace) return;
    setCreatingWorkspace(true);
    setCreateWorkspaceError(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/workspace/create', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceName: newWorkspaceName.trim() || 'Personal Wealth',
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.authorized) {
        setCreateWorkspaceError(data.error || 'Could not create workspace. Please try again.');
        return;
      }
      setWorkspaceCtx(data);
      setNewWorkspaceName('');
      flashStatus('Your private Sampat workspace is ready!');
    } catch {
      setCreateWorkspaceError('Network error while creating workspace. Please try again.');
    } finally {
      setCreatingWorkspace(false);
    }
  }

  // =========================================================================
  // GATE 3: Self-Service Create Workspace OR Access Restricted Screen
  // =========================================================================
  if (!workspaceCtx?.authorized) {
    if (!user) return null;
    if (workspaceCtx?.canCreateWorkspace) {
      return (
        <div className="min-h-screen surface-bg text-fg flex items-center justify-center p-6">
          <div className="surface-card border rounded-2xl w-full max-w-lg p-7 shadow-2xl space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center brand-gradient font-bold text-base">
                  S
                </div>
                <div>
                  <h1 className="text-lg font-bold leading-tight">Create Your Workspace</h1>
                  <p className="text-xs text-muted">Private Wealth &amp; Cash Flow</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLightTheme((v) => !v)}
                title="Toggle light/dark theme"
                className="p-2 rounded-lg text-muted hover:text-fg cursor-pointer"
              >
                {lightTheme ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
              </button>
            </div>

            {/* Signed-in Identity Pill */}
            <div className="p-3 rounded-xl surface-bg border border-theme flex items-center gap-3">
              {user.photoURL && !avatarFailed ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || user.email || 'Account'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="w-9 h-9 rounded-full object-cover border border-theme shrink-0"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-semibold text-xs flex items-center justify-center shrink-0">
                  {getInitials(user.displayName, user.email)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-fg truncate">
                  {user.displayName || user.email?.split('@')[0] || 'Google Account'}
                </div>
                <div className="text-xs text-muted truncate">{user.email}</div>
              </div>
              <span className="px-2 py-0.5 rounded-full soft-primary text-[11px] font-medium shrink-0">
                New Workspace
              </span>
            </div>

            {/* Isolation Highlights */}
            <div className="space-y-2.5 text-xs text-muted">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[var(--success)] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-fg">100% Private &amp; Isolated:</strong> Your accounts,
                  transactions, budgets, and net worth belong strictly to this workspace.
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <KeyRound className="w-4 h-4 text-[var(--primary)] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-fg">Your Own Plaid Quota:</strong> Connect up to 10 live
                  banks using your own free Plaid developer keys in 2 quick steps, or track manual
                  accounts &amp; CSVs immediately.
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <Users className="w-4 h-4 text-[var(--primary)] shrink-0 mt-0.5" />
                <span>
                  <strong className="text-fg">Optional Household Sharing:</strong> Invite a partner
                  or family member to share your workspace anytime.
                </span>
              </div>
            </div>

            <form onSubmit={handleCreateWorkspace} className="space-y-3.5">
              <div>
                <label
                  htmlFor="new-workspace-name"
                  className="text-xs font-medium text-muted block mb-1.5"
                >
                  Workspace Name <span className="font-normal">(optional)</span>
                </label>
                <input
                  id="new-workspace-name"
                  type="text"
                  maxLength={60}
                  value={newWorkspaceName}
                  onChange={(e) => setNewWorkspaceName(e.target.value)}
                  placeholder="e.g., Personal Wealth, Family Finances"
                  className="input-theme w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              </div>

              {createWorkspaceError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-[var(--error)] soft-error text-xs"
                >
                  {createWorkspaceError}
                </div>
              )}

              <button
                type="submit"
                disabled={creatingWorkspace}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
              >
                <PlusCircle className="w-4 h-4" />
                {creatingWorkspace ? 'Creating Your Workspace...' : 'Create My Workspace'}
              </button>
            </form>

            <div className="pt-3 border-t border-theme space-y-2.5 text-center">
              <p className="text-[11px] text-muted leading-relaxed">
                Were you invited to join someone else&apos;s household? Make sure you sign in with
                the exact Google email they added under <strong>Shared Access</strong>.
              </p>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg text-muted hover:text-fg cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out &amp; Switch Account
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (workspaceLoadError) {
      return (
        <div className="min-h-screen surface-bg text-fg flex items-center justify-center p-6">
          <div className="surface-card border rounded-2xl w-full max-w-md p-7 shadow-2xl space-y-5 text-center">
            <div className="w-11 h-11 rounded-xl soft-warning flex items-center justify-center mx-auto">
              <RefreshCw className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-bold">
                {workspaceLoadError.quotaExceeded
                  ? 'Daily Free-Tier Database Quota Reached'
                  : 'Temporary Connection Issue'}
              </h1>
              <p className="text-xs text-muted leading-relaxed">
                Your account (<strong className="text-fg">{user.email}</strong>) still has full
                access, and your data is safe.{' '}
                {workspaceLoadError.message}
              </p>
            </div>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => loadWorkspaceContext(user)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Now
              </button>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-medium border border-theme surface-bg text-muted hover:text-fg cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign out &amp; Switch Account
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen surface-bg text-fg flex items-center justify-center p-6">
        <div className="surface-card border rounded-2xl w-full max-w-md p-7 shadow-2xl space-y-5 text-center">
          <div className="w-11 h-11 rounded-xl soft-error flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold">Access Restricted</h1>
            <p className="text-xs text-muted leading-relaxed">
              {workspaceCtx?.revoked ? (
                <>
                  Workspace access for <strong className="text-fg">{user.email}</strong> has been
                  disabled by the platform admin.
                </>
              ) : (
                <>
                  <strong className="text-fg">{user.email}</strong> does not have access to Sampat
                  yet. New workspaces are currently invite-only — ask the admin to pre-approve your
                  email, or ask a workspace owner to invite you under <strong>Shared Access</strong>.
                </>
              )}
            </p>
          </div>
          <button
            onClick={() => signOutUser()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border border-theme surface-bg hover:opacity-90 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out &amp; Switch Account
          </button>
        </div>
      </div>
    );
  }

  // =========================================================================
  // AUTHORIZED WORKSPACE UI (Owner, Shared Editor, or Shared Viewer)
  // =========================================================================
  const navItems: { id: ActiveTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'cashflow', label: 'Cash Flow', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'investments', label: 'Investments', icon: <Briefcase className="w-4 h-4" /> },
    {
      id: 'transactions',
      label: 'Transactions',
      icon: <ListOrdered className="w-4 h-4" />,
      badge: reviewCount > 0 ? reviewCount : undefined,
    },
    { id: 'budgets', label: 'Budgets', icon: <PieChart className="w-4 h-4" /> },
    { id: 'accounts', label: 'Accounts', icon: <CreditCard className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const isEmptyOwner = Boolean(isOwner && liveAccounts.length === 0 && liveTransactions.length === 0);

  return (
    <div className="min-h-screen flex flex-col md:flex-row surface-bg text-fg">
      {/* Desktop Sidebar (Collapsible) */}
      <aside
        className={`hidden md:flex md:flex-col md:sticky md:top-0 md:h-screen md:overflow-y-auto shrink-0 surface-sidebar border-r border-theme justify-between transition-[width] duration-200 ${
          sidebarCollapsed ? 'md:w-[72px] p-2.5' : 'md:w-60 p-4'
        }`}
      >
        <div className={sidebarCollapsed ? 'space-y-4' : 'space-y-6'}>
          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                title="Expand sidebar"
                aria-label="Expand sidebar"
                className="w-9 h-9 rounded-lg flex items-center justify-center brand-gradient font-bold text-sm cursor-pointer hover:opacity-95 transition"
              >
                S
              </button>
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                title="Expand sidebar"
                aria-label="Expand sidebar"
                className="p-1.5 rounded-lg text-muted hover:text-fg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer transition"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="px-1 flex items-center justify-between gap-1">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center brand-gradient font-bold text-sm shrink-0">
                  S
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-sm leading-tight">Sampat</div>
                  <div className="text-xs text-muted truncate">
                    {isOwner
                      ? workspaceCtx.workspaceName || 'Personal Wealth'
                      : role === 'editor'
                        ? 'Shared · Editor'
                        : 'Shared · Read-only'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  onClick={() => setShowAlertsModal(true)}
                  title={unreadAlertCount > 0 ? `${unreadAlertCount} unread alerts` : 'Alerts'}
                  className="relative p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {unreadAlertCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[var(--error)] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {unreadAlertCount > 9 ? '9+' : unreadAlertCount}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setLightTheme((v) => !v)}
                  title="Toggle light/dark theme"
                  className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
                >
                  {lightTheme ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={toggleSidebarCollapsed}
                  title="Collapse sidebar"
                  aria-label="Collapse sidebar"
                  className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  title={
                    sidebarCollapsed
                      ? item.badge !== undefined
                        ? `${item.label} (${item.badge})`
                        : item.label
                      : undefined
                  }
                  aria-label={item.label}
                  className={`relative w-full flex items-center rounded-lg text-sm transition cursor-pointer ${
                    sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'gap-2.5 px-3 py-2'
                  } ${active ? 'soft-primary font-semibold' : 'text-muted hover:text-fg'}`}
                >
                  {item.icon}
                  {!sidebarCollapsed && <span>{item.label}</span>}
                  {item.badge !== undefined &&
                    (sidebarCollapsed ? (
                      <span className="absolute top-1 right-1.5 min-w-[15px] h-3.5 px-1 rounded-full bg-[var(--warning)] text-black text-[9px] font-bold flex items-center justify-center tabular-nums">
                        {item.badge > 9 ? '9+' : item.badge}
                      </span>
                    ) : (
                      <span className="ml-auto text-xs px-1.5 py-0.5 rounded-full soft-warning tabular-nums">
                        {item.badge}
                      </span>
                    ))}
                </button>
              );
            })}
          </nav>

          {!sidebarCollapsed && (
            <div className="pt-4 border-t border-theme px-2 space-y-2">
              <div className="text-xs font-medium text-muted">Net Worth</div>
              <div className="text-lg font-bold tabular-nums">
                {formatCents(wealth.netWorthCents, false)}
              </div>
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Assets</span>
                <span className="tabular-nums text-fg">
                  {formatCents(wealth.assetsCents, false)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs text-muted">
                <span>Liabilities</span>
                <span className="tabular-nums text-fg">
                  {formatCents(wealth.liabilitiesCents, false)}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-2 pt-4 border-t border-theme">
          <button
            onClick={() => setShowAssistantDrawer(true)}
            title="Ask Sampat AI"
            aria-label="Ask Sampat AI"
            className={`w-full flex items-center rounded-xl text-xs font-semibold brand-gradient hover:opacity-95 cursor-pointer transition shadow-sm ${
              sidebarCollapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              {!sidebarCollapsed && 'Ask Sampat AI'}
            </span>
            {!sidebarCollapsed && <span className="text-[10px] opacity-85 font-medium">Beta</span>}
          </button>

          <button
            onClick={() => setSummaryModal({ open: true, tab: 'preview' })}
            title="Monthly Summaries"
            aria-label="Monthly Summaries"
            className={`w-full flex items-center rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer ${
              sidebarCollapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <Mail className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
              {!sidebarCollapsed && 'Monthly Summaries'}
            </span>
          </button>

          {isOwner && (
            <button
              onClick={() => setShowShareModal(true)}
              title="Shared Access"
              aria-label="Shared Access"
              className={`relative w-full flex items-center rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer ${
                sidebarCollapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <Users className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
                {!sidebarCollapsed && 'Shared Access'}
              </span>
              {!sidebarCollapsed && sharedMembers.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full soft-primary tabular-nums">
                  {sharedMembers.length}
                </span>
              )}
            </button>
          )}

          {canEdit && (
            <button
              disabled={syncing}
              onClick={() => handleSync()}
              title={syncing ? 'Refreshing...' : 'Refresh All Accounts'}
              aria-label="Refresh All Accounts"
              className={`w-full flex items-center justify-center rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 disabled:opacity-50 cursor-pointer ${
                sidebarCollapsed ? 'p-2.5' : 'gap-2 px-3 py-2'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncing ? 'animate-spin' : ''}`} />
              {!sidebarCollapsed && (
                <span>{syncing ? 'Refreshing...' : 'Refresh All Accounts'}</span>
              )}
            </button>
          )}

          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-1 pt-1">
              <button
                onClick={() => setShowAlertsModal(true)}
                title={unreadAlertCount > 0 ? `${unreadAlertCount} unread alerts` : 'Alerts'}
                aria-label="Alerts"
                className="relative p-2 rounded-lg text-muted hover:text-fg cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {unreadAlertCount > 0 && (
                  <span className="absolute top-0.5 right-0.5 min-w-[15px] h-3.5 px-1 rounded-full bg-[var(--error)] text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                    {unreadAlertCount > 9 ? '9+' : unreadAlertCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setLightTheme((v) => !v)}
                title="Toggle light/dark theme"
                aria-label="Toggle theme"
                className="p-2 rounded-lg text-muted hover:text-fg cursor-pointer"
              >
                {lightTheme ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
              </button>
              <button
                onClick={() => (isDemoMode ? handleExitDemo() : signOutUser())}
                title={isDemoMode ? 'Exit Demo & Sign In' : 'Sign out'}
                aria-label={isDemoMode ? 'Exit Demo & Sign In' : 'Sign out'}
                className="p-2 rounded-lg text-muted hover:text-fg cursor-pointer"
              >
                {isDemoMode ? <LogIn className="w-4 h-4" /> : <LogOut className="w-4 h-4" />}
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between px-1 pt-1">
              <div className="min-w-0">
                <div className="text-xs font-medium truncate">
                  {activeDisplayName || 'Authorized User'}
                </div>
                <div className="text-xs text-muted truncate">{activeEmail}</div>
              </div>
              <button
                onClick={() => (isDemoMode ? handleExitDemo() : signOutUser())}
                title={isDemoMode ? 'Exit Demo & Sign In' : 'Sign out'}
                className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer shrink-0"
              >
                {isDemoMode ? <LogIn className="w-3.5 h-3.5" /> : <LogOut className="w-3.5 h-3.5" />}
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Top Nav */}
      <header className="md:hidden sticky top-0 z-20 surface-sidebar border-b border-theme">
        <div className="flex items-center justify-between px-4 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center brand-gradient font-bold text-xs shrink-0">
              S
            </div>
            <div className="min-w-0 leading-tight">
              <div className="font-semibold text-sm">Sampat</div>
              {workspaceCtx.workspaceName && workspaceCtx.workspaceName !== 'Personal Wealth' && (
                <div className="text-[10px] text-muted truncate max-w-[140px]">
                  {workspaceCtx.workspaceName}
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setShowAssistantDrawer(true)}
              title="Ask Sampat AI"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg brand-gradient text-xs font-semibold cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI</span>
            </button>
            <button
              onClick={() => setShowAlertsModal(true)}
              className="relative p-1.5 rounded-lg text-muted cursor-pointer"
              aria-label="Open alerts"
            >
              <Bell className="w-4 h-4" />
              {unreadAlertCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-3.5 px-1 rounded-full bg-[var(--error)] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {unreadAlertCount > 9 ? '9+' : unreadAlertCount}
                </span>
              )}
            </button>
            {isOwner && (
              <button
                onClick={() => setShowShareModal(true)}
                className="text-xs px-2.5 py-1.5 rounded-lg border border-theme surface-card inline-flex items-center gap-1 cursor-pointer"
              >
                <Users className="w-3.5 h-3.5" />
                Share
              </button>
            )}
            <button
              onClick={() => setLightTheme((v) => !v)}
              className="p-1.5 rounded-lg text-muted cursor-pointer"
              aria-label="Toggle theme"
            >
              {lightTheme ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
            {canEdit && (
              <button
                onClick={() => handleSync()}
                disabled={syncing}
                title="Refresh all connected accounts"
                className="text-xs px-2.5 py-1.5 rounded-lg border border-theme surface-card flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Refreshing' : 'Refresh'}
              </button>
            )}
            <button
              onClick={() => (isDemoMode ? handleExitDemo() : signOutUser())}
              title={isDemoMode ? 'Exit Demo & Sign In' : 'Sign out'}
              className="p-1.5 rounded-lg text-muted cursor-pointer"
            >
              {isDemoMode ? <LogIn className="w-4 h-4" /> : <LogOut className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <nav className="flex items-center gap-1 px-3 pb-2 overflow-x-auto whitespace-nowrap">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 cursor-pointer ${
                  active ? 'soft-primary font-semibold' : 'text-muted'
                }`}
              >
                {item.label}
                {item.badge !== undefined && (
                  <span className="text-xs px-1.5 rounded-full soft-warning tabular-nums">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main
        className={`flex-1 min-w-0 p-4 sm:p-6 pb-20 w-full mx-auto space-y-5 transition-[max-width] duration-200 ${
          sidebarCollapsed ? 'max-w-[1440px]' : 'max-w-7xl'
        }`}
      >
        {/* Interactive Demo Mode Banner */}
        {isDemoMode && (
          <div className="surface-card border border-[var(--primary)]/55 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <span className="px-2 py-0.5 rounded-full brand-gradient text-[11px] font-semibold shrink-0">
                Interactive Demo
              </span>
              <span className="text-muted leading-snug">
                Exploring sample household data — try editing categories, pairing transfers, Sankey
                cash flow, budgets, rules, <strong className="text-fg">Ctrl+Z</strong> undo, and{' '}
                <strong className="text-fg">Ask Sampat AI</strong>. Edits stay in your browser and
                reset on refresh.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleResetDemo}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-theme surface-bg text-fg hover:border-[var(--primary)] font-medium cursor-pointer transition"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[var(--primary)]" />
                Reset Demo
              </button>
              <button
                type="button"
                onClick={handleExitDemo}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 font-semibold cursor-pointer transition"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            </div>
          </div>
        )}

        {/* Shared Member Notice */}
        {!isOwner && (
          <div className="surface-card border rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>
              Viewing{' '}
              {workspaceCtx.workspaceName && workspaceCtx.workspaceName !== 'Shared Household' ? (
                <>
                  <strong className="text-fg">{workspaceCtx.workspaceName}</strong> shared by{' '}
                </>
              ) : (
                'shared household workspace owned by '
              )}
              <strong className="text-fg">{workspaceCtx.ownerEmail}</strong> (
              {role === 'editor' ? 'Editor access' : 'Read-only access'}).
            </span>
          </div>
        )}

        {/* Status Toast Banner */}
        {statusBanner && (
          <div className="px-3.5 py-2.5 rounded-xl soft-success border border-[var(--success)] text-xs font-medium flex flex-wrap items-center justify-between gap-2">
            <span>{statusBanner.message}</span>
            <div className="flex items-center gap-2 shrink-0">
              {statusBanner.showUndo && undoStack.canUndo && (
                <button
                  type="button"
                  disabled={undoStack.busy}
                  onClick={() => undoStack.undo()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--card)] border border-theme text-fg hover:border-[var(--primary)] cursor-pointer disabled:opacity-50"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  Undo
                </button>
              )}
              {statusBanner.showRedo && undoStack.canRedo && (
                <button
                  type="button"
                  disabled={undoStack.busy}
                  onClick={() => undoStack.redo()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--card)] border border-theme text-fg hover:border-[var(--primary)] cursor-pointer disabled:opacity-50"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  Redo
                </button>
              )}
            </div>
          </div>
        )}

        {/* First-Time Empty State for Owner */}
        {isEmptyOwner && (
          <div className="surface-card border rounded-2xl p-6 text-center space-y-4">
            <div className="space-y-1">
              <h2 className="text-lg font-bold">
                Welcome to Sampat, {activeDisplayName.split(' ')[0] || 'there'}
              </h2>
              <p className="text-xs text-muted max-w-md mx-auto">
                Your private workspace is empty and ready.{' '}
                {plaidStatus && !plaidStatus.configured
                  ? 'Set up your own free Plaid API keys to sync live banks, add manual accounts, or load a sample portfolio.'
                  : 'Link your banks, add manual accounts, or load a sample portfolio to test inline editing, budgets, and rules.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {plaidStatus && !plaidStatus.configured ? (
                <button
                  onClick={() => {
                    setActiveTab('settings');
                    setTimeout(() => {
                      document.getElementById('settings-plaid-api')?.scrollIntoView({ behavior: 'smooth' });
                    }, 80);
                  }}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
                >
                  Set Up Plaid API (2 Steps)
                </button>
              ) : (
                <button
                  onClick={() => setActiveTab('accounts')}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
                >
                  Connect Bank or Add Manual Account
                </button>
              )}
              <button
                onClick={async () => {
                  if (isDemoMode) {
                    handleResetDemo();
                    return;
                  }
                  await seedSamplePortfolio(workspaceOwnerId);
                  flashStatus('Loaded sample portfolio into your workspace.');
                }}
                className="px-4 py-2 rounded-lg text-xs font-medium border border-theme surface-bg hover:opacity-90 cursor-pointer"
              >
                Load Sample Portfolio
              </button>
            </div>
          </div>
        )}

        {/* One-Time 24-Month Transaction History Upgrade Banner (Owner-only) */}
        {isOwner &&
          !isDemoMode &&
          !dismissed24MoBanner &&
          (() => {
            const legacyConns = (plaidStatus?.connections || []).filter((conn) => {
              if ((conn.historyDaysRequested || 90) >= 730) return false;
              return liveAccounts.some((a) => a.connectionId === conn.id);
            });
            if (legacyConns.length === 0) return null;
            return (
              <div className="surface-card border border-[var(--primary)]/45 rounded-2xl p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-semibold text-sm text-fg">
                      <RefreshCw className="w-4 h-4 text-[var(--primary)] shrink-0" />
                      Upgrade to 24-Month Transaction History
                    </div>
                    <p className="text-muted">
                      Your existing bank links were created with Plaid&apos;s 90-day default.
                      Re-link once <strong>per bank</strong> (not per account) to pull up to{' '}
                      <strong>24 months</strong> of history — existing accounts, categories, and
                      edits are preserved automatically.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDismissed24MoBanner(true);
                      try {
                        localStorage.setItem('sampat_dismiss_24mo_banner', 'true');
                      } catch {
                        // Ignore storage errors
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg text-muted hover:text-fg border border-theme surface-bg cursor-pointer shrink-0"
                  >
                    Dismiss
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {legacyConns.map((conn) => {
                    const connAccounts = liveAccounts.filter((a) => a.connectionId === conn.id);
                    const allInvestments =
                      connAccounts.length > 0 &&
                      connAccounts.every((a) => a.group === 'Investments');
                    const isBusy = upgradingConnectionId === conn.id;
                    return (
                      <div
                        key={conn.id}
                        className="inline-flex items-center gap-2.5 pl-3 pr-1.5 py-1.5 rounded-xl border border-theme surface-bg"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-fg">{conn.institutionName}</span>
                          <span className="text-muted ml-1.5">
                            ({connAccounts.length}{' '}
                            {connAccounts.length === 1 ? 'account' : 'accounts'})
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(upgradingConnectionId)}
                          onClick={() =>
                            handleConnectPlaid(
                              undefined,
                              allInvestments ? 'investments' : 'all',
                              conn.id
                            )
                          }
                          className="px-2.5 py-1 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {isBusy ? 'Re-linking...' : 'Re-link'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

        {activeTab === 'cashflow' && (
          <CashFlowView
            accounts={liveAccounts}
            transactions={liveTransactions}
            categories={categories}
            monthKey={monthKey}
            onDrillDownCategory={(slug, txType) => {
              setCategoryFilter(slug);
              setQuickFilter(txType || 'all');
              setActiveTab('transactions');
            }}
          />
        )}

        {activeTab === 'investments' && (
          <InvestmentsView
            accounts={liveAccounts}
            holdings={liveHoldings}
            snapshots={liveSnapshots}
            transactions={liveTransactions}
            canEdit={canEdit}
            syncing={syncing}
            onSyncAccounts={canEdit ? () => handleSync() : undefined}
            onGoToAccounts={() => setActiveTab('accounts')}
            onUpdateHoldingSource={canEdit ? handleUpdateHoldingSource : undefined}
          />
        )}

        {activeTab === 'overview' && (
          <OverviewView
            accounts={liveAccounts}
            transactions={liveTransactions}
            categories={categories}
            budget={currentBudget}
            snapshots={liveSnapshots}
            monthKey={monthKey}
            canEdit={canEdit}
            onUpdateTxCategory={handleUpdateTxCategory}
            onMarkReviewed={handleMarkReviewed}
            onOpenNeedsReview={() => {
              setQuickFilter('needs_review');
              setCategoryFilter('all');
              setActiveTab('transactions');
            }}
            onOpenBudgets={() => setActiveTab('budgets')}
            onOpenCategories={openCategoriesModal}
            onOpenMonthlySummary={(tab = 'preview') => setSummaryModal({ open: true, tab })}
            onSaveHistoricalSnapshot={async (input) => {
              const ownerUid = requireEditAccess();
              if (!ownerUid) return;
              if (isDemoMode) {
                const assetsCents = Math.round(input.assetsDollars * 100);
                const liabCents = Math.round(input.liabilitiesDollars * 100);
                const nwCents = assetsCents - liabCents;
                const snap: NetWorthSnapshot = {
                  id: `${DEMO_OWNER_ID}_${input.date}`,
                  ownerId: DEMO_OWNER_ID,
                  date: input.date,
                  netWorthCents: nwCents,
                  assetsCents,
                  liabilitiesCents: liabCents,
                  cashCents: 0,
                  investmentsCents: assetsCents,
                  manualCents: 0,
                  creditCents: 0,
                  loansCents: liabCents,
                  updatedAt: new Date().toISOString(),
                };
                setLiveSnapshots((prev) => {
                  const filtered = prev.filter((s) => s.date !== input.date);
                  return [...filtered, snap].sort((a, b) => a.date.localeCompare(b.date));
                });
                flashStatus(`Saved net worth snapshot for ${input.date}.`);
                return;
              }
              await saveHistoricalSnapshot(ownerUid, input);
              flashStatus(`Saved net worth snapshot for ${input.date}.`);
            }}
            onDeleteHistoricalSnapshot={async (snapshotId) => {
              if (!requireEditAccess()) return;
              if (isDemoMode) {
                setLiveSnapshots((prev) => prev.filter((s) => s.id !== snapshotId));
                flashStatus('Removed historical snapshot.');
                return;
              }
              await deleteHistoricalSnapshot(snapshotId);
              flashStatus('Removed historical snapshot.');
            }}
          />
        )}

        {activeTab === 'transactions' && (
          <TransactionsView
            accounts={liveAccounts}
            transactions={liveTransactions}
            categories={categories}
            rules={liveRules}
            quickFilter={quickFilter}
            categoryFilter={categoryFilter}
            canEdit={canEdit}
            onChangeQuickFilter={setQuickFilter}
            onChangeCategoryFilter={setCategoryFilter}
            onUpdateTxType={handleUpdateTxType}
            onUpdateTxCategory={handleUpdateTxCategory}
            onUpdateTxMeta={handleUpdateTxMeta}
            onMarkReviewed={handleMarkReviewed}
            onDeleteTx={handleDeleteTx}
            onBulkUpdate={handleBulkUpdate}
            onPairTransfers={handlePairTransfers}
            onUnpairTransfer={handleUnpairTransfer}
            onSplitTx={handleSplitTx}
            onAddManualTx={handleAddManualTx}
            onImportCsv={handleImportCsv}
            onOpenRules={() => setRulesModal({ open: true, draft: null })}
            onCleanupOrphans={async () => {
              if (!isOwner) {
                flashStatus('Only the workspace owner can clean up bank connections.');
                return;
              }
              if (isDemoMode) {
                const validIds = new Set(liveAccounts.map((a) => a.id));
                const orphans = liveTransactions.filter((t) => !validIds.has(t.accountId));
                if (orphans.length > 0) {
                  setLiveTransactions((prev) => prev.filter((t) => validIds.has(t.accountId)));
                }
                flashStatus(
                  `Cleaned up ${orphans.length} orphaned transaction${orphans.length === 1 ? '' : 's'}.`
                );
                return;
              }
              const headers = await getAuthHeaders();
              const resp = await fetch('/api/data/cleanup-orphans', { method: 'POST', headers });
              if (resp.ok) {
                const data = await resp.json();
                await refreshPlaidStatus();
                flashStatus(
                  `Cleaned up ${data.deletedTransactions} orphaned transaction${
                    data.deletedTransactions === 1 ? '' : 's'
                  }${
                    data.deletedConnections
                      ? ` and ${data.deletedConnections} disconnected bank link${
                          data.deletedConnections === 1 ? '' : 's'
                        }`
                      : ''
                  }.`
                );
              } else {
                flashStatus('Failed to clean up orphaned transactions.');
              }
            }}
            onOpenCategories={openCategoriesModal}
          />
        )}

        {activeTab === 'budgets' && (
          <BudgetsView
            monthKey={monthKey}
            onChangeMonthKey={setMonthKey}
            transactions={liveTransactions}
            categories={categories}
            budget={currentBudget}
            canEdit={canEdit}
            onUpdateBudgetTarget={async (slug, targetCents) => {
              const ownerUid = requireEditAccess();
              if (!ownerUid) return;
              const prevTargets = currentBudget?.targets || DEFAULT_BUDGET_TARGETS_CENTS;
              const prevCents = prevTargets[slug] ?? 0;
              const budgetSnapshot = currentBudget;
              const mk = monthKey;
              const catName = categoryMap.get(slug)?.name || slug;
              if (isDemoMode) {
                const setLocalTarget = (cents: number) => {
                  const nowIso = new Date().toISOString();
                  setLiveBudgets((prev) => {
                    const idx = prev.findIndex((b) => b.monthKey === mk);
                    if (idx >= 0) {
                      const copy = [...prev];
                      copy[idx] = {
                        ...copy[idx],
                        targets: { ...copy[idx].targets, [slug]: cents },
                        updatedAt: nowIso,
                      };
                      return copy;
                    }
                    return [
                      ...prev,
                      {
                        id: `${DEMO_OWNER_ID}_${mk}`,
                        ownerId: DEMO_OWNER_ID,
                        monthKey: mk,
                        targets: { ...prevTargets, [slug]: cents },
                        updatedAt: nowIso,
                      },
                    ];
                  });
                };
                setLocalTarget(targetCents);
                undoStack.push({
                  label: `Update "${catName}" budget`,
                  undo: async () => setLocalTarget(prevCents),
                  redo: async () => setLocalTarget(targetCents),
                });
                flashStatus('Budget target saved.', { showUndo: true });
                return;
              }
              await saveBudgetTarget(ownerUid, mk, budgetSnapshot, slug, targetCents);
              undoStack.push({
                label: `Update "${catName}" budget`,
                undo: async () => {
                  await saveBudgetTarget(ownerUid, mk, budgetSnapshot, slug, prevCents);
                },
                redo: async () => {
                  await saveBudgetTarget(ownerUid, mk, budgetSnapshot, slug, targetCents);
                },
              });
              flashStatus('Budget target saved.', { showUndo: true });
            }}
            onOpenCategories={openCategoriesModal}
            onInspectCategory={(slug) => {
              setQuickFilter('all');
              setCategoryFilter(slug);
              setActiveTab('transactions');
            }}
          />
        )}

        {activeTab === 'accounts' && (
          <AccountsView
            accounts={liveAccounts}
            plaidStatus={plaidStatus}
            isSignedIn={Boolean(isDemoMode || user)}
            canManageBanks={isOwner}
            canEdit={canEdit}
            syncing={syncing}
            onSyncAccounts={handleSync}
            onOpenShareModal={isOwner ? () => setShowShareModal(true) : undefined}
            onOpenPlaidSetup={
              isOwner
                ? () => {
                    setActiveTab('settings');
                    setTimeout(() => {
                      document.getElementById('settings-plaid-api')?.scrollIntoView({ behavior: 'smooth' });
                    }, 80);
                  }
                : undefined
            }
            onConnectPlaid={handleConnectPlaid}
            onAddManualAccount={async (input) => {
              const ownerUid = requireEditAccess();
              if (!ownerUid) return;
              if (isDemoMode) {
                const nowIso = new Date().toISOString();
                const isLiab = input.group === 'Credit Cards' || input.group === 'Loans';
                const newAcc: Account = {
                  id: `${DEMO_OWNER_ID}_acc_manual_${Date.now()}`,
                  ownerId: DEMO_OWNER_ID,
                  name: input.name.trim(),
                  institution: input.institution.trim() || 'Manual Account',
                  mask: '----',
                  group: input.group,
                  accountClass: isLiab ? 'liability' : 'asset',
                  balanceCents: Math.round(Math.abs(input.balanceDollars) * 100),
                  source: 'manual',
                  status: 'manual',
                  includeInNetWorth: true,
                  lastSyncedAt: nowIso,
                  updatedAt: nowIso,
                };
                const nextAccounts = [...liveAccounts, newAcc];
                setLiveAccounts(nextAccounts);
                syncLocalTodaySnapshot(nextAccounts);
                flashStatus(`Added "${newAcc.name}".`);
                return;
              }
              await ensureDefaultCategories(ownerUid, liveCategories);
              await addManualAccount(ownerUid, input, liveAccounts);
              flashStatus(`Added "${input.name}".`);
            }}
            onUpdateManualBalance={async (accId, dollars) => {
              const ownerUid = requireEditAccess();
              if (!ownerUid) return;
              const targetAcc = liveAccounts.find((a) => a.id === accId);
              const prevDollars = targetAcc ? targetAcc.balanceCents / 100 : undefined;
              const accountsSnapshot = [...liveAccounts];
              if (isDemoMode) {
                const applyLocalBal = (valDollars: number) => {
                  const cents = Math.round(Math.abs(valDollars) * 100);
                  const nowIso = new Date().toISOString();
                  const nextAccounts = accountsSnapshot.map((a) =>
                    a.id === accId ? { ...a, balanceCents: cents, updatedAt: nowIso } : a
                  );
                  setLiveAccounts(nextAccounts);
                  syncLocalTodaySnapshot(nextAccounts);
                };
                applyLocalBal(dollars);
                if (targetAcc && prevDollars !== undefined) {
                  undoStack.push({
                    label: `Update "${targetAcc.name}" balance`,
                    undo: async () => applyLocalBal(prevDollars),
                    redo: async () => applyLocalBal(dollars),
                  });
                }
                flashStatus('Updated account balance and Net Worth.', {
                  showUndo: Boolean(targetAcc),
                });
                return;
              }
              await updateAccountBalance(ownerUid, accId, dollars, accountsSnapshot);
              if (targetAcc && prevDollars !== undefined) {
                undoStack.push({
                  label: `Update "${targetAcc.name}" balance`,
                  undo: async () => {
                    await updateAccountBalance(ownerUid, accId, prevDollars, accountsSnapshot);
                  },
                  redo: async () => {
                    await updateAccountBalance(ownerUid, accId, dollars, accountsSnapshot);
                  },
                });
              }
              flashStatus('Updated account balance and Net Worth.', {
                showUndo: Boolean(targetAcc),
              });
            }}
            onDeleteAccount={async (accId) => {
              if (!isOwner) {
                flashStatus('Only the workspace owner can remove accounts.');
                return;
              }
              if (isDemoMode) {
                const deletedTxCount = liveTransactions.filter((t) => t.accountId === accId).length;
                const nextAccounts = liveAccounts.filter((a) => a.id !== accId);
                setLiveAccounts(nextAccounts);
                setLiveTransactions((prev) => prev.filter((t) => t.accountId !== accId));
                syncLocalTodaySnapshot(nextAccounts);
                flashStatus(
                  `Removed account and ${deletedTxCount} associated transaction${
                    deletedTxCount === 1 ? '' : 's'
                  }.`
                );
                return;
              }
              const headers = await getAuthHeaders();
              const resp = await fetch(`/api/accounts/${encodeURIComponent(accId)}`, {
                method: 'DELETE',
                headers,
              });
              if (resp.ok) {
                const data = await resp.json();
                await refreshPlaidStatus();
                flashStatus(
                  `Removed account and ${data.deletedTransactions || 0} associated transaction${
                    data.deletedTransactions === 1 ? '' : 's'
                  }.`
                );
              } else {
                await deleteAccount(accId);
                flashStatus('Account removed.');
              }
            }}
            onExportBackup={handleExportBackup}
            onLoadSampleData={async () => {
              if (!isOwner) return;
              if (isDemoMode) {
                handleResetDemo();
                return;
              }
              await seedSamplePortfolio(workspaceOwnerId);
              flashStatus('Loaded sample portfolio.');
            }}
            onClearAllData={async () => {
              if (!isOwner) return;
              if (isDemoMode) {
                setLiveAccounts([]);
                setLiveTransactions([]);
                setLiveBudgets([]);
                setLiveRules([]);
                setLiveSnapshots([]);
                undoStack.clear();
                flashStatus('Cleared demo data (click Reset Demo anytime to restore sample data).');
                return;
              }
              const headers = await getAuthHeaders();
              const resp = await fetch('/api/data/clear', { method: 'POST', headers });
              if (!resp.ok) {
                await clearUserCollections(workspaceOwnerId);
              }
              await refreshPlaidStatus();
              flashStatus(
                'Cleared all accounts, bank links, transactions, budgets, rules, and snapshots.'
              );
            }}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsView
            userEmail={activeEmail}
            userDisplayName={activeDisplayName}
            role={role}
            isPlatformAdmin={Boolean(!isDemoMode && workspaceCtx.isPlatformAdmin)}
            plaidConfigured={plaidStatus ? Boolean(plaidStatus.configured) : true}
            workspaceName={workspaceCtx.workspaceName || 'Personal Wealth'}
            ownerEmail={workspaceCtx.ownerEmail || activeEmail}
            sharedMemberCount={sharedMembers.length}
            lightTheme={lightTheme}
            unreadAlertCount={unreadAlertCount}
            checkingAlerts={checkingAlerts}
            onToggleTheme={() => setLightTheme((v) => !v)}
            onRenameWorkspace={isOwner ? handleRenameWorkspace : undefined}
            onOpenShareModal={isOwner ? () => setShowShareModal(true) : undefined}
            onOpenCategories={() => openCategoriesModal('list')}
            onOpenSummaryPreview={() => setSummaryModal({ open: true, tab: 'preview' })}
            onOpenAlertsModal={() => setShowAlertsModal(true)}
            onCheckAlertsNow={handleCheckAlertsNow}
            onGoToAccounts={() => setActiveTab('accounts')}
            onPlaidConfigChanged={refreshPlaidStatus}
            onExportBackup={handleExportBackup}
            onStatusMessage={flashStatus}
            demoMode={isDemoMode}
            demoSummarySettings={demoBundle?.monthlySummarySettings}
            demoAlertSettings={demoBundle?.alertSettings}
            demoPlaidConfig={demoBundle?.plaidConfigStatus}
          />
        )}
      </main>

      {/* Auto-Categorization Rule Toast */}
      {rulePrompt && (() => {
        const direction =
          rulePrompt.amountCents < 0 ? 'outflow' : rulePrompt.amountCents > 0 ? 'inflow' : 'any';
        const strictCount = liveTransactions.filter((t) =>
          matchesRule(
            {
              pattern: rulePrompt.merchant,
              matchType: 'exact',
              accountId: rulePrompt.accountId,
              direction,
            },
            t
          )
        ).length;
        return (
          <div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-3xl">
            <div className="surface-card border border-[var(--primary)] shadow-2xl rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs overflow-hidden">
              <div className="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
                <span className="text-muted shrink-0">Rule:</span>
                <strong
                  title={rulePrompt.merchant}
                  className="truncate max-w-[220px] sm:max-w-[300px] text-fg"
                >
                  {rulePrompt.merchant}
                </strong>
                <span className="text-muted shrink-0">→</span>
                <span className="font-semibold truncate text-fg">{rulePrompt.categoryName}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                <button
                  onClick={handleCreateRuleFromPrompt}
                  className="px-3 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer whitespace-nowrap"
                >
                  Create Rule ({strictCount})
                </button>
                {undoStack.canUndo && (
                  <button
                    disabled={undoStack.busy}
                    onClick={() => undoStack.undo()}
                    title="Undo this change (Ctrl+Z)"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Undo
                  </button>
                )}
                <button
                  onClick={() => setRulePrompt(null)}
                  className="px-2 py-1 text-muted hover:text-fg cursor-pointer whitespace-nowrap"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bottom-Right Floating Account Badge & Quick Menu */}
      <div className="fixed bottom-4 right-4 z-30 flex flex-col items-end gap-2">
        {showAccountMenu && (
          <div className="surface-card border border-theme rounded-2xl shadow-2xl w-64 p-3.5 space-y-3 text-xs">
            <div className="flex items-center gap-2.5 pb-2.5 border-b border-theme">
              {activePhotoURL && !avatarFailed ? (
                <img
                  src={activePhotoURL}
                  alt={activeDisplayName || activeEmail || 'Account'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="w-9 h-9 rounded-full object-cover border border-theme shrink-0"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-semibold text-xs flex items-center justify-center shrink-0">
                  {getInitials(activeDisplayName, activeEmail)}
                </div>
              )}
              <div className="min-w-0">
                <div className="font-semibold text-fg truncate">
                  {activeDisplayName || activeEmail?.split('@')[0] || 'Account'}
                </div>
                <div className="text-muted truncate">{activeEmail}</div>
                <span className="inline-block mt-1 px-2 py-0.5 rounded-full soft-primary text-[11px] font-medium">
                  {isDemoMode
                    ? 'Interactive Demo'
                    : isOwner
                      ? 'Workspace Owner'
                      : role === 'editor'
                        ? 'Shared Editor'
                        : 'Read-only Viewer'}
                </span>
              </div>
            </div>

            <div className="space-y-1">
              <button
                onClick={() => {
                  setShowAccountMenu(false);
                  setShowAlertsModal(true);
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <Bell className="w-3.5 h-3.5 text-[var(--primary)]" />
                  Alerts
                </span>
                {unreadAlertCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full soft-error text-[11px] font-semibold tabular-nums">
                    {unreadAlertCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => {
                  setShowAccountMenu(false);
                  setActiveTab('settings');
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-[var(--primary)]" />
                <span>Settings</span>
              </button>
              <button
                onClick={() => {
                  setShowAccountMenu(false);
                  setSummaryModal({ open: true, tab: 'preview' });
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5 text-[var(--primary)]" />
                <span>Monthly Summary</span>
              </button>
              {canEdit && (
                <button
                  disabled={syncing}
                  onClick={() => {
                    setShowAccountMenu(false);
                    handleSync();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[var(--primary)] ${syncing ? 'animate-spin' : ''}`}
                  />
                  <span>{syncing ? 'Refreshing Accounts...' : 'Refresh All Accounts'}</span>
                </button>
              )}
              {isOwner && (
                <button
                  onClick={() => {
                    setShowAccountMenu(false);
                    setShowShareModal(true);
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-3.5 h-3.5 text-[var(--primary)]" />
                    Shared Access
                  </span>
                  {sharedMembers.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full soft-primary tabular-nums">
                      {sharedMembers.length}
                    </span>
                  )}
                </button>
              )}
              <button
                onClick={() => setLightTheme((v) => !v)}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
              >
                {lightTheme ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                <span>{lightTheme ? 'Switch to Dark Mode' : 'Switch to Light Mode'}</span>
              </button>
              {isDemoMode ? (
                <>
                  <button
                    onClick={() => {
                      setShowAccountMenu(false);
                      handleResetDemo();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[var(--primary)]" />
                    <span>Reset Sample Data</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowAccountMenu(false);
                      handleExitDemo();
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[var(--primary)] font-medium hover:bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Exit Demo &amp; Sign In</span>
                  </button>
                </>
              ) : (
                <button
                  onClick={() => {
                    setShowAccountMenu(false);
                    signOutUser();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[var(--error)] hover:bg-[color-mix(in_srgb,var(--error)_10%,transparent)] cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              )}
            </div>
          </div>
        )}

        <button
          onClick={() => setShowAccountMenu((v) => !v)}
          className="surface-card border border-theme hover:border-[var(--primary)] shadow-lg rounded-full pl-1.5 pr-3.5 py-1.5 flex items-center gap-2.5 cursor-pointer transition"
          title={isDemoMode ? 'Interactive Demo Mode' : `Signed in as ${activeEmail}`}
        >
          {activePhotoURL && !avatarFailed ? (
            <img
              src={activePhotoURL}
              alt={activeDisplayName || activeEmail || 'Account'}
              referrerPolicy="no-referrer"
              onError={() => setAvatarFailed(true)}
              className="w-7 h-7 rounded-full object-cover border border-theme shrink-0"
            />
          ) : (
            <div className="w-7 h-7 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-semibold text-xs flex items-center justify-center shrink-0">
              {getInitials(activeDisplayName, activeEmail)}
            </div>
          )}
          <div className="text-left leading-tight">
            <div className="text-xs font-semibold text-fg max-w-[140px] truncate">
              {activeDisplayName || activeEmail?.split('@')[0] || 'Account'}
            </div>
            <div className="text-[11px] text-muted">
              {isDemoMode ? 'Demo' : isOwner ? 'Owner' : role === 'editor' ? 'Editor' : 'Viewer'}
            </div>
          </div>
        </button>
      </div>

      {/* Alerts Center Modal */}
      <AlertsModal
        open={showAlertsModal}
        alerts={alerts}
        unreadCount={unreadAlertCount}
        checking={checkingAlerts}
        onClose={() => setShowAlertsModal(false)}
        onCheckNow={handleCheckAlertsNow}
        onMarkAllRead={handleMarkAllAlertsRead}
        onMarkRead={handleMarkAlertRead}
        onDismiss={handleDismissAlert}
        onNavigateAlert={handleNavigateAlert}
        onOpenAlertSettings={() => {
          setActiveTab('settings');
          setTimeout(() => {
            document.getElementById('settings-alerts')?.scrollIntoView({ behavior: 'smooth' });
          }, 80);
        }}
      />

      {/* Monthly Wealth Summary Modal */}
      <MonthlySummaryModal
        open={summaryModal.open}
        initialTab={summaryModal.tab}
        onClose={() => setSummaryModal((prev) => ({ ...prev, open: false }))}
        onOpenSettings={() => setActiveTab('settings')}
        onStatusMessage={flashStatus}
        demoMode={isDemoMode}
        demoSettings={demoBundle?.monthlySummarySettings}
        onComputeDemoSummary={
          isDemoMode
            ? (mk) =>
                computeDemoMonthlySummary(
                  mk,
                  liveAccounts,
                  liveTransactions,
                  categories,
                  liveBudgets,
                  liveSnapshots
                )
            : undefined
        }
      />

      {/* Auto-Categorization Rules Modal */}
      <RulesModal
        open={rulesModal.open}
        initialDraft={rulesModal.draft}
        accounts={liveAccounts}
        categories={categories}
        transactions={liveTransactions}
        rules={liveRules}
        canEdit={canEdit}
        onClose={() => setRulesModal({ open: false, draft: null })}
        onSaveRule={handleSaveRule}
        onDeleteRule={async (ruleId) => {
          if (!requireEditAccess()) return;
          const deleted = liveRules.find((r) => r.id === ruleId);
          if (isDemoMode) {
            setLiveRules((prev) => prev.filter((r) => r.id !== ruleId));
            if (deleted) {
              const snapshot = { ...deleted };
              undoStack.push({
                label: `Delete rule "${snapshot.pattern}"`,
                undo: async () => {
                  setLiveRules((prev) => [snapshot, ...prev]);
                },
                redo: async () => {
                  setLiveRules((prev) => prev.filter((r) => r.id !== snapshot.id));
                },
              });
              flashStatus(`Removed rule "${snapshot.pattern}".`, { showUndo: true });
            } else {
              flashStatus('Rule removed.');
            }
            return;
          }
          await deleteRule(ruleId);
          if (deleted) {
            const snapshot = { ...deleted };
            undoStack.push({
              label: `Delete rule "${snapshot.pattern}"`,
              undo: async () => {
                await restoreRule(snapshot);
              },
              redo: async () => {
                await deleteRule(snapshot.id);
              },
            });
            flashStatus(`Removed rule "${snapshot.pattern}".`, { showUndo: true });
          } else {
            flashStatus('Rule removed.');
          }
        }}
        onOpenCategories={openCategoriesModal}
      />

      {/* Categories Manager Modal */}
      <CategoriesModal
        open={categoriesModal.open}
        initialMode={categoriesModal.mode}
        initialEditCategory={categoriesModal.editCategory}
        categories={categories}
        transactions={liveTransactions}
        canEdit={canEdit}
        onClose={() =>
          setCategoriesModal((prev) => ({
            ...prev,
            open: false,
            editCategory: null,
            onCreated: undefined,
          }))
        }
        onCreateCategory={handleCreateCategory}
        onUpdateCategory={handleUpdateCategory}
        onDeleteCategory={handleDeleteCategory}
        onCategoryCreated={categoriesModal.onCreated}
      />

      {/* Ask Sampat AI Assistant Drawer (Owner + Shared Household Members) */}
      <AskSampatDrawer
        open={showAssistantDrawer}
        workspaceName={workspaceCtx.workspaceName || 'Personal Wealth'}
        onClose={() => setShowAssistantDrawer(false)}
        demoResponder={
          isDemoMode
            ? (q) =>
                runDemoAssistant(q, {
                  accounts: liveAccounts,
                  holdings: liveHoldings,
                  transactions: liveTransactions,
                  categories,
                  budgets: liveBudgets,
                  snapshots: liveSnapshots,
                })
            : undefined
        }
      />

      {/* Owner Shared Access Modal */}
      {isOwner && (
        <ShareModal
          open={showShareModal}
          onClose={() => setShowShareModal(false)}
          ownerEmail={workspaceCtx.ownerEmail || activeEmail}
          members={sharedMembers}
          onSaveMembers={handleSaveSharedMembers}
        />
      )}
    </div>
  );
}

export default App;
