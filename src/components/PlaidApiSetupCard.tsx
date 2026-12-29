import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import type { PlaidConfigStatus } from '../types';

interface PlaidApiSetupCardProps {
  onPlaidConfigChanged?: () => Promise<void> | void;
  onGoToAccounts?: () => void;
  onStatusMessage?: (msg: string) => void;
  demoMode?: boolean;
  demoConfig?: PlaidConfigStatus;
}

export const PlaidApiSetupCard: React.FC<PlaidApiSetupCardProps> = ({
  onPlaidConfigChanged,
  onGoToAccounts,
  onStatusMessage,
  demoMode = false,
  demoConfig,
}) => {
  const [config, setConfig] = useState<PlaidConfigStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<1 | 2>(1);
  const [editing, setEditing] = useState(false);

  const [plaidEnv, setPlaidEnv] = useState<'production' | 'sandbox'>('production');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    if (demoMode) {
      setConfig((prev) => prev || demoConfig || null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/plaid-config', { headers });
      if (resp.ok) {
        const data: PlaidConfigStatus = await resp.json();
        setConfig(data);
        setPlaidEnv(data.env === 'sandbox' ? 'sandbox' : 'production');
        if (!data.configured) {
          setEditing(true);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, [demoMode, demoConfig]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  function handleCopyRedirectUri() {
    const uri = config?.redirectUri || window.location.origin;
    navigator.clipboard?.writeText(uri);
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 2000);
  }

  async function handleVerifyAndSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setWarning(null);

    if (demoMode) {
      setWarning(
        'Interactive Demo Mode: Plaid key verification is disabled here. Sign in and create your own workspace to connect live banks with your own Plaid keys.'
      );
      return;
    }

    const trimmedClientId = clientId.trim();
    const trimmedSecret = secret.trim();
    if (!trimmedClientId || !trimmedSecret) {
      setError('Enter both your Plaid Client ID and Plaid Secret.');
      return;
    }

    setVerifying(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/plaid-config', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          plaidEnv,
          plaidClientId: trimmedClientId,
          plaidSecret: trimmedSecret,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not verify Plaid credentials.');
        return;
      }
      setConfig(data);
      setClientId('');
      setSecret('');
      setShowSecret(false);
      setEditing(false);
      setConfirmRemove(false);
      if (data.redirectUriWarning) {
        setWarning(data.redirectUriWarning);
      }
      await onPlaidConfigChanged?.();
      onStatusMessage?.(
        `Plaid ${data.env === 'sandbox' ? 'Sandbox' : 'Production'} API keys verified and encrypted.`
      );
    } catch {
      setError('Network error while verifying Plaid credentials. Please try again.');
    } finally {
      setVerifying(false);
    }
  }

  async function handleRemoveKeys() {
    if (demoMode) {
      setConfirmRemove(false);
      setWarning('Interactive Demo Mode: Sample Plaid configuration cannot be removed.');
      return;
    }
    setRemoving(true);
    setError(null);
    setWarning(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/plaid-config', {
        method: 'DELETE',
        headers,
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Could not remove Plaid keys.');
        return;
      }
      setConfig(data);
      setConfirmRemove(false);
      setEditing(!data.configured);
      setStep(1);
      await onPlaidConfigChanged?.();
      onStatusMessage?.(
        data.source === 'server_default'
          ? 'Removed custom keys — reverted to server-managed Plaid credentials.'
          : 'Removed your stored Plaid API keys.'
      );
    } finally {
      setRemoving(false);
    }
  }

  const redirectUri = config?.redirectUri || window.location.origin;
  const isConnected = Boolean(config?.configured);
  const showWizard = !isConnected || editing;

  return (
    <section
      id="settings-plaid-api"
      className="surface-card border rounded-2xl overflow-hidden"
    >
      {/* Header */}
      <div className="p-5 border-b border-theme flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl soft-primary flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold leading-tight">Plaid API Setup</h2>
              {!loading && config && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    config.configured ? 'soft-success' : 'soft-warning'
                  }`}
                >
                  {config.source === 'server_default'
                    ? `Server Managed · ${config.env === 'sandbox' ? 'Sandbox' : 'Production'}`
                    : config.source === 'byok'
                      ? `Connected · ${config.env === 'sandbox' ? 'Sandbox' : 'Production'}`
                      : 'Setup Required for Live Banks'}
                </span>
              )}
            </div>
            <p className="text-xs text-muted mt-0.5">
              Connect your own free Plaid developer keys so your workspace uses your own 10-bank
              quota
            </p>
          </div>
        </div>

        {isConnected && !editing && (
          <div className="flex flex-wrap items-center gap-2">
            {onGoToAccounts && (
              <button
                type="button"
                onClick={onGoToAccounts}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Landmark className="w-3.5 h-3.5" />
                Connect Bank
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setWarning(null);
                setStep(2);
                setEditing(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--primary)]" />
              {config?.source === 'server_default' ? 'Use Custom Keys' : 'Update Keys'}
            </button>
          </div>
        )}
      </div>

      <div className="p-5 space-y-4 text-xs">
        {loading && !config ? (
          <div className="py-6 text-center text-muted">Loading Plaid API status...</div>
        ) : (
          <>
            {error && (
              <div
                role="alert"
                className="p-3.5 rounded-xl border border-[var(--error)] soft-error flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="leading-relaxed">{error}</div>
              </div>
            )}

            {warning && (
              <div className="p-3.5 rounded-xl border border-[var(--warning)] soft-warning flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="leading-relaxed">{warning}</div>
              </div>
            )}

            {/* Connected Summary View */}
            {isConnected && !showWizard && config && (
              <div className="surface-bg border border-theme rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0 mt-0.5" />
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold text-sm text-fg">
                        {config.source === 'server_default'
                          ? 'Your primary workspace is connected via server-managed Plaid keys'
                          : 'Your personal Plaid API keys are verified and active'}
                      </div>
                      <div className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>
                          Client ID:{' '}
                          <code className="text-fg font-mono">{config.maskedClientId}</code>
                        </span>
                        <span>·</span>
                        <span>
                          Environment:{' '}
                          <strong className="text-fg capitalize">{config.env}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          Linked institutions:{' '}
                          <strong className="text-fg">{config.connectedBanksCount}</strong>
                        </span>
                      </div>
                      {config.source === 'server_default' && (
                        <p className="text-muted pt-1 leading-relaxed">
                          Other approved independent users cannot access these server keys — they
                          must verify their own Plaid developer keys in their own workspaces.
                        </p>
                      )}
                      {config.source === 'byok' && !config.redirectUriConfigured && (
                        <p className="text-[var(--warning)] pt-1 leading-relaxed">
                          OAuth redirect URI not detected yet. For Chase, Bank of America, or
                          Capital One, add <code className="font-mono">{redirectUri}</code> under{' '}
                          <strong>Team Settings → API → Allowed redirect URIs</strong> in Plaid
                          Dashboard, then click <strong>Update Keys</strong> to re-verify.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {config.source === 'byok' && (
                  <div className="pt-3 border-t border-theme flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
                      <Lock className="w-3.5 h-3.5 text-[var(--success)]" />
                      Secret encrypted at rest with AES-256-GCM · never exposed to browsers
                    </span>

                    {!confirmRemove ? (
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(true)}
                        className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-[var(--error)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove Plaid Keys
                      </button>
                    ) : (
                      <div className="inline-flex items-center gap-2">
                        <span className="text-[11px] text-[var(--error)] font-medium">
                          Remove stored keys?
                        </span>
                        <button
                          type="button"
                          disabled={removing}
                          onClick={handleRemoveKeys}
                          className="px-2.5 py-1 rounded-md bg-[var(--error)] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          {removing ? 'Removing...' : 'Yes, Remove'}
                        </button>
                        <button
                          type="button"
                          disabled={removing}
                          onClick={() => setConfirmRemove(false)}
                          className="px-2 py-1 rounded-md border border-theme text-[11px] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 2-Step Onboarding / Key Update Wizard */}
            {showWizard && (
              <div className="space-y-4">
                {/* Stepper Pills */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center p-1 rounded-xl surface-bg border border-theme gap-1">
                    <button
                      type="button"
                      onClick={() => setStep(1)}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                        step === 1
                          ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                          : 'text-muted hover:text-fg'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-black/15 flex items-center justify-center text-[10px] font-bold">
                        1
                      </span>
                      Plaid Account &amp; Redirect URI
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                        step === 2
                          ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                          : 'text-muted hover:text-fg'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-black/15 flex items-center justify-center text-[10px] font-bold">
                        2
                      </span>
                      Enter &amp; Verify Keys
                    </button>
                  </div>

                  {isConnected && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(false);
                        setError(null);
                      }}
                      className="text-xs text-muted hover:text-fg cursor-pointer"
                    >
                      Cancel
                    </button>
                  )}
                </div>

                {/* STEP 1 */}
                {step === 1 && (
                  <div className="surface-bg border border-theme rounded-xl p-4 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-fg">
                          Step 1: Prepare your free Plaid developer account
                        </h3>
                        <p className="text-muted mt-0.5">
                          Plaid&apos;s free Limited Production tier gives your workspace up to{' '}
                          <strong className="text-fg">10 live bank connections</strong> at $0/mo.
                        </p>
                      </div>
                      <a
                        href="https://dashboard.plaid.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-theme surface-card hover:border-[var(--primary)] font-medium shrink-0"
                      >
                        Open Plaid Dashboard
                        <ExternalLink className="w-3.5 h-3.5 text-[var(--primary)]" />
                      </a>
                    </div>

                    <ol className="space-y-3">
                      <li className="flex items-start gap-3">
                        <span className="w-5 h-5 rounded-full soft-primary font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                          1
                        </span>
                        <div className="space-y-0.5">
                          <div className="font-semibold text-fg">
                            Create a Plaid account &amp; request Limited Production access
                          </div>
                          <p className="text-muted leading-relaxed">
                            Sign up at <strong>dashboard.plaid.com</strong>. You can test right
                            away with <strong>Sandbox</strong> keys, or request{' '}
                            <strong>Limited Production</strong> (usually approved in 1–2 days) for
                            real banks.
                          </p>
                        </div>
                      </li>

                      <li className="flex items-start gap-3">
                        <span className="w-5 h-5 rounded-full soft-primary font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                          2
                        </span>
                        <div className="space-y-1.5 flex-1 min-w-0">
                          <div className="font-semibold text-fg">
                            Add Sampat&apos;s Allowed Redirect URI (for OAuth banks)
                          </div>
                          <p className="text-muted leading-relaxed">
                            In Plaid Dashboard, go to{' '}
                            <strong className="text-fg">
                              Team Settings → API → Allowed redirect URIs
                            </strong>{' '}
                            and add this exact URL (required for Chase, Bank of America, and
                            Capital One):
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg surface-card border border-theme">
                            <code className="font-mono text-fg text-xs break-all">
                              {redirectUri}
                            </code>
                            <button
                              type="button"
                              onClick={handleCopyRedirectUri}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-theme surface-bg hover:border-[var(--primary)] font-medium cursor-pointer shrink-0"
                            >
                              {copiedUri ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  Copy Redirect URI
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </li>

                      <li className="flex items-start gap-3">
                        <span className="w-5 h-5 rounded-full soft-primary font-bold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                          3
                        </span>
                        <div className="space-y-0.5">
                          <div className="font-semibold text-fg">
                            Copy your Client ID &amp; Secret from Developers → Keys
                          </div>
                          <p className="text-muted leading-relaxed">
                            Copy your <code>client_id</code> and either your{' '}
                            <strong>Production</strong> secret (for real banks) or{' '}
                            <strong>Sandbox</strong> secret (for testing).
                          </p>
                        </div>
                      </li>
                    </ol>

                    <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-theme">
                      <span className="text-[11px] text-muted">
                        Prefer not to use Plaid? You can add Manual Accounts or import CSVs anytime.
                      </span>
                      <button
                        type="button"
                        onClick={() => setStep(2)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
                      >
                        I have my Plaid keys
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* STEP 2 */}
                {step === 2 && (
                  <form
                    onSubmit={handleVerifyAndSave}
                    className="surface-bg border border-theme rounded-xl p-4 space-y-4"
                  >
                    <div>
                      <h3 className="text-sm font-semibold text-fg">
                        Step 2: Enter, verify &amp; encrypt your Plaid credentials
                      </h3>
                      <p className="text-muted mt-0.5">
                        Sampat performs a live verification call with Plaid before encrypting and
                        saving your secret.
                      </p>
                    </div>

                    {/* Environment Toggle */}
                    <div className="space-y-1.5">
                      <label className="text-muted font-medium block">Plaid Environment</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setPlaidEnv('production')}
                          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                            plaidEnv === 'production'
                              ? 'border-[var(--primary)] soft-primary'
                              : 'border-theme surface-card hover:border-[var(--primary)]'
                          }`}
                        >
                          <div className="font-semibold text-fg">Production (Live Banks)</div>
                          <div className="text-[11px] text-muted mt-0.5">
                            Connect real bank, card &amp; brokerage accounts (10 free via Limited
                            Production)
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setPlaidEnv('sandbox')}
                          className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                            plaidEnv === 'sandbox'
                              ? 'border-[var(--primary)] soft-primary'
                              : 'border-theme surface-card hover:border-[var(--primary)]'
                          }`}
                        >
                          <div className="font-semibold text-fg">Sandbox (Test Mode)</div>
                          <div className="text-[11px] text-muted mt-0.5">
                            Test bank syncing immediately with Plaid&apos;s simulated institutions
                          </div>
                        </button>
                      </div>
                    </div>

                    {/* Client ID & Secret Inputs */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="plaid-client-id"
                          className="text-muted font-medium block mb-1"
                        >
                          Plaid Client ID
                        </label>
                        <input
                          id="plaid-client-id"
                          type="text"
                          required
                          autoComplete="off"
                          spellCheck={false}
                          value={clientId}
                          onChange={(e) => setClientId(e.target.value)}
                          placeholder="e.g., 6b21b0574749c3000f8ef9c2"
                          className="input-theme w-full rounded-lg px-3 py-2 font-mono text-xs"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="plaid-secret"
                          className="text-muted font-medium block mb-1"
                        >
                          Plaid {plaidEnv === 'production' ? 'Production' : 'Sandbox'} Secret
                        </label>
                        <div className="relative">
                          <input
                            id="plaid-secret"
                            type={showSecret ? 'text' : 'password'}
                            required
                            autoComplete="new-password"
                            spellCheck={false}
                            value={secret}
                            onChange={(e) => setSecret(e.target.value)}
                            placeholder={
                              plaidEnv === 'production'
                                ? 'Paste Production secret'
                                : 'Paste Sandbox secret'
                            }
                            className="input-theme w-full rounded-lg pl-3 pr-9 py-2 font-mono text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecret((v) => !v)}
                            title={showSecret ? 'Hide secret' : 'Show secret'}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-fg cursor-pointer"
                          >
                            {showSecret ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-theme">
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
                        <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />
                        Encrypted with AES-256-GCM on the server · isolated strictly to your
                        workspace
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setStep(1)}
                          className="px-3 py-2 rounded-lg border border-theme surface-card hover:opacity-90 cursor-pointer"
                        >
                          Back to Step 1
                        </button>
                        <button
                          type="submit"
                          disabled={verifying}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          {verifying ? 'Verifying with Plaid...' : 'Verify & Save Credentials'}
                        </button>
                      </div>
                    </div>
                  </form>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
