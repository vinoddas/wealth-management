import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Landmark,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { computeWealthSummary, formatCents } from '../data/defaults';
import { useEscapeKey } from '../hooks/useEscapeKey';
import type { Account, AccountGroup, PlaidStatusResponse } from '../types';

interface AccountsViewProps {
  accounts: Account[];
  plaidStatus: PlaidStatusResponse | null;
  isSignedIn: boolean;
  canManageBanks?: boolean;
  canEdit?: boolean;
  syncing?: boolean;
  onSyncAccounts?: (connectionId?: string) => Promise<void>;
  onOpenShareModal?: () => void;
  onOpenPlaidSetup?: () => void;
  onConnectPlaid: (connectionId?: string, mode?: 'all' | 'investments') => Promise<void>;
  onAddManualAccount: (input: {
    name: string;
    institution: string;
    mask: string;
    group: AccountGroup;
    balanceDollars: number;
  }) => void;
  onUpdateManualBalance: (accountId: string, balanceDollars: number) => void;
  onDeleteAccount: (accountId: string) => void;
  onExportBackup: () => void;
  onLoadSampleData: () => void;
  onClearAllData: () => void;
}

const GROUP_ORDER: AccountGroup[] = [
  'Cash',
  'Investments',
  'Manual Assets',
  'Credit Cards',
  'Loans',
];

type AccountGrouping = 'institution' | 'type';

function formatRelativeSync(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export const AccountsView: React.FC<AccountsViewProps> = ({
  accounts,
  plaidStatus,
  isSignedIn,
  canManageBanks = true,
  canEdit = true,
  syncing = false,
  onSyncAccounts,
  onOpenShareModal,
  onOpenPlaidSetup,
  onConnectPlaid,
  onAddManualAccount,
  onUpdateManualBalance,
  onDeleteAccount,
  onExportBackup,
  onLoadSampleData,
  onClearAllData,
}) => {
  const [groupBy, setGroupBy] = useState<AccountGrouping>('institution');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showPlaidInfo, setShowPlaidInfo] = useState(false);
  const [connecting, setConnecting] = useState(false);

  useEscapeKey(showAddModal, () => setShowAddModal(false));
  useEscapeKey(showPlaidInfo, () => setShowPlaidInfo(false));

  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');
  const [mask, setMask] = useState('');
  const [group, setGroup] = useState<AccountGroup>('Cash');
  const [balance, setBalance] = useState('');

  const wealth = useMemo(() => computeWealthSummary(accounts), [accounts]);
  const reauthAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'needs_reauth'),
    [accounts]
  );

  const groupedSections = useMemo(() => {
    if (groupBy === 'type') {
      return GROUP_ORDER.map((grp) => {
        const items = accounts.filter((a) => a.group === grp);
        const netCents = items.reduce(
          (sum, a) => sum + (a.accountClass === 'liability' ? -a.balanceCents : a.balanceCents),
          0
        );
        return {
          key: grp,
          title: grp,
          badge: grp === 'Investments' ? 'Balance totals' : `${items.length} ${items.length === 1 ? 'account' : 'accounts'}`,
          items,
          netCents,
          connectionId: undefined as string | undefined,
        };
      }).filter((sec) => sec.items.length > 0);
    }

    const byInst = new Map<string, Account[]>();
    for (const acc of accounts) {
      const inst = (acc.institution || '').trim() || 'Other';
      const list = byInst.get(inst) || [];
      list.push(acc);
      byInst.set(inst, list);
    }

    const isManualInst = (title: string) => /^manual\b/i.test(title);

    return Array.from(byInst.entries())
      .map(([inst, items]) => {
        const sortedItems = [...items].sort((a, b) => {
          const groupDiff = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group);
          if (groupDiff !== 0) return groupDiff;
          return b.balanceCents - a.balanceCents;
        });
        const netCents = sortedItems.reduce(
          (sum, a) => sum + (a.accountClass === 'liability' ? -a.balanceCents : a.balanceCents),
          0
        );
        const grossCents = sortedItems.reduce((sum, a) => sum + a.balanceCents, 0);
        const connectionId = sortedItems.find((a) => a.connectionId)?.connectionId;
        return {
          key: inst,
          title: inst,
          badge: `${sortedItems.length} ${sortedItems.length === 1 ? 'account' : 'accounts'}`,
          items: sortedItems,
          netCents,
          grossCents,
          connectionId,
        };
      })
      .sort((a, b) => {
        const aMan = isManualInst(a.title) ? 1 : 0;
        const bMan = isManualInst(b.title) ? 1 : 0;
        if (aMan !== bMan) return aMan - bMan;
        if (b.grossCents !== a.grossCents) return b.grossCents - a.grossCents;
        return a.title.localeCompare(b.title);
      });
  }, [accounts, groupBy]);

  async function handlePlaidClick(connectionId?: string, mode: 'all' | 'investments' = 'all') {
    if (!plaidStatus?.configured) {
      if (onOpenPlaidSetup) {
        onOpenPlaidSetup();
      } else {
        setShowPlaidInfo(true);
      }
      return;
    }
    setConnecting(true);
    try {
      await onConnectPlaid(connectionId, mode);
    } finally {
      setConnecting(false);
    }
  }

  const latestSyncLabel = useMemo(() => {
    const timestamps = [
      ...(plaidStatus?.connections || []).map((c) => c.lastSyncedAt).filter(Boolean),
      ...accounts.map((a) => a.lastSyncedAt).filter(Boolean),
    ] as string[];
    if (timestamps.length === 0) return null;
    timestamps.sort();
    return formatRelativeSync(timestamps[timestamps.length - 1]);
  }, [plaidStatus?.connections, accounts]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Accounts</h1>
          <p className="text-xs text-muted">
            Link banks, credit cards, &amp; brokerages via Plaid, or track manual assets
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && onSyncAccounts && (
            <button
              disabled={syncing}
              onClick={() => onSyncAccounts()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:border-[var(--primary)] hover:opacity-95 disabled:opacity-50 cursor-pointer transition"
              title="Refresh balances and transactions across all connected accounts"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[var(--primary)] ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Refreshing...' : 'Refresh All'}
            </button>
          )}
          {onOpenShareModal && (
            <button
              onClick={onOpenShareModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-[var(--primary)]" />
              Shared Access
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-card hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Manual Account
            </button>
          )}
          {canManageBanks && (
            <>
              <button
                disabled={connecting}
                onClick={() => handlePlaidClick(undefined, 'investments')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--primary)] soft-primary hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Landmark className="w-3.5 h-3.5" />
                Connect Brokerage
              </button>
              <button
                disabled={connecting}
                onClick={() => handlePlaidClick(undefined, 'all')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Landmark className="w-3.5 h-3.5" />
                {connecting ? 'Opening Plaid...' : 'Connect Bank (Plaid)'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Owner-only BYOK Plaid Setup Callout (never shown to shared household members) */}
      {canManageBanks && plaidStatus && !plaidStatus.configured && onOpenPlaidSetup && (
        <div className="p-4 rounded-xl border border-[var(--primary)] soft-primary flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="font-semibold text-sm text-fg">
              Connect your own free Plaid API keys to sync live banks
            </div>
            <div className="text-muted">
              Set up your personal Plaid keys in 2 quick steps to use your own 10-bank free quota,
              or add Manual Accounts / CSV imports right away.
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenPlaidSetup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer shrink-0"
          >
            <Landmark className="w-3.5 h-3.5" />
            Set Up Plaid API
          </button>
        </div>
      )}

      {/* Plaid Re-Auth Alert */}
      {reauthAccounts.map((a) => (
        <div
          key={a.id}
          className="p-3.5 rounded-xl border border-[var(--error)] soft-error flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              <strong>{a.institution} needs re-authentication:</strong> Reconnect to resume syncing
              without duplicating transactions.
            </span>
          </div>
          {canManageBanks && (
            <button
              onClick={() => handlePlaidClick(a.connectionId)}
              className="px-3 py-1.5 rounded-lg bg-[var(--error)] text-white font-medium cursor-pointer shrink-0"
            >
              Reconnect {a.institution}
            </button>
          )}
        </div>
      ))}

      {/* Wealth Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Total Assets</div>
          <div className="text-xl font-bold tabular-nums text-[var(--success)] mt-1">
            {formatCents(wealth.assetsCents, false)}
          </div>
        </div>
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Total Liabilities</div>
          <div className="text-xl font-bold tabular-nums text-[var(--error)] mt-1">
            {formatCents(wealth.liabilitiesCents, false)}
          </div>
        </div>
        <div className="surface-card border rounded-xl p-4">
          <div className="text-xs text-muted">Net Worth</div>
          <div className="text-xl font-bold tabular-nums mt-1">
            {formatCents(wealth.netWorthCents, false)}
          </div>
        </div>
      </div>

      {/* Grouping Toggle */}
      {accounts.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-muted tabular-nums">
            {groupedSections.length}{' '}
            {groupBy === 'institution'
              ? groupedSections.length === 1
                ? 'institution'
                : 'institutions'
              : groupedSections.length === 1
                ? 'group'
                : 'groups'}{' '}
            · {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}
            {latestSyncLabel && ` · Last refreshed ${latestSyncLabel}`}
          </div>
          <div className="inline-flex items-center p-1 rounded-lg surface-card border border-theme">
            <button
              onClick={() => setGroupBy('institution')}
              className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                groupBy === 'institution'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  : 'text-muted hover:text-fg'
              }`}
            >
              By Institution
            </button>
            <button
              onClick={() => setGroupBy('type')}
              className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                groupBy === 'type'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                  : 'text-muted hover:text-fg'
              }`}
            >
              By Type
            </button>
          </div>
        </div>
      )}

      {/* Grouped Account Lists */}
      <div className="space-y-4">
        {groupedSections.map((sec) => (
          <div key={sec.key} className="surface-card border rounded-2xl overflow-hidden">
            <div className="px-4 py-3 surface-bg border-b border-theme flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold text-sm truncate">{sec.title}</span>
                <span className="text-xs px-2 py-0.5 rounded-full soft-muted shrink-0">
                  {sec.badge}
                </span>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                {canEdit && groupBy === 'institution' && sec.connectionId && onSyncAccounts && (
                  <button
                    disabled={syncing}
                    onClick={() => onSyncAccounts(sec.connectionId)}
                    className="p-1.5 rounded-md border border-theme surface-card text-muted hover:text-fg hover:border-[var(--primary)] cursor-pointer transition disabled:opacity-50"
                    title={`Refresh ${sec.title} accounts`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  </button>
                )}
                {canManageBanks && groupBy === 'institution' && sec.connectionId && (
                  <button
                    disabled={connecting}
                    onClick={() => handlePlaidClick(sec.connectionId)}
                    className="text-xs px-2.5 py-1 rounded-md border border-theme surface-card text-muted hover:text-fg hover:border-[var(--primary)] cursor-pointer transition disabled:opacity-50"
                    title="Add investment accounts or update permissions for this institution"
                  >
                    + Add / Manage Accounts
                  </button>
                )}
                <span
                  className={`font-semibold text-sm tabular-nums ${
                    sec.netCents < 0 ? 'text-[var(--error)]' : ''
                  }`}
                >
                  {formatCents(sec.netCents, false)}
                </span>
              </div>
            </div>
            <div className="divide-y divide-[var(--border)]">
              {sec.items.map((a) => {
                const isLiab = a.accountClass === 'liability';
                return (
                  <div
                    key={a.id}
                    className="p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-sm">{a.name}</span>
                        {a.mask && a.mask !== '----' && (
                          <span className="text-xs text-muted tabular-nums">••{a.mask}</span>
                        )}
                        {groupBy === 'institution' && (
                          <span
                            className={`text-xs px-2 py-0.5 rounded-full ${
                              isLiab ? 'soft-error' : 'soft-primary'
                            }`}
                          >
                            {a.group}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 text-xs text-muted">
                        {groupBy === 'type' && (
                          <>
                            <span>{a.institution}</span>
                            <span>·</span>
                          </>
                        )}
                        {a.status === 'healthy' && (
                          <span className="text-[var(--success)]">
                            ● Active ({a.source === 'plaid' ? 'Plaid' : 'Manual'})
                          </span>
                        )}
                        {a.status === 'needs_reauth' && (
                          <span className="text-[var(--error)]">● Needs Re-auth</span>
                        )}
                        {a.status === 'manual' && <span>Manual balance</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      {a.source === 'manual' && canEdit ? (
                        <input
                          type="number"
                          step="100"
                          defaultValue={Math.round(a.balanceCents / 100)}
                          key={`${a.id}-${a.balanceCents}`}
                          onBlur={(e) => {
                            const dollars = Math.max(0, Number(e.target.value) || 0);
                            if (Math.round(dollars * 100) !== a.balanceCents) {
                              onUpdateManualBalance(a.id, dollars);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                          className="input-theme w-28 rounded-lg px-2.5 py-1 text-right text-sm font-semibold tabular-nums"
                          title="Edit balance and press Enter to update Net Worth"
                        />
                      ) : (
                        <span
                          className={`text-base font-semibold tabular-nums ${
                            isLiab ? 'text-[var(--error)]' : ''
                          }`}
                        >
                          {isLiab ? '-' : ''}
                          {formatCents(a.balanceCents, false)}
                        </span>
                      )}
                      {canManageBanks && (
                        <button
                          onClick={() => onDeleteAccount(a.id)}
                          title="Remove account"
                          className="p-1.5 rounded-md text-muted hover:text-[var(--error)] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Data Tools & Export */}
      <div className="surface-card border rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs">
          <div className="font-semibold text-fg">Data &amp; Backup Tools</div>
          <div className="text-muted">
            Download a full JSON backup anytime{canManageBanks ? ', or manage sample data.' : '.'}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isSignedIn && (
            <>
              <button
                onClick={onExportBackup}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:opacity-90 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export JSON Backup
              </button>
              {canManageBanks && (
                <>
                  <button
                    onClick={onLoadSampleData}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium soft-primary hover:opacity-90 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Load Sample Portfolio
                  </button>
                  {accounts.length > 0 && (
                    <button
                      onClick={onClearAllData}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium soft-error hover:opacity-90 cursor-pointer"
                    >
                      Clear All Data
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Add Manual Account Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-md shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <h3 className="font-semibold text-base">Add Manual Account</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                onAddManualAccount({
                  name: name.trim(),
                  institution: institution.trim() || 'Manual Account',
                  mask: mask.trim() || '----',
                  group,
                  balanceDollars: Number(balance) || 0,
                });
                setName('');
                setInstitution('');
                setMask('');
                setBalance('');
                setShowAddModal(false);
              }}
              className="p-4 space-y-3 text-xs"
            >
              <div>
                <label className="text-muted block mb-1">Account Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Home Equity, Chase Checking, Car Value"
                  className="input-theme w-full rounded-lg px-3 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Account Group</label>
                  <select
                    value={group}
                    onChange={(e) => setGroup(e.target.value as AccountGroup)}
                    className="input-theme w-full rounded-lg px-2.5 py-1.5"
                  >
                    {GROUP_ORDER.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-muted block mb-1">Current Balance ($)</label>
                  <input
                    required
                    type="number"
                    step="0.01"
                    min="0"
                    value={balance}
                    onChange={(e) => setBalance(e.target.value)}
                    placeholder="12500"
                    className="input-theme w-full rounded-lg px-3 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-muted block mb-1">Institution (optional)</label>
                  <input
                    value={institution}
                    onChange={(e) => setInstitution(e.target.value)}
                    placeholder="e.g., Fidelity"
                    className="input-theme w-full rounded-lg px-3 py-1.5"
                  />
                </div>
                <div>
                  <label className="text-muted block mb-1">Last 4 Digits (optional)</label>
                  <input
                    maxLength={4}
                    value={mask}
                    onChange={(e) => setMask(e.target.value)}
                    placeholder="4821"
                    className="input-theme w-full rounded-lg px-3 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-theme cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
                >
                  Save Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Plaid Setup Instructions Modal (shown when Plaid keys aren't configured yet) */}
      {showPlaidInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
          onClick={() => setShowPlaidInfo(false)}
        >
          <div
            className="surface-card border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-theme flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-base">Connect Live Banks via Plaid</h3>
                <p className="text-xs text-muted">
                  Plaid server credentials are not configured yet
                </p>
              </div>
              <button
                onClick={() => setShowPlaidInfo(false)}
                className="text-muted hover:text-fg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs leading-relaxed">
              <p className="text-muted">
                The Plaid Link, cursor-based transaction sync, webhook receiver, and AES-256-GCM
                token encryption endpoints are already wired up. To activate live bank linking:
              </p>
              <ol className="list-decimal pl-5 space-y-1.5 text-fg">
                <li>
                  Create a free developer account at <strong>dashboard.plaid.com</strong> (start
                  with Sandbox, then enable the free Trial plan for up to 10 live bank connections).
                </li>
                <li>
                  Configure <code>PLAID_CLIENT_ID</code>, <code>PLAID_SECRET</code>,{' '}
                  <code>PLAID_ENV</code> (<code>sandbox</code> or <code>production</code>), and a
                  random <code>TOKEN_ENCRYPTION_KEY</code> for your deployment.
                </li>
                <li>
                  Set your Plaid webhook URL to <code>{window.location.origin}/api/plaid/webhook</code>.
                </li>
              </ol>
              <p className="text-muted">
                In the meantime, you can add manual accounts and import bank CSVs in the{' '}
                <strong>Transactions</strong> tab right away.
              </p>
            </div>
            <div className="p-4 border-t border-theme flex justify-end gap-2">
              <button
                onClick={() => {
                  setShowPlaidInfo(false);
                  setShowAddModal(true);
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] cursor-pointer"
              >
                Add Manual Account Instead
              </button>
              <button
                onClick={() => setShowPlaidInfo(false)}
                className="px-3 py-1.5 rounded-lg text-xs border border-theme cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
