import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCheck,
  Info,
  RefreshCw,
  Settings2,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { AlertItem } from '../types';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface AlertsModalProps {
  open: boolean;
  alerts: AlertItem[];
  unreadCount: number;
  checking: boolean;
  onClose: () => void;
  onCheckNow: () => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onMarkRead: (alertId: string) => Promise<void>;
  onDismiss: (alertId: string) => Promise<void>;
  onNavigateAlert: (alert: AlertItem) => void;
  onOpenAlertSettings: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const AlertsModal: React.FC<AlertsModalProps> = ({
  open,
  alerts,
  unreadCount,
  checking,
  onClose,
  onCheckNow,
  onMarkAllRead,
  onMarkRead,
  onDismiss,
  onNavigateAlert,
  onOpenAlertSettings,
}) => {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  useEscapeKey(open, onClose);

  if (!open) return null;

  const visibleAlerts = filter === 'unread' ? alerts.filter((a) => !a.read) : alerts;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      onClick={onClose}
    >
      <div
        className="surface-card border rounded-2xl w-full max-w-xl max-h-[85vh] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-theme flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg soft-primary flex items-center justify-center shrink-0">
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-base leading-tight">Alerts</h3>
                {unreadCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full soft-warning text-[11px] font-semibold tabular-nums">
                    {unreadCount} new
                  </span>
                )}
              </div>
              <p className="text-xs text-muted">
                Spending, account health, and wealth change notifications
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => {
                onClose();
                onOpenAlertSettings();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-theme surface-bg hover:border-[var(--primary)] cursor-pointer transition"
            >
              <Settings2 className="w-3.5 h-3.5 text-[var(--primary)]" />
              Settings
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
              aria-label="Close alerts"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="px-4 py-2.5 border-b border-theme surface-bg flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-lg surface-card border border-theme">
            <button
              onClick={() => setFilter('all')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                filter === 'all'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                  : 'text-muted hover:text-fg'
              }`}
            >
              All ({alerts.length})
            </button>
            <button
              onClick={() => setFilter('unread')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                filter === 'unread'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-semibold'
                  : 'text-muted hover:text-fg'
              }`}
            >
              Unread ({unreadCount})
            </button>
          </div>

          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <button
                onClick={onMarkAllRead}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-theme surface-card text-muted hover:text-fg cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark all read
              </button>
            )}
            <button
              disabled={checking}
              onClick={onCheckNow}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-theme surface-card hover:border-[var(--primary)] disabled:opacity-50 cursor-pointer transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[var(--primary)] ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking...' : 'Check Now'}
            </button>
          </div>
        </div>

        {/* Alert Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {visibleAlerts.length === 0 ? (
            <div className="py-12 text-center space-y-2 rounded-xl surface-bg border border-theme px-4">
              <Bell className="w-6 h-6 text-muted mx-auto opacity-70" />
              <div className="text-sm font-semibold">
                {filter === 'unread' ? 'No unread alerts' : 'All clear — no active alerts'}
              </div>
              <p className="text-xs text-muted max-w-sm mx-auto">
                Click <strong>Check Now</strong> to scan your latest accounts and transactions, or
                adjust thresholds under <strong>Settings → Alerts</strong>.
              </p>
            </div>
          ) : (
            visibleAlerts.map((a) => {
              const badgeCls =
                a.severity === 'urgent'
                  ? 'soft-error'
                  : a.severity === 'warning'
                    ? 'soft-warning'
                    : 'soft-primary';
              const Icon =
                a.severity === 'urgent'
                  ? ShieldAlert
                  : a.severity === 'warning'
                    ? AlertTriangle
                    : Info;
              const actionLabel =
                a.actionFilter === 'needs_review'
                  ? 'Open Needs Review'
                  : a.actionTab === 'accounts'
                    ? 'Open Accounts'
                    : a.actionTab === 'overview'
                      ? 'View Overview'
                      : 'View Transactions';

              return (
                <div
                  key={a.id}
                  className={`rounded-xl border p-3.5 space-y-2 transition ${
                    a.read
                      ? 'surface-bg border-theme opacity-85'
                      : 'surface-card border-[var(--primary)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${badgeCls}`}>
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-xs text-fg">{a.title}</span>
                          {!a.read && (
                            <span className="w-2 h-2 rounded-full bg-[var(--primary)] shrink-0" />
                          )}
                        </div>
                        <p className="text-xs text-muted leading-relaxed">{a.message}</p>
                      </div>
                    </div>
                    <button
                      onClick={() => onDismiss(a.id)}
                      title="Dismiss alert"
                      className="p-1 rounded text-muted hover:text-fg cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-theme text-[11px]">
                    <span className="text-muted">
                      {formatRelativeTime(a.createdAt)}
                      {a.emailed ? ' · Emailed' : ''}
                    </span>
                    <div className="flex items-center gap-3">
                      {!a.read && (
                        <button
                          onClick={() => onMarkRead(a.id)}
                          className="text-muted hover:text-fg cursor-pointer"
                        >
                          Mark read
                        </button>
                      )}
                      <button
                        onClick={() => {
                          if (!a.read) onMarkRead(a.id);
                          onClose();
                          onNavigateAlert(a);
                        }}
                        className="inline-flex items-center gap-1 font-medium text-[var(--primary)] hover:underline cursor-pointer"
                      >
                        {actionLabel}
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
