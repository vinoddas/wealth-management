import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Mail,
  Moon,
  Pencil,
  Send,
  Sun,
  Tag,
  Users,
} from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import { formatMonthLabel, getCurrentMonthKey, shiftMonthKey } from '../data/defaults';
import type {
  AlertSettings,
  MonthlySummaryEmailSections,
  MonthlySummarySettings,
  PlaidConfigStatus,
  WorkspaceRole,
} from '../types';
import { AlertSettingsCard } from './AlertSettingsCard';
import { PlaidApiSetupCard } from './PlaidApiSetupCard';
import { AdminApprovedUsersCard } from './AdminApprovedUsersCard';

interface SettingsViewProps {
  userEmail: string;
  userDisplayName: string;
  role?: WorkspaceRole;
  isPlatformAdmin?: boolean;
  plaidConfigured?: boolean;
  workspaceName: string;
  ownerEmail: string;
  sharedMemberCount: number;
  lightTheme: boolean;
  unreadAlertCount: number;
  checkingAlerts: boolean;
  onToggleTheme: () => void;
  onRenameWorkspace?: (nextName: string) => Promise<void>;
  onOpenShareModal?: () => void;
  onOpenCategories: () => void;
  onOpenSummaryPreview: () => void;
  onOpenAlertsModal: () => void;
  onCheckAlertsNow: () => Promise<void>;
  onGoToAccounts?: () => void;
  onPlaidConfigChanged?: () => Promise<void> | void;
  onExportBackup: () => void;
  onStatusMessage?: (msg: string) => void;
  demoMode?: boolean;
  demoSummarySettings?: MonthlySummarySettings;
  demoAlertSettings?: AlertSettings;
  demoPlaidConfig?: PlaidConfigStatus;
}

function ordinalDay(day: number): string {
  if (day === 1) return '1st';
  if (day === 2) return '2nd';
  if (day === 3) return '3rd';
  return `${day}th`;
}

const SECTION_ITEMS: {
  key: keyof MonthlySummaryEmailSections;
  title: string;
  description: string;
  indent?: boolean;
  requires?: keyof MonthlySummaryEmailSections;
}[] = [
  {
    key: 'wealthGrowth',
    title: 'Net Worth & Wealth Growth',
    description: 'Ending net worth plus Month-over-Month, YTD, and Year-over-Year growth.',
  },
  {
    key: 'assetBreakdown',
    title: 'Cash, Investments & Liabilities Breakdown',
    description: 'Includes the Cash, Investments, and Liabilities totals line under Net Worth.',
    indent: true,
    requires: 'wealthGrowth',
  },
  {
    key: 'cashFlowGap',
    title: 'Income vs. Expense Gap',
    description: 'Monthly surplus or deficit, visual income vs. expense bars, and Savings Rate.',
  },
  {
    key: 'topCategories',
    title: 'Top 5 Spending Categories',
    description: 'Your 5 highest spending categories compared against monthly budget targets.',
  },
  {
    key: 'needsReview',
    title: 'Unreviewed Transactions Reminder',
    description: 'Shows how many transactions from that month still need review or categorization.',
  },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  userEmail,
  userDisplayName,
  role,
  isPlatformAdmin = false,
  plaidConfigured = true,
  workspaceName,
  ownerEmail,
  sharedMemberCount,
  lightTheme,
  unreadAlertCount,
  checkingAlerts,
  onToggleTheme,
  onRenameWorkspace,
  onOpenShareModal,
  onOpenCategories,
  onOpenSummaryPreview,
  onOpenAlertsModal,
  onCheckAlertsNow,
  onGoToAccounts,
  onPlaidConfigChanged,
  onExportBackup,
  onStatusMessage,
  demoMode = false,
  demoSummarySettings,
  demoAlertSettings,
  demoPlaidConfig,
}) => {
  const [settings, setSettings] = useState<MonthlySummarySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [nameInput, setNameInput] = useState(workspaceName);
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [testMonthKey, setTestMonthKey] = useState<string>(() =>
    shiftMonthKey(getCurrentMonthKey(), -1)
  );
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  useEffect(() => {
    setNameInput(workspaceName);
  }, [workspaceName]);

  const isOwner = role === 'owner';
  const currentMonthKey = getCurrentMonthKey();

  const loadSettings = useCallback(async () => {
    if (demoMode) {
      setSettings((prev) => prev || demoSummarySettings || null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/monthly-summary', { headers });
      if (resp.ok) {
        setSettings(await resp.json());
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, [demoMode, demoSummarySettings]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  async function savePatch(
    payload: {
      myEnabled?: boolean;
      mySections?: Partial<MonthlySummaryEmailSections>;
      sendDayOfMonth?: number;
    },
    successMsg: string
  ) {
    if (demoMode) {
      setSettings((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          ...(payload.myEnabled !== undefined ? { myEnabled: payload.myEnabled } : {}),
          ...(payload.sendDayOfMonth !== undefined
            ? { sendDayOfMonth: payload.sendDayOfMonth }
            : {}),
          mySections: payload.mySections
            ? { ...prev.mySections, ...payload.mySections }
            : prev.mySections,
        };
      });
      const msg = `${successMsg} (Demo — stays in browser)`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/monthly-summary', {
        method: 'PUT',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Could not save settings.' });
        return;
      }
      await loadSettings();
      setFeedback({ kind: 'success', text: successMsg });
      onStatusMessage?.(successMsg);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleSection(key: keyof MonthlySummaryEmailSections, checked: boolean) {
    if (!settings) return;
    const nextSections: MonthlySummaryEmailSections = {
      ...settings.mySections,
      [key]: checked,
    };
    if (
      !nextSections.wealthGrowth &&
      !nextSections.cashFlowGap &&
      !nextSections.topCategories &&
      !nextSections.needsReview
    ) {
      setFeedback({
        kind: 'error',
        text: 'Keep at least one summary section enabled for your email.',
      });
      return;
    }
    // Optimistically update UI before server confirm
    setSettings((prev) => (prev ? { ...prev, mySections: nextSections } : prev));
    await savePatch({ mySections: nextSections }, 'Updated your monthly email sections.');
  }

  async function handleSendTestEmail() {
    if (demoMode) {
      const msg = `Demo Mode: Simulated sending ${formatMonthLabel(testMonthKey)} summary email (no real email sent).`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
      return;
    }
    setSendingTest(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/summaries/monthly/send-test', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          monthKey: testMonthKey,
          sections: settings?.mySections,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Failed to send test email.' });
        return;
      }
      const msg = `Sent ${formatMonthLabel(testMonthKey)} summary email to ${data.sentTo}.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
    } finally {
      setSendingTest(false);
    }
  }

  const enabledSectionCount = settings
    ? SECTION_ITEMS.filter((item) => {
        if (item.requires && !settings.mySections[item.requires]) return false;
        return settings.mySections[item.key];
      }).length
    : 5;

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div>
        <h1 className="text-xl font-bold">Settings</h1>
        <p className="text-xs text-muted">
          Manage your monthly email summaries, smart alerts, appearance, household sharing, and
          workspace tools
        </p>
      </div>

      {feedback && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-medium ${
            feedback.kind === 'success'
              ? 'soft-success border-[var(--success)]'
              : 'soft-error border-[var(--error)]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Owner-only BYOK Plaid Setup promoted to top when not yet configured (NEVER shown to shared household members) */}
      {isOwner && !plaidConfigured && (
        <PlaidApiSetupCard
          onPlaidConfigChanged={onPlaidConfigChanged}
          onGoToAccounts={onGoToAccounts}
          onStatusMessage={onStatusMessage}
          demoMode={demoMode}
          demoConfig={demoPlaidConfig}
        />
      )}

      {/* ================================================================= */}
      {/* 1. EMAIL SUMMARIES (OPT-IN TOGGLE + CONTENT SUB-SETTINGS)         */}
      {/* ================================================================= */}
      <section className="surface-card border rounded-2xl overflow-hidden">
        <div className="p-5 border-b border-theme flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl soft-primary flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold leading-tight">Email Summaries</h2>
              <p className="text-xs text-muted">
                Configure monthly wealth digest emails for <strong className="text-fg">{userEmail}</strong>
              </p>
            </div>
          </div>

          <button
            onClick={onOpenSummaryPreview}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
          >
            <Eye className="w-3.5 h-3.5 text-[var(--primary)]" />
            Preview Monthly Summary
          </button>
        </div>

        <div className="p-5 space-y-5 text-xs">
          {loading && !settings ? (
            <div className="py-8 text-center text-muted">Loading email settings...</div>
          ) : settings ? (
            <>
              {/* Master Per-Member Opt-In Switch */}
              <div className="surface-bg border border-theme rounded-xl p-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="font-semibold text-sm text-fg">
                      Monthly Wealth Summary Emails
                    </div>
                    <p className="text-muted leading-relaxed">
                      Receive an automated monthly digest at{' '}
                      <strong className="text-fg">{settings.myEmail}</strong> on the{' '}
                      <strong className="text-fg">{ordinalDay(settings.sendDayOfMonth)}</strong> of
                      each month. Defaults to <strong>Off</strong> — each household member chooses
                      their own setting independently.
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.myEnabled}
                    disabled={saving}
                    onClick={() =>
                      savePatch(
                        { myEnabled: !settings.myEnabled },
                        !settings.myEnabled
                          ? `Monthly summary emails turned ON for ${settings.myEmail}.`
                          : `Monthly summary emails turned OFF for ${settings.myEmail}.`
                      )
                    }
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                      settings.myEnabled ? 'bg-[var(--success)]' : 'bg-[var(--border)]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                        settings.myEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-theme text-[11px] text-muted">
                  <span>
                    Status:{' '}
                    <strong className={settings.myEnabled ? 'text-[var(--success)]' : 'text-muted'}>
                      {settings.myEnabled ? 'Subscribed (ON)' : 'Off (no automated emails sent)'}
                    </strong>
                    {settings.emailConfigured
                      ? ` · Sender: ${settings.senderEmail}`
                      : ' · Gmail SMTP not configured yet'}
                  </span>
                  {settings.myLastSentMonthKey && (
                    <span>Last sent: {formatMonthLabel(settings.myLastSentMonthKey)}</span>
                  )}
                </div>
              </div>

              {/* Sub-Settings: Customize What's Included in Your Email */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-fg">What&apos;s Included in Your Email</h3>
                    <p className="text-muted">
                      Choose which sections appear in the monthly email sent to{' '}
                      <strong className="text-fg">{settings.myEmail}</strong>
                    </p>
                  </div>
                  <span className="px-2 py-0.5 rounded-full soft-primary text-[11px] font-medium tabular-nums">
                    {enabledSectionCount} of {SECTION_ITEMS.length} enabled
                  </span>
                </div>

                <div className="surface-bg border border-theme rounded-xl divide-y divide-[var(--border)] overflow-hidden">
                  {SECTION_ITEMS.map((item) => {
                    const parentDisabled = Boolean(
                      item.requires && !settings.mySections[item.requires]
                    );
                    const checked = !parentDisabled && Boolean(settings.mySections[item.key]);

                    return (
                      <label
                        key={item.key}
                        className={`flex items-start justify-between gap-4 p-3.5 transition ${
                          item.indent ? 'pl-8 bg-[color-mix(in_srgb,var(--fg)_2%,transparent)]' : ''
                        } ${
                          parentDisabled
                            ? 'opacity-45 cursor-not-allowed'
                            : 'hover:bg-[color-mix(in_srgb,var(--fg)_4%,transparent)] cursor-pointer'
                        }`}
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-medium text-fg">{item.title}</div>
                          <div className="text-muted">{item.description}</div>
                        </div>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={saving || parentDisabled}
                          onChange={(e) => handleToggleSection(item.key, e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[var(--primary)] rounded cursor-pointer shrink-0 disabled:cursor-not-allowed"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Test Send Bar (respects customized sections above!) */}
              <div className="surface-bg border border-theme rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-fg">Send Test Email</div>
                  <div className="text-muted">
                    Send a test email to <strong className="text-fg">{settings.myEmail}</strong>{' '}
                    using your selected sections above
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center rounded-lg surface-card border border-theme">
                    <button
                      type="button"
                      onClick={() => setTestMonthKey((mk) => shiftMonthKey(mk, -1))}
                      className="p-1.5 hover:opacity-80 cursor-pointer"
                      aria-label="Previous month"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2.5 text-xs font-semibold tabular-nums">
                      {formatMonthLabel(testMonthKey)}
                    </span>
                    <button
                      type="button"
                      disabled={testMonthKey >= currentMonthKey}
                      onClick={() => setTestMonthKey((mk) => shiftMonthKey(mk, 1))}
                      className="p-1.5 hover:opacity-80 disabled:opacity-40 cursor-pointer"
                      aria-label="Next month"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={sendingTest || !settings.emailConfigured}
                    onClick={handleSendTestEmail}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingTest ? 'Sending...' : 'Send Test Email'}
                  </button>
                </div>
              </div>

              {/* Owner-Only Schedule & Household Status */}
              {settings.isOwner && (
                <div className="surface-bg border border-theme rounded-xl p-4 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-sm text-fg">Monthly Delivery Schedule</div>
                      <div className="text-muted">
                        Shared schedule for opted-in members (waits past month-end for pending
                        charges to settle)
                      </div>
                    </div>
                    <select
                      aria-label="Send day of month"
                      disabled={saving}
                      value={settings.sendDayOfMonth}
                      onChange={(e) => {
                        const day = Number(e.target.value);
                        savePatch(
                          { sendDayOfMonth: day },
                          `Monthly summaries scheduled for the ${ordinalDay(day)} of each month.`
                        );
                      }}
                      className="input-theme rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    >
                      {[1, 2, 3, 4, 5].map((d) => (
                        <option key={d} value={d}>
                          {ordinalDay(d)} of each month (8:00 AM PT)
                        </option>
                      ))}
                    </select>
                  </div>

                  {settings.memberStatuses && settings.memberStatuses.length > 0 && (
                    <div className="pt-3 border-t border-theme space-y-2">
                      <div className="text-muted font-medium">
                        Household Member Email Preferences
                      </div>
                      <div className="divide-y divide-[var(--border)] border border-theme rounded-lg overflow-hidden surface-card">
                        {settings.memberStatuses.map((m) => (
                          <div
                            key={m.email}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-medium text-fg">{m.email}</span>
                              {m.isOwner && (
                                <span className="ml-1.5 text-[11px] text-muted">(Owner)</span>
                              )}
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                                m.enabled ? 'soft-success' : 'soft-muted'
                              }`}
                            >
                              {m.enabled ? 'Emails ON' : 'Emails OFF'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      </section>

      {/* ================================================================= */}
      {/* 2. SMART ALERTS (PER-MEMBER RULES, THRESHOLDS & EMAIL TOGGLES)    */}
      {/* ================================================================= */}
      <AlertSettingsCard
        userEmail={userEmail}
        unreadCount={unreadAlertCount}
        checkingAlerts={checkingAlerts}
        onOpenAlertsModal={onOpenAlertsModal}
        onCheckAlertsNow={onCheckAlertsNow}
        onStatusMessage={onStatusMessage}
        demoMode={demoMode}
        demoSettings={demoAlertSettings}
      />

      {/* ================================================================= */}
      {/* 3. PLAID API SETUP (OWNER-ONLY — NEVER SHOWN TO SHARED MEMBERS)   */}
      {/* ================================================================= */}
      {isOwner && plaidConfigured && (
        <PlaidApiSetupCard
          onPlaidConfigChanged={onPlaidConfigChanged}
          onGoToAccounts={onGoToAccounts}
          onStatusMessage={onStatusMessage}
          demoMode={demoMode}
          demoConfig={demoPlaidConfig}
        />
      )}

      {/* ================================================================= */}
      {/* 4. PLATFORM ADMIN: APPROVED INDEPENDENT USERS (ADMIN-ONLY)        */}
      {/* ================================================================= */}
      {isPlatformAdmin && <AdminApprovedUsersCard onStatusMessage={onStatusMessage} />}

      {/* ================================================================= */}
      {/* 5. WORKSPACE NAME, APPEARANCE, HOUSEHOLD ACCESS & TOOLS           */}
      {/* ================================================================= */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        {/* Workspace Name */}
        <section className="surface-card border rounded-2xl p-5 md:col-span-2 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-sm text-fg flex items-center gap-1.5">
              <Pencil className="w-3.5 h-3.5 text-[var(--primary)]" />
              Workspace Name
            </div>
            <div className="text-muted">
              {isOwner
                ? 'Shown in the sidebar and to anyone you share this household workspace with'
                : `Shared workspace name (managed by ${ownerEmail})`}
            </div>
          </div>

          {isOwner && onRenameWorkspace ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmed = nameInput.trim();
                if (!trimmed || trimmed === workspaceName) return;
                setSavingName(true);
                setFeedback(null);
                try {
                  await onRenameWorkspace(trimmed);
                  setNameSaved(true);
                  setTimeout(() => setNameSaved(false), 2000);
                } catch (err) {
                  setFeedback({
                    kind: 'error',
                    text: err instanceof Error ? err.message : 'Failed to rename workspace.',
                  });
                } finally {
                  setSavingName(false);
                }
              }}
              className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto"
            >
              <input
                type="text"
                required
                maxLength={60}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="e.g., Personal Wealth, Family Finances"
                className="input-theme flex-1 sm:w-64 rounded-lg px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={savingName || !nameInput.trim() || nameInput.trim() === workspaceName}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer shrink-0 transition"
              >
                {nameSaved ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Saved
                  </>
                ) : savingName ? (
                  'Saving...'
                ) : (
                  'Save Name'
                )}
              </button>
            </form>
          ) : (
            <span className="px-3 py-1.5 rounded-lg surface-bg border border-theme font-semibold text-fg shrink-0">
              {workspaceName}
            </span>
          )}
        </section>

        {/* Appearance */}
        <section className="surface-card border rounded-2xl p-5 flex items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="font-semibold text-sm text-fg">Appearance</div>
            <div className="text-muted">
              Currently using <strong>{lightTheme ? 'Light Mode' : 'Dark Mode'}</strong>
            </div>
          </div>
          <button
            onClick={onToggleTheme}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition shrink-0"
          >
            {lightTheme ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            {lightTheme ? 'Dark Mode' : 'Light Mode'}
          </button>
        </section>

        {/* Household & Shared Access */}
        <section className="surface-card border rounded-2xl p-5 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-sm text-fg">Household &amp; Shared Access</div>
            <div className="text-muted truncate">
              {isOwner
                ? sharedMemberCount > 0
                  ? `Shared with ${sharedMemberCount} household ${sharedMemberCount === 1 ? 'member' : 'members'}`
                  : 'Private workspace — invite family anytime'
                : `Owned by ${ownerEmail} (${role === 'editor' ? 'Editor' : 'Read-only'})`}
            </div>
          </div>
          {isOwner && onOpenShareModal ? (
            <button
              onClick={onOpenShareModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition shrink-0"
            >
              <Users className="w-3.5 h-3.5 text-[var(--primary)]" />
              Manage Access
            </button>
          ) : (
            <span className="px-2.5 py-1 rounded-full soft-primary font-medium capitalize shrink-0">
              {role || 'Member'}
            </span>
          )}
        </section>

        {/* Categories */}
        <section className="surface-card border rounded-2xl p-5 flex items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="font-semibold text-sm text-fg">Categories</div>
            <div className="text-muted">Add, rename, re-group, or recolor categories</div>
          </div>
          <button
            onClick={onOpenCategories}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition shrink-0"
          >
            <Tag className="w-3.5 h-3.5 text-[var(--primary)]" />
            Manage Categories
          </button>
        </section>

        {/* Account & Data Backup */}
        <section className="surface-card border rounded-2xl p-5 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-sm text-fg">Data &amp; Backup</div>
            <div className="text-muted truncate">
              Signed in as {userDisplayName || userEmail}
            </div>
          </div>
          <button
            onClick={onExportBackup}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
        </section>
      </div>
    </div>
  );
};
