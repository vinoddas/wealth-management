import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Mail,
  Send,
  Settings2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import {
  formatCents,
  formatMonthLabel,
  formatSignedCents,
  getCurrentMonthKey,
  shiftMonthKey,
} from '../data/defaults';
import type { MonthlySummaryData, MonthlySummarySettings } from '../types';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface MonthlySummaryModalProps {
  open: boolean;
  initialTab?: 'preview' | 'settings';
  onClose: () => void;
  onOpenSettings?: () => void;
  onStatusMessage?: (msg: string) => void;
  demoMode?: boolean;
  demoSettings?: MonthlySummarySettings;
  onComputeDemoSummary?: (monthKey: string) => MonthlySummaryData;
}

function fmtSignedPct(val: number): string {
  return `${val >= 0 ? '+' : ''}${val.toFixed(1)}%`;
}

function ordinalDay(day: number): string {
  if (day === 1) return '1st';
  if (day === 2) return '2nd';
  if (day === 3) return '3rd';
  return `${day}th`;
}

export const MonthlySummaryModal: React.FC<MonthlySummaryModalProps> = ({
  open,
  initialTab = 'preview',
  onClose,
  onOpenSettings,
  onStatusMessage,
  demoMode = false,
  demoSettings,
  onComputeDemoSummary,
}) => {
  const [tab, setTab] = useState<'preview' | 'settings'>(initialTab);
  const [monthKey, setMonthKey] = useState<string>(() => shiftMonthKey(getCurrentMonthKey(), -1));
  const [summary, setSummary] = useState<MonthlySummaryData | null>(null);
  const [settings, setSettings] = useState<MonthlySummarySettings | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingPref, setSavingPref] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEscapeKey(open, onClose);

  const currentMonthKey = getCurrentMonthKey();

  const loadSettings = useCallback(async () => {
    if (demoMode) {
      setSettings((prev) => prev || demoSettings || null);
      setLoadingSettings(false);
      return;
    }
    setLoadingSettings(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/monthly-summary', { headers });
      if (resp.ok) {
        setSettings(await resp.json());
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingSettings(false);
    }
  }, [demoMode, demoSettings]);

  const loadSummary = useCallback(
    async (mk: string) => {
      if (demoMode) {
        if (onComputeDemoSummary) {
          setSummary(onComputeDemoSummary(mk));
        }
        setLoadingSummary(false);
        return;
      }
      setLoadingSummary(true);
      try {
        const headers = await getAuthHeaders();
        const resp = await fetch(`/api/summaries/monthly?month=${encodeURIComponent(mk)}`, {
          headers,
        });
        if (resp.ok) {
          setSummary(await resp.json());
        }
      } catch {
        // Non-fatal
      } finally {
        setLoadingSummary(false);
      }
    },
    [demoMode, onComputeDemoSummary]
  );

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setFeedback(null);
    loadSettings();
    loadSummary(monthKey);
  }, [open, initialTab, loadSettings, loadSummary, monthKey]);

  async function handleToggleMyEmail(nextEnabled: boolean) {
    if (demoMode) {
      setSettings((prev) => (prev ? { ...prev, myEnabled: nextEnabled } : prev));
      const msg = `Demo Mode: Monthly summary emails toggled ${nextEnabled ? 'ON' : 'OFF'} (local preview).`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
      return;
    }
    setSavingPref(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/monthly-summary', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ myEnabled: nextEnabled }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Could not update email preference.' });
        return;
      }
      await loadSettings();
      const msg = nextEnabled
        ? `Monthly summary emails turned ON for ${data.myEmail}.`
        : `Monthly summary emails turned OFF for ${data.myEmail}.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
    } finally {
      setSavingPref(false);
    }
  }

  async function handleChangeSendDay(nextDay: number) {
    if (demoMode) {
      setSettings((prev) => (prev ? { ...prev, sendDayOfMonth: nextDay } : prev));
      const msg = `Demo Mode: Schedule updated to the ${ordinalDay(nextDay)} of each month.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
      return;
    }
    setSavingPref(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/monthly-summary', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sendDayOfMonth: nextDay }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Could not update send schedule.' });
        return;
      }
      await loadSettings();
      const msg = `Monthly summaries scheduled for the ${ordinalDay(nextDay)} of each month.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
    } finally {
      setSavingPref(false);
    }
  }

  async function handleSendTestEmail() {
    if (demoMode) {
      const msg = `Demo Mode: Simulated sending ${formatMonthLabel(monthKey)} summary email (no real email sent).`;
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
        body: JSON.stringify({ monthKey }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({
          kind: 'error',
          text: data.error || 'Could not send test email.',
        });
        return;
      }
      const msg = `Sent ${formatMonthLabel(monthKey)} summary email to ${data.sentTo}.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
    } finally {
      setSendingTest(false);
    }
  }

  if (!open) return null;

  const isSurplus = (summary?.cashFlow.netGapCents ?? 0) >= 0;
  const maxCash = Math.max(
    summary?.cashFlow.incomeCents ?? 0,
    summary?.cashFlow.expenseCents ?? 0,
    1
  );
  const incomePctBar =
    summary && summary.cashFlow.incomeCents > 0
      ? Math.max(4, Math.round((summary.cashFlow.incomeCents / maxCash) * 100))
      : 0;
  const expensePctBar =
    summary && summary.cashFlow.expenseCents > 0
      ? Math.max(4, Math.round((summary.cashFlow.expenseCents / maxCash) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        className="surface-card border rounded-2xl w-full max-w-2xl max-h-[88vh] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-theme flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg soft-primary flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-base leading-tight">Monthly Wealth Summary</h3>
              <p className="text-xs text-muted truncate">
                Income vs. expense gap, wealth growth, &amp; top spending categories
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenSettings ? (
              <button
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
              >
                <Settings2 className="w-3.5 h-3.5 text-[var(--primary)]" />
                Email Settings
                {settings && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                      settings.myEnabled
                        ? 'bg-[var(--success)] text-white'
                        : 'bg-[var(--border)] text-muted'
                    }`}
                  >
                    {settings.myEnabled ? 'ON' : 'OFF'}
                  </span>
                )}
              </button>
            ) : (
              <div className="inline-flex items-center p-1 rounded-lg surface-bg border border-theme">
                <button
                  onClick={() => setTab('preview')}
                  className={`px-2.5 py-1 rounded-md text-xs cursor-pointer transition ${
                    tab === 'preview'
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                      : 'text-muted hover:text-fg font-medium'
                  }`}
                >
                  Summary
                </button>
                <button
                  onClick={() => setTab('settings')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs cursor-pointer transition ${
                    tab === 'settings'
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                      : 'text-muted hover:text-fg font-medium'
                  }`}
                >
                  <Settings2 className="w-3 h-3" />
                  Email Settings
                </button>
              </div>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
              aria-label="Close monthly summary"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`mx-4 mt-3 px-3.5 py-2 rounded-xl border text-xs font-medium shrink-0 ${
              feedback.kind === 'success'
                ? 'soft-success border-[var(--success)]'
                : 'soft-error border-[var(--error)]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'preview' ? (
            <>
              {/* Month Picker + Send Test Action */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-lg surface-bg border border-theme">
                  <button
                    onClick={() => setMonthKey((mk) => shiftMonthKey(mk, -1))}
                    className="p-1.5 hover:opacity-80 cursor-pointer"
                    aria-label="Previous month"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-3 text-xs font-semibold tabular-nums">
                    {formatMonthLabel(monthKey)}
                  </span>
                  <button
                    disabled={monthKey >= currentMonthKey}
                    onClick={() => setMonthKey((mk) => shiftMonthKey(mk, 1))}
                    className="p-1.5 hover:opacity-80 disabled:opacity-40 cursor-pointer"
                    aria-label="Next month"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                <button
                  disabled={sendingTest || loadingSummary}
                  onClick={handleSendTestEmail}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] disabled:opacity-50 cursor-pointer transition"
                  title="Send this month's summary to your email inbox"
                >
                  <Send className="w-3.5 h-3.5 text-[var(--primary)]" />
                  {sendingTest ? 'Sending...' : 'Send Test Email to Me'}
                </button>
              </div>

              {loadingSummary && !summary ? (
                <div className="py-12 text-center text-xs text-muted">Loading monthly summary...</div>
              ) : summary ? (
                <div className="space-y-4">
                  {/* 1. Net Worth & Wealth Growth */}
                  <div className="surface-bg border border-theme rounded-xl p-4 space-y-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                          Net Worth &amp; Wealth Growth
                        </div>
                        <div className="text-2xl font-bold tabular-nums mt-0.5">
                          {formatCents(summary.wealth.endingNetWorthCents, false)}
                        </div>
                        <div className="text-xs text-muted tabular-nums">
                          Assets {formatCents(summary.wealth.assetsCents, false)} − Liabilities{' '}
                          {formatCents(summary.wealth.liabilitiesCents, false)}
                          {summary.wealth.endingDate ? ` · as of ${summary.wealth.endingDate}` : ''}
                        </div>
                      </div>
                      {summary.wealth.momDeltaCents !== null && (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                            summary.wealth.momDeltaCents >= 0 ? 'soft-success' : 'soft-error'
                          }`}
                        >
                          {summary.wealth.momDeltaCents >= 0 ? (
                            <TrendingUp className="w-3.5 h-3.5" />
                          ) : (
                            <TrendingDown className="w-3.5 h-3.5" />
                          )}
                          {formatSignedCents(summary.wealth.momDeltaCents, false)} MoM
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 pt-3 border-t border-theme">
                      {[
                        {
                          label: 'Month-over-Month',
                          delta: summary.wealth.momDeltaCents,
                          pct: summary.wealth.momPct,
                        },
                        {
                          label: summary.isFullYearEnd
                            ? `${summary.year} Full Year`
                            : `${summary.year} YTD`,
                          delta: summary.wealth.ytdDeltaCents,
                          pct: summary.wealth.ytdPct,
                        },
                        {
                          label: 'Year-over-Year',
                          delta: summary.wealth.yoyDeltaCents,
                          pct: summary.wealth.yoyPct,
                        },
                      ].map((m) => (
                        <div key={m.label} className="surface-card border border-theme rounded-lg p-2.5">
                          <div className="text-[11px] text-muted">{m.label}</div>
                          {m.delta !== null ? (
                            <div className="mt-1 flex flex-wrap items-baseline gap-1.5 tabular-nums">
                              <span
                                className={`text-sm font-bold ${
                                  m.delta >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'
                                }`}
                              >
                                {formatSignedCents(m.delta, false)}
                              </span>
                              {m.pct !== null && (
                                <span
                                  className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                                    m.delta >= 0 ? 'soft-success' : 'soft-error'
                                  }`}
                                >
                                  {fmtSignedPct(m.pct)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <div className="text-xs text-muted mt-1">Baseline</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 2. Income vs. Expense Gap */}
                  <div className="surface-bg border border-theme rounded-xl p-4 space-y-3.5">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                          Income vs. Expense Gap ({isSurplus ? 'Surplus' : 'Deficit'})
                        </div>
                        <div
                          className={`text-2xl font-bold tabular-nums mt-0.5 ${
                            isSurplus ? 'text-[var(--success)]' : 'text-[var(--error)]'
                          }`}
                        >
                          {formatSignedCents(summary.cashFlow.netGapCents, false)}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold px-2.5 py-1 rounded-full tabular-nums ${
                          isSurplus ? 'soft-success' : 'soft-error'
                        }`}
                      >
                        {summary.cashFlow.incomeCents > 0
                          ? `${summary.cashFlow.savingsRate}% Savings Rate`
                          : isSurplus
                            ? 'Balanced'
                            : 'Net Outflow'}
                      </span>
                    </div>

                    <div className="space-y-2.5 text-xs">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between tabular-nums">
                          <span className="font-medium">Income</span>
                          <span className="font-semibold text-[var(--success)]">
                            {formatCents(summary.cashFlow.incomeCents, false)}
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full surface-card overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[var(--success)] transition-all"
                            style={{ width: `${incomePctBar}%` }}
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between tabular-nums">
                          <span className="font-medium">
                            Expenses <span className="text-muted font-normal">(transfers excluded)</span>
                          </span>
                          <span className="font-semibold">
                            {formatCents(summary.cashFlow.expenseCents, false)}
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full surface-card overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              isSurplus ? 'bg-[var(--primary)]' : 'bg-[var(--error)]'
                            }`}
                            style={{ width: `${expensePctBar}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="text-xs text-muted pt-2 border-t border-theme tabular-nums">
                      Transfers ({formatCents(summary.cashFlow.transferCents, false)}) excluded ·{' '}
                      {summary.cashFlow.transactionCount} total transactions
                    </div>
                  </div>

                  {/* 3. Top 5 Spending Categories */}
                  <div className="surface-bg border border-theme rounded-xl overflow-hidden">
                    <div className="px-4 py-2.5 surface-card border-b border-theme text-xs font-semibold">
                      Top Spending Categories
                    </div>
                    {summary.topCategories.length === 0 ? (
                      <div className="p-4 text-center text-xs text-muted">
                        No expense transactions recorded in {summary.monthLabel}.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border)] text-xs tabular-nums">
                        {summary.topCategories.map((c) => (
                          <div
                            key={c.slug}
                            className="px-4 py-2.5 flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: c.color }}
                              />
                              <span className="font-medium truncate">{c.name}</span>
                            </div>
                            <div className="flex items-center gap-4 shrink-0">
                              <span
                                className={`font-semibold ${
                                  c.overBudget ? 'text-[var(--error)]' : ''
                                }`}
                              >
                                {formatCents(c.spentCents, false)}
                              </span>
                              <span className="w-24 text-right text-muted">
                                {c.budgetCents > 0 ? (
                                  c.overBudget ? (
                                    <span className="text-[var(--error)]">
                                      {formatCents(c.budgetCents, false)} (over)
                                    </span>
                                  ) : (
                                    `/ ${formatCents(c.budgetCents, false)}`
                                  )
                                ) : (
                                  '—'
                                )}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 4. Needs Review Callout */}
                  {summary.cashFlow.unreviewedCount > 0 ? (
                    <div className="px-3.5 py-2.5 rounded-xl border border-[var(--warning)] soft-warning text-xs">
                      <strong>
                        {summary.cashFlow.unreviewedCount} transaction
                        {summary.cashFlow.unreviewedCount === 1 ? '' : 's'}
                      </strong>{' '}
                      from {summary.monthLabel} still need review or categorization.
                    </div>
                  ) : (
                    <div className="px-3.5 py-2.5 rounded-xl border border-[var(--success)] soft-success text-xs flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      All transactions from {summary.monthLabel} are categorized and reviewed.
                    </div>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            /* =============================================================== */
            /* EMAIL SETTINGS TAB (PER-MEMBER SELF-SERVICE OPT-IN, DEFAULT OFF)*/
            /* =============================================================== */
            <div className="space-y-4 text-xs">
              {loadingSettings && !settings ? (
                <div className="py-10 text-center text-muted">Loading email settings...</div>
              ) : settings ? (
                <>
                  {/* Personal Opt-In Toggle Card */}
                  <div className="surface-bg border border-theme rounded-xl p-4 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="font-semibold text-sm text-fg">
                          My Monthly Summary Emails
                        </div>
                        <p className="text-muted leading-relaxed">
                          Receive an automated monthly digest for{' '}
                          <strong className="text-fg">{settings.myEmail}</strong> on the{' '}
                          <strong className="text-fg">{ordinalDay(settings.sendDayOfMonth)}</strong>{' '}
                          of each month (off by default — each household member manages their own
                          preference independently).
                        </p>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.myEnabled}
                        disabled={savingPref}
                        onClick={() => handleToggleMyEmail(!settings.myEnabled)}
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
                        <strong
                          className={
                            settings.myEnabled ? 'text-[var(--success)]' : 'text-muted'
                          }
                        >
                          {settings.myEnabled ? 'Subscribed (ON)' : 'Off (no emails will be sent)'}
                        </strong>
                      </span>
                      {settings.myLastSentMonthKey && (
                        <span>Last sent: {formatMonthLabel(settings.myLastSentMonthKey)}</span>
                      )}
                    </div>
                  </div>

                  {/* Delivery Status Notice */}
                  <div
                    className={`p-3.5 rounded-xl border text-xs ${
                      settings.emailConfigured
                        ? 'soft-success border-[var(--success)]'
                        : 'soft-warning border-[var(--warning)]'
                    }`}
                  >
                    {settings.emailConfigured ? (
                      <span>
                        <strong>Gmail delivery active:</strong> Automated summaries send from{' '}
                        <strong>{settings.senderEmail}</strong>.
                      </span>
                    ) : (
                      <span>
                        <strong>Gmail SMTP pending setup:</strong> Your preference is saved, and
                        automated emails will begin sending as soon as the server&apos;s Gmail App
                        Password is configured.
                      </span>
                    )}
                  </div>

                  {/* Owner-Only Schedule + Household Opt-In Status */}
                  {settings.isOwner && (
                    <div className="surface-bg border border-theme rounded-xl p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-sm text-fg">Monthly Send Schedule</div>
                          <div className="text-muted">
                            Waits past month-end so pending card transactions settle first
                          </div>
                        </div>
                        <select
                          aria-label="Send day of month"
                          disabled={savingPref}
                          value={settings.sendDayOfMonth}
                          onChange={(e) => handleChangeSendDay(Number(e.target.value))}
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
                            Household Member Preferences (each member chooses their own setting)
                          </div>
                          <div className="divide-y divide-[var(--border)] border border-theme rounded-lg overflow-hidden surface-card">
                            {settings.memberStatuses.map((m) => (
                              <div
                                key={m.email}
                                className="px-3 py-2 flex items-center justify-between gap-2"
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

                  {/* Test Send Action */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <span className="text-muted">
                      Want to check how it looks in your inbox right now?
                    </span>
                    <button
                      disabled={sendingTest}
                      onClick={handleSendTestEmail}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {sendingTest
                        ? 'Sending...'
                        : `Send ${formatMonthLabel(monthKey)} Test Email`}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
