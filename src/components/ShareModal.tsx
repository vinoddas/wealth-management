import React, { useState } from 'react';
import { Check, Copy, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useEscapeKey } from '../hooks/useEscapeKey';

export interface SharedMember {
  email: string;
  role: 'editor' | 'viewer';
}

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  ownerEmail: string;
  members: SharedMember[];
  onSaveMembers: (nextMembers: SharedMember[]) => Promise<void>;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  open,
  onClose,
  ownerEmail,
  members,
  onSaveMembers,
}) => {
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<'editor' | 'viewer'>('editor');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEscapeKey(open, onClose);

  if (!open) return null;

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = newEmail.trim().toLowerCase();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setError('Enter a valid Google email address.');
      return;
    }
    if (cleaned === ownerEmail.toLowerCase()) {
      setError('You already own this workspace.');
      return;
    }
    if (members.some((m) => m.email === cleaned)) {
      setError('That person already has access.');
      return;
    }
    if (members.length >= 10) {
      setError('Up to 10 shared members are supported.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSaveMembers([...members, { email: cleaned, role: newRole }]);
      setNewEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to grant access.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRoleChange(email: string, role: 'editor' | 'viewer') {
    setError(null);
    setSaving(true);
    try {
      await onSaveMembers(members.map((m) => (m.email === email ? { ...m, role } : m)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove(email: string) {
    setError(null);
    setSaving(true);
    try {
      await onSaveMembers(members.filter((m) => m.email !== email));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke access.');
    } finally {
      setSaving(false);
    }
  }

  function copyLink() {
    navigator.clipboard?.writeText(window.location.origin);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        className="surface-card border rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-4 border-b border-theme flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[var(--primary)]" />
            <div>
              <h3 className="font-semibold text-base">Shared Access</h3>
              <p className="text-xs text-muted">
                Choose who can sign in with Google and see your live dashboard
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-muted hover:text-fg cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto text-xs">
          {/* Add Person Form */}
          <form onSubmit={handleAdd} className="space-y-2.5">
            <label className="text-muted block font-medium">
              Invite by Google Email Address
            </label>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="partner@gmail.com"
                className="input-theme flex-1 min-w-[180px] rounded-lg px-3 py-2 text-xs"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as 'editor' | 'viewer')}
                className="input-theme rounded-lg px-2.5 py-2 text-xs cursor-pointer"
              >
                <option value="editor">Editor (View &amp; Edit)</option>
                <option value="viewer">Viewer (Read-only)</option>
              </select>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            {error && (
              <div role="alert" className="text-[var(--error)]">
                {error}
              </div>
            )}
          </form>

          {/* Role Guide */}
          <div className="p-3 rounded-xl surface-bg border border-theme space-y-1 text-muted">
            <div>
              <strong className="text-fg">Editor:</strong> Sees the exact same net worth, accounts,
              budgets, and transactions, and can categorize transactions, add notes/splits, and edit
              budgets.
            </div>
            <div>
              <strong className="text-fg">Viewer:</strong> Read-only access to the live dashboard
              and ledger. Only you (the Owner) can connect/remove banks or manage shared access.
            </div>
          </div>

          {/* People With Access */}
          <div className="space-y-2">
            <div className="font-medium text-muted">People with access</div>
            <div className="divide-y divide-[var(--border)] border border-theme rounded-xl overflow-hidden surface-bg">
              {/* Owner Row */}
              <div className="p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-fg truncate">{ownerEmail}</div>
                  <div className="text-muted">Workspace Owner</div>
                </div>
                <span className="px-2.5 py-1 rounded-full soft-primary font-medium shrink-0">
                  Owner
                </span>
              </div>

              {members.length === 0 ? (
                <div className="p-4 text-center text-muted">
                  Only you have access right now. Add an email above to share your view.
                </div>
              ) : (
                members.map((m) => (
                  <div key={m.email} className="p-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-fg truncate">{m.email}</div>
                      <div className="text-muted">
                        {m.role === 'editor' ? 'Can view & edit transactions/budgets' : 'Read-only view'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <select
                        disabled={saving}
                        value={m.role}
                        onChange={(e) =>
                          handleRoleChange(m.email, e.target.value as 'editor' | 'viewer')
                        }
                        className="input-theme rounded-lg px-2 py-1 text-xs cursor-pointer"
                      >
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button
                        disabled={saving}
                        onClick={() => handleRemove(m.email)}
                        title="Revoke access"
                        className="p-1.5 rounded-md text-muted hover:text-[var(--error)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Share Link Box */}
          <div className="p-3 rounded-xl surface-bg border border-theme flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-muted">Shareable app link (requires Google Sign-In)</div>
              <div className="font-mono text-fg truncate">{window.location.origin}</div>
            </div>
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-theme surface-card hover:opacity-90 cursor-pointer shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[var(--success)]" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy Link'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
