import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import { getAuthHeaders } from '../firebase';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  model?: string;
  toolsUsed?: string[];
  error?: boolean;
}

interface AskSampatDrawerProps {
  open: boolean;
  workspaceName: string;
  onClose: () => void;
  demoResponder?: (question: string) => { reply: string; model: string; toolsUsed: string[] };
}

const STARTER_PROMPTS = [
  "What's our current net worth and account breakdown?",
  'Where did we spend the most this year?',
  'List our likely recurring monthly subscriptions and total cost.',
  'What were our top 10 merchants over the last 90 days?',
  'How did our monthly spending and savings trend recently?',
];

const TOOL_LABELS: Record<string, string> = {
  get_account_balances_and_net_worth: 'Balances & Net Worth',
  get_cashflow_and_categories: 'Cash Flow',
  search_transactions: 'Transactions',
  get_top_merchants: 'Top Merchants',
  get_recurring_charges: 'Recurring Charges',
  get_net_worth_history: 'Net Worth History',
  get_budget_status: 'Budgets',
  get_investment_holdings: 'Investment Holdings',
};

function formatModelLabel(model?: string): string {
  if (!model) return 'Gemini 3 Flash';
  if (model.includes('3-flash')) return 'Gemini 3 Flash';
  if (model.includes('2.5-flash')) return 'Gemini 2.5 Flash';
  return model;
}

/** Safe lightweight Markdown renderer (bold, code, lists, tables) with zero HTML injection */
function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={keyIdx++} className="font-semibold text-fg">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={keyIdx++}
          className="px-1 py-0.5 rounded surface-bg border border-theme font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function FormattedReply({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Markdown table block
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1].trim())) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
      const parseCells = (row: string) =>
        row
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseCells(tableLines[0]);
      const rows = tableLines.slice(2).map(parseCells);
      blocks.push(
        <div key={key++} className="overflow-x-auto my-2 rounded-lg border border-theme">
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="surface-bg border-b border-theme text-muted">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-2 py-1.5 font-semibold whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td key={ci} className="px-2 py-1.5 tabular-nums">
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Heading
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      blocks.push(
        <div key={key++} className="font-semibold text-fg pt-1">
          {renderInline(headingMatch[1])}
        </div>
      );
      i++;
      continue;
    }

    // Bullet / numbered list
    if (/^\s*([-*•]|\d+\.)\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*•]|\d+\.)\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={key++} className="list-disc pl-4 space-y-1">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Paragraph
    blocks.push(
      <p key={key++} className="leading-relaxed">
        {renderInline(line)}
      </p>
    );
    i++;
  }

  return <div className="space-y-1.5">{blocks}</div>;
}

export const AskSampatDrawer: React.FC<AskSampatDrawerProps> = ({
  open,
  workspaceName,
  onClose,
  demoResponder,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeModel, setActiveModel] = useState(
    demoResponder ? 'Interactive Demo' : 'Gemini 3 Flash'
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEscapeKey(open, onClose);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, busy]);

  async function sendQuestion(questionText: string) {
    const trimmed = questionText.trim();
    if (!trimmed || busy) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setBusy(true);

    if (demoResponder) {
      await new Promise((resolve) => window.setTimeout(resolve, 320));
      try {
        const res = demoResponder(trimmed);
        if (res.model) setActiveModel(formatModelLabel(res.model));
        setMessages((prev) => [
          ...prev,
          {
            id: `m_${Date.now()}`,
            role: 'model',
            text: res.reply,
            model: res.model,
            toolsUsed: res.toolsUsed,
          },
        ]);
      } finally {
        setBusy(false);
      }
      return;
    }

    try {
      const headers = await getAuthHeaders();
      const resp = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          messages: nextHistory
            .filter((m) => !m.error)
            .slice(-10)
            .map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e_${Date.now()}`,
            role: 'model',
            text: data.error || 'Could not reach Ask Sampat right now. Please try again.',
            error: true,
          },
        ]);
        return;
      }
      if (data.model) setActiveModel(formatModelLabel(data.model));
      setMessages((prev) => [
        ...prev,
        {
          id: `m_${Date.now()}`,
          role: 'model',
          text: data.reply || 'No response generated.',
          model: data.model,
          toolsUsed: Array.isArray(data.toolsUsed) ? data.toolsUsed : [],
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'model',
          text: 'Network error while contacting Ask Sampat. Please try again.',
          error: true,
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md h-full surface-card border-l border-theme shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-theme flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl brand-gradient flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-sm truncate">Ask Sampat</h2>
                <span className="px-1.5 py-0.5 rounded-full soft-primary text-[10px] font-semibold shrink-0">
                  {activeModel}
                </span>
              </div>
              <p className="text-[11px] text-muted truncate">
                Private read-only AI · {workspaceName}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                title="Clear conversation"
                className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Ask Sampat"
              className="p-1.5 rounded-lg text-muted hover:text-fg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Messages Area */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
          {messages.length === 0 ? (
            <div className="space-y-4 pt-2">
              <div className="surface-bg border border-theme rounded-xl p-3.5 space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-fg">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)]" />
                  Grounded on your live Sampat data
                </div>
                <p className="text-muted leading-relaxed">
                  Ask anything about your spending, net worth, merchants, budgets, or trends.
                  Totals are computed directly from your workspace — strictly read-only and never
                  used to train AI models.
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-muted uppercase tracking-wide">
                  Try asking
                </div>
                {STARTER_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => sendQuestion(q)}
                    className="w-full text-left px-3 py-2.5 rounded-xl border border-theme surface-bg hover:border-[var(--primary)] text-fg transition cursor-pointer"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 ${
                    m.role === 'user'
                      ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium rounded-br-sm'
                      : m.error
                        ? 'soft-error border border-[var(--error)]/30 rounded-bl-sm'
                        : 'surface-bg border border-theme text-fg rounded-bl-sm'
                  }`}
                >
                  {m.role === 'user' ? (
                    <div className="whitespace-pre-wrap leading-relaxed">{m.text}</div>
                  ) : (
                    <FormattedReply text={m.text} />
                  )}
                </div>
                {m.role === 'model' && !m.error && m.toolsUsed && m.toolsUsed.length > 0 && (
                  <div className="text-[10px] text-muted mt-1 px-1">
                    Checked:{' '}
                    {m.toolsUsed.map((t) => TOOL_LABELS[t] || t).join(', ')} ·{' '}
                    {formatModelLabel(m.model)}
                  </div>
                )}
              </div>
            ))
          )}

          {busy && (
            <div className="flex items-start">
              <div className="surface-bg border border-theme rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-muted inline-flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--primary)] animate-pulse" />
                Analyzing your accounts &amp; transactions...
              </div>
            </div>
          )}
        </div>

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendQuestion(input);
          }}
          className="p-3 border-t border-theme surface-sidebar shrink-0"
        >
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendQuestion(input);
                }
              }}
              placeholder="Ask about spending, merchants, net worth..."
              className="input-theme flex-1 rounded-xl px-3 py-2 text-xs resize-none max-h-28"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Send question"
              className="p-2.5 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0 transition"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-[10px] text-muted mt-1.5 px-1 flex items-center justify-between">
            <span>Enter to send · Esc to close</span>
            <span>Read-only · Transfers excluded</span>
          </div>
        </form>
      </div>
    </div>
  );
};
