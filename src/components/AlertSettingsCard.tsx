import React, { useCallback, useEffect, useState } from 'react';
import { Bell, RefreshCw, Send } from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import type { AlertRuleKey, AlertRulesConfig, AlertSettings } from '../types';

interface AlertSettingsCardProps {
  userEmail: string;
  unreadCount: number;
  checkingAlerts: boolean;
  onOpenAlertsModal: () => void;
  onCheckAlertsNow: () => Promise<void>;
  onStatusMessage?: (msg: string) => void;
  demoMode?: boolean;
  demoSettings?: AlertSettings;
}

interface RuleMeta {
  key: AlertRuleKey;
  title: string;
  description: string;
  thresholdField?: {
    prop: string;
    prefix?: string;
    suffix?: string;
    min: number;
    max: number;
    step: number;
  };
}

const ALERT_RULE_ROWS: RuleMeta[] = [
  {
    key: 'largeTransaction',
    title: 'Large Charge / Bank Withdrawal',
    description:
      'Fires on large credit card charges and bank withdrawals above your threshold (credit card payments, mortgage payments, and transfers excluded).',
    thresholdField: { prop: 'thresholdDollars', prefix: '$', min: 25, max: 1000000, step: 50 },
  },
  {
    key: 'bankReauth',
    title: 'Bank Re-Authentication Needed',
    description: 'Alerts immediately if Plaid flags an institution as needing re-login.',
  },
  {
    key: 'lowCash',
    title: 'Low Cash Balance Floor',
    description: 'Fires when total checking & savings balances drop below your safety floor.',
    thresholdField: { prop: 'thresholdDollars', prefix: '$', min: 0, max: 10000000, step: 250 },
  },
  {
    key: 'duplicateCharge',
    title: 'Possible Duplicate Charge',
    description: 'Flags identical expense amounts from the same merchant on the same account within 3 days.',
  },
  {
    key: 'netWorthSwing',
    title: 'Significant Net Worth Swing',
    description: 'Alerts if total Net Worth moves up or down by at least this percentage vs. recent snapshot.',
    thresholdField: { prop: 'thresholdPercent', suffix: '%', min: 1, max: 50, step: 1 },
  },
  {
    key: 'highCreditCard',
    title: 'High Credit Card Balance',
    description: 'Fires when your combined credit card balances reach or exceed this cap.',
    thresholdField: { prop: 'thresholdDollars', prefix: '$', min: 100, max: 1000000, step: 250 },
  },
  {
    key: 'needsReviewWeekly',
    title: 'Weekly "Needs Review" Nudge',
    description: 'Sunday reminder when unreviewed transactions reach or exceed this count.',
    thresholdField: { prop: 'minCount', suffix: ' txs', min: 1, max: 500, step: 1 },
  },
  {
    key: 'recurringHike',
    title: 'Recurring / Subscription Price Hike',
    description: 'Flags when a consistent recurring bill increases by at least this percentage (and ≥$5).',
    thresholdField: { prop: 'minIncreasePercent', suffix: '%', min: 5, max: 200, step: 5 },
  },
];

export const AlertSettingsCard: React.FC<AlertSettingsCardProps> = ({
  userEmail,
  unreadCount,
  checkingAlerts,
  onOpenAlertsModal,
  onCheckAlertsNow,
  onStatusMessage,
  demoMode = false,
  demoSettings,
}) => {
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const loadSettings = useCallback(async () => {
    if (demoMode) {
      setSettings((prev) => prev || demoSettings || null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/settings/alerts', { headers });
      if (resp.ok) {
        setSettings(await resp.json());
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, [demoMode, demoSettings]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  async function saveAlertSettings(
    patch: {
      inAppEnabled?: boolean;
      emailEnabled?: boolean;
      rules?: Partial<AlertRulesConfig>;
    },
    successMsg: string
  ) {
    if (demoMode) {
      setSettings((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          ...(patch.inAppEnabled !== undefined ? { inAppEnabled: patch.inAppEnabled } : {}),
          ...(patch.emailEnabled !== undefined ? { emailEnabled: patch.emailEnabled } : {}),
          rules: patch.rules ? ({ ...prev.rules, ...patch.rules } as AlertRulesConfig) : prev.rules,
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
      const resp = await fetch('/api/settings/alerts', {
        method: 'PUT',
        headers,
        body: JSON.stringify(patch),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Could not save alert settings.' });
        return;
      }
      setSettings(data);
      setFeedback({ kind: 'success', text: successMsg });
      onStatusMessage?.(successMsg);
    } finally {
      setSaving(false);
    }
  }

  function updateRule(
    key: AlertRuleKey,
    rulePatch: Record<string, boolean | number>,
    msg: string
  ) {
    if (!settings) return;
    const nextRule = { ...settings.rules[key], ...rulePatch };
    setSettings((prev) =>
      prev ? { ...prev, rules: { ...prev.rules, [key]: nextRule } } : prev
    );
    saveAlertSettings({ rules: { [key]: nextRule } as Partial<AlertRulesConfig> }, msg);
  }

  async function handleSendTestAlertEmail() {
    if (demoMode) {
      const msg = 'Demo Mode: Simulated sending sample alert digest email (no real email sent).';
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
      return;
    }
    setSendingTest(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/alerts/test-email', { method: 'POST', headers });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Failed to send test alert email.' });
        return;
      }
      const msg = `Sent sample alert digest email to ${data.sentTo}.`;
      setFeedback({ kind: 'success', text: msg });
      onStatusMessage?.(msg);
    } finally {
      setSendingTest(false);
    }
  }

  const enabledRuleCount = settings
    ? ALERT_RULE_ROWS.filter((r) => settings.rules[r.key].enabled).length
    : ALERT_RULE_ROWS.length;

  return (
    <section id="settings-alerts" className="surface-card border rounded-2xl overflow-hidden">
      <div className="p-5 border-b border-theme flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl soft-primary flex items-center justify-center shrink-0">
            <Bell className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold leading-tight">Alerts</h2>
            <p className="text-xs text-muted">
              Personal spending, account health, and wealth alerts for{' '}
              <strong className="text-fg">{userEmail}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onOpenAlertsModal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
          >
            <Bell className="w-3.5 h-3.5 text-[var(--primary)]" />
            View Alerts
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full soft-warning text-[11px] font-semibold tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>
          <button
            disabled={checkingAlerts}
            onClick={onCheckAlertsNow}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] disabled:opacity-50 cursor-pointer transition"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[var(--primary)] ${checkingAlerts ? 'animate-spin' : ''}`}
            />
            {checkingAlerts ? 'Checking...' : 'Check Now'}
          </button>
        </div>
      </div>

      <div className="p-5 space-y-5 text-xs">
        {feedback && (
          <div
            className={`px-3.5 py-2 rounded-xl border font-medium ${
              feedback.kind === 'success'
                ? 'soft-success border-[var(--success)]'
                : 'soft-error border-[var(--error)]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {loading && !settings ? (
          <div className="py-8 text-center text-muted">Loading alert preferences...</div>
        ) : settings ? (
          <>
            {/* Master Channel Switches: In-App Alerts & Alert Emails (OFF by default) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="surface-bg border border-theme rounded-xl p-4 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-semibold text-sm text-fg">In-App Alerts</div>
                  <p className="text-muted leading-relaxed">
                    Show triggered alerts inside the Sampat notification bell.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.inAppEnabled}
                  disabled={saving}
                  onClick={() =>
                    saveAlertSettings(
                      { inAppEnabled: !settings.inAppEnabled },
                      !settings.inAppEnabled
                        ? 'In-app alerts turned ON.'
                        : 'In-app alerts turned OFF.'
                    )
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                    settings.inAppEnabled ? 'bg-[var(--success)]' : 'bg-[var(--border)]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                      settings.inAppEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="surface-bg border border-theme rounded-xl p-4 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="font-semibold text-sm text-fg">Alert Emails</div>
                  <p className="text-muted leading-relaxed">
                    Send batched alert digest emails to <strong className="text-fg">{settings.myEmail}</strong>{' '}
                    (default <strong>Off</strong>).
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.emailEnabled}
                  disabled={saving}
                  onClick={() =>
                    saveAlertSettings(
                      { emailEnabled: !settings.emailEnabled },
                      !settings.emailEnabled
                        ? `Alert emails turned ON for ${settings.myEmail}.`
                        : `Alert emails turned OFF for ${settings.myEmail}.`
                    )
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition cursor-pointer disabled:opacity-50 ${
                    settings.emailEnabled ? 'bg-[var(--success)]' : 'bg-[var(--border)]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                      settings.emailEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* 8 Individual Alert Rules with Inline Thresholds & Per-Alert Email Checkboxes */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-fg">Alert Rules &amp; Thresholds</h3>
                  <p className="text-muted">
                    Checked automatically on every bank sync and daily at 9:00 AM PT · deduplicated
                    to prevent spam
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded-full soft-primary text-[11px] font-medium tabular-nums">
                  {enabledRuleCount} of {ALERT_RULE_ROWS.length} active
                </span>
              </div>

              <div className="surface-bg border border-theme rounded-xl divide-y divide-[var(--border)] overflow-hidden">
                {ALERT_RULE_ROWS.map((row) => {
                  const ruleState = settings.rules[row.key] as Record<string, boolean | number>;
                  const isEnabled = Boolean(ruleState.enabled);
                  const isEmailOn = Boolean(ruleState.email);
                  const tf = row.thresholdField;
                  const currentThreshold = tf ? Number(ruleState[tf.prop] ?? 0) : null;

                  return (
                    <div
                      key={row.key}
                      className={`p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        !isEnabled ? 'opacity-60' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isEnabled}
                          disabled={saving}
                          onChange={(e) =>
                            updateRule(
                              row.key,
                              { enabled: e.target.checked },
                              `${row.title} alert ${e.target.checked ? 'enabled' : 'disabled'}.`
                            )
                          }
                          className="mt-0.5 h-4 w-4 accent-[var(--primary)] rounded cursor-pointer shrink-0"
                        />
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-fg">{row.title}</div>
                          <div className="text-muted">{row.description}</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 pl-7 sm:pl-0 shrink-0">
                        {tf && currentThreshold !== null && (
                          <div className="inline-flex items-center gap-1 surface-card border border-theme rounded-lg px-2 py-1">
                            {tf.prefix && <span className="text-muted font-medium">{tf.prefix}</span>}
                            <input
                              type="number"
                              min={tf.min}
                              max={tf.max}
                              step={tf.step}
                              disabled={saving || !isEnabled}
                              defaultValue={currentThreshold}
                              key={`${row.key}-${currentThreshold}`}
                              onBlur={(e) => {
                                const val = Math.min(
                                  tf.max,
                                  Math.max(tf.min, Math.round(Number(e.target.value) || 0))
                                );
                                if (val !== currentThreshold) {
                                  updateRule(
                                    row.key,
                                    { [tf.prop]: val },
                                    `Updated ${row.title} threshold.`
                                  );
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              }}
                              aria-label={`${row.title} threshold`}
                              className="w-20 bg-transparent text-right font-semibold tabular-nums focus:outline-none disabled:opacity-50"
                            />
                            {tf.suffix && <span className="text-muted font-medium">{tf.suffix}</span>}
                          </div>
                        )}

                        <label
                          className={`inline-flex items-center gap-1.5 text-[11px] select-none ${
                            !isEnabled || !settings.emailEnabled
                              ? 'text-muted opacity-50 cursor-not-allowed'
                              : 'text-fg cursor-pointer'
                          }`}
                          title={
                            !settings.emailEnabled
                              ? 'Turn on Alert Emails above to receive email notifications'
                              : `Send email for ${row.title}`
                          }
                        >
                          <input
                            type="checkbox"
                            checked={isEmailOn}
                            disabled={saving || !isEnabled || !settings.emailEnabled}
                            onChange={(e) =>
                              updateRule(
                                row.key,
                                { email: e.target.checked },
                                `Email notifications for ${row.title} turned ${
                                  e.target.checked ? 'ON' : 'OFF'
                                }.`
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--primary)] rounded cursor-pointer disabled:cursor-not-allowed"
                          />
                          Email
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Test Alert Email Footer */}
            <div className="surface-bg border border-theme rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="font-semibold text-fg">Test Alert Email</div>
                <div className="text-muted">
                  Send a sample batched alert digest to{' '}
                  <strong className="text-fg">{settings.myEmail}</strong>
                </div>
              </div>
              <button
                type="button"
                disabled={sendingTest || !settings.emailConfigured}
                onClick={handleSendTestAlertEmail}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingTest ? 'Sending...' : 'Send Test Alert Email'}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
};
