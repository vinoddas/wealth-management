import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Shield,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import type { ApprovedUsersResponse } from '../types';

interface AdminApprovedUsersCardProps {
  onStatusMessage?: (msg: string) => void;
}

export const AdminApprovedUsersCard: React.FC<AdminApprovedUsersCardProps> = ({
  onStatusMessage,
}) => {
  const [data, setData] = useState<ApprovedUsersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const loadApproved = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/admin/approved-users', { headers });
      if (resp.ok) {
        setData(await resp.json());
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApproved();
  }, [loadApproved]);

  async function saveEmails(nextEmails: string[], successMsg: string) {
    setSaving(true);
    setError(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/admin/approved-users', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ emails: nextEmails }),
      });
      const resData = await resp.json();
      if (!resp.ok) {
        setError(resData.error || 'Could not update approved users.');
        return false;
      }
      setData(resData);
      onStatusMessage?.(successMsg);
      return true;
    } catch {
      setError('Network error while updating approved users.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    const cleaned = newEmail.trim().toLowerCase();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setError('Enter a valid Google email address.');
      return;
    }
    if (data.users.some((u) => u.email === cleaned)) {
      setError('That email is already approved.');
      return;
    }
    const existingNonAdmin = data.users.filter((u) => !u.isAdmin).map((u) => u.email);
    const ok = await saveEmails(
      [...existingNonAdmin, cleaned],
      `Approved ${cleaned} for their own independent Sampat workspace.`
    );
    if (ok) {
      setNewEmail('');
    }
  }

  async function handleRevoke(email: string) {
    if (!data) return;
    const remaining = data.users
      .filter((u) => !u.isAdmin && u.email !== email)
      .map((u) => u.email);
    await saveEmails(remaining, `Revoked independent workspace access for ${email}.`);
  }

  function handleCopyLink() {
    const url = data?.appUrl || window.location.origin;
    navigator.clipboard?.writeText(url);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  }

  const friendCount = data ? data.users.filter((u) => !u.isAdmin).length : 0;

  return (
    <section
      id="settings-admin-allowlist"
      className="surface-card border rounded-2xl overflow-hidden"
    >
      <div className="p-5 border-b border-theme flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl soft-primary flex items-center justify-center shrink-0">
            <Shield className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold leading-tight">
                Approved Users (Independent Workspaces)
              </h2>
              <span className="px-2 py-0.5 rounded-full soft-primary text-[11px] font-semibold">
                Admin Only
              </span>
            </div>
            <p className="text-xs text-muted mt-0.5">
              Invite friends to use Sampat with their own private workspace and their own Plaid API
              keys (never your data or your 10-bank quota)
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCopyLink}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition shrink-0"
        >
          {copiedUrl ? (
            <>
              <Check className="w-3.5 h-3.5 text-[var(--success)]" />
              Copied App Link
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-[var(--primary)]" />
              Copy App Link
            </>
          )}
        </button>
      </div>

      <div className="p-5 space-y-4 text-xs">
        {/* Difference note */}
        <div className="p-3 rounded-xl surface-bg border border-theme text-muted leading-relaxed">
          <strong className="text-fg">Independent Users vs. Shared Household:</strong> People added
          here get a <strong className="text-fg">brand-new empty workspace</strong> completely
          isolated from yours and must enter their own Plaid keys to link banks. To share{' '}
          <em>your</em> accounts with family, use <strong>Household &amp; Shared Access</strong>{' '}
          below instead — shared household members never see Plaid API setup.
        </div>

        {/* Add Approved User Form */}
        <form onSubmit={handleAdd} className="space-y-2">
          <label htmlFor="approved-user-email" className="text-muted font-medium block">
            Approve a Google Account for an Independent Workspace
          </label>
          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <input
              id="approved-user-email"
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="friend@gmail.com"
              className="input-theme flex-1 min-w-[200px] rounded-lg px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={saving || loading}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Approve User'}
            </button>
          </div>
          {error && (
            <div role="alert" className="text-[var(--error)] font-medium pt-0.5">
              {error}
            </div>
          )}
        </form>

        {/* Approved Users List */}
        {loading && !data ? (
          <div className="py-6 text-center text-muted">Loading approved users...</div>
        ) : data ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-muted font-medium">
              <span>Approved Workspace Owners ({data.users.length})</span>
              <span>
                {friendCount} independent {friendCount === 1 ? 'friend' : 'friends'}
              </span>
            </div>
            <div className="divide-y divide-[var(--border)] border border-theme rounded-xl overflow-hidden surface-bg">
              {data.users.map((u) => (
                <div
                  key={u.email}
                  className="p-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-fg truncate">{u.email}</span>
                      {u.isAdmin ? (
                        <span className="px-2 py-0.5 rounded-full soft-primary text-[11px] font-semibold">
                          Platform Admin
                        </span>
                      ) : u.status === 'active' ? (
                        <span className="px-2 py-0.5 rounded-full soft-success text-[11px] font-semibold">
                          Active Workspace
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full soft-muted text-[11px] font-medium">
                          Invited · Not signed in yet
                        </span>
                      )}
                    </div>
                    <div className="text-muted flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
                      <span className="inline-flex items-center gap-1">
                        <KeyRound className="w-3 h-3" />
                        {u.plaidSource === 'server_default'
                          ? `Your Server Plaid (${u.plaidEnv || 'production'})`
                          : u.plaidSource === 'byok'
                            ? `Own Plaid Keys (${u.plaidEnv || 'production'})`
                            : 'Plaid not configured yet'}
                      </span>
                      {u.status === 'active' && (
                        <>
                          <span>·</span>
                          <span>
                            {u.connectedBanksCount}{' '}
                            {u.connectedBanksCount === 1 ? 'bank' : 'banks'} linked
                          </span>
                        </>
                      )}
                      {u.sharedMembersCount > 0 && (
                        <>
                          <span>·</span>
                          <span>
                            {u.sharedMembersCount} household{' '}
                            {u.sharedMembersCount === 1 ? 'member' : 'members'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {!u.isAdmin && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleRevoke(u.email)}
                      title={`Revoke access for ${u.email}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-theme surface-card text-muted hover:text-[var(--error)] hover:border-[var(--error)] disabled:opacity-50 cursor-pointer shrink-0 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
};
