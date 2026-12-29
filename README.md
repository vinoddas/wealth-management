# Sampat — Personal Wealth & Cash Flow

A private, household-ready personal finance app inspired by Monarch and Empower — track net worth, interactive Sankey cash flow, transactions, smart transfer pairs, monthly budgets, automated alerts, monthly email summaries, and ask an AI assistant about your finances.

👉 **Try it live (no sign-in required):** [https://sampat.cloud.run/demo](https://sampat.cloud.run/demo) *(12 months of sample household data — edits stay in your browser and reset on refresh)*

---

## Deploy Your Own Private Instance in One Prompt (Google Antigravity)

Want your own completely private, isolated instance of **Sampat** running on your own Google Cloud account?

Open a new conversation in **Google Antigravity**, connect the **Google Cloud** plugin when prompted, and paste this single prompt (replace `your.email@gmail.com` with your own Google email):

```text
Clone https://github.com/vinoddas/wealth-management and deploy my own completely private, isolated instance of Sampat on my own Google Cloud project.

Please handle the full setup end-to-end:
1. Set up a Google Cloud project (use my existing GCP project or create a new one) with Cloud Run, Firebase Authentication (Google Sign-In), Cloud Firestore, Cloud Secret Manager, Cloud Scheduler, and Vertex AI (aiplatform.googleapis.com) enabled.
2. Create a fresh Firestore database in my project, overwrite firebase-applet-config.json and .firebaserc with my new Firebase Web App config and Firestore database ID (do not reuse the repo's original project/database IDs), and deploy firestore.rules to my database.
3. Generate fresh random secrets in Cloud Secret Manager for TOKEN_ENCRYPTION_KEY (32-byte hex) and CRON_SECRET, and grant the Cloud Run service account roles/datastore.user, roles/secretmanager.secretAccessor, and roles/aiplatform.user (so Ask Sampat AI works with Gemini 3 Flash).
4. Set ALLOWED_USER_EMAIL to your.email@gmail.com and APP_PUBLIC_URL to my deployed Cloud Run URL (and add that domain to Firebase Auth Authorized Domains).
5. Build (npm install && npm run typecheck && npm run build) and deploy to Cloud Run, then verify /api/health and /demo return HTTP 200.
6. After deploying, guide me through optional next steps if I want them:
   - Connecting my own free Plaid developer keys in-app under Settings -> Plaid API Setup (for up to 10 free live bank/card/brokerage connections with 24-month history)
   - Setting up optional Gmail SMTP (SMTP_USER + SMTP_APP_PASSWORD) and Cloud Scheduler jobs for automated daily snapshots, smart alert checks, and monthly wealth summary emails
   - Mapping a friendly custom URL (e.g., my-app.cloud.run)
```

> **Tip:** You don't need Plaid keys or Gmail SMTP ready upfront — Sampat works immediately with manual accounts, CSV imports, and `/demo`. You can add your own free Plaid Limited Production keys anytime inside **Settings → Plaid API Setup** (guided 2-step flow).

---

## Features

- **Overview & Wealth Growth**:
  - Total Net Worth chart with rolling ranges (`1M`, `3M`, `6M`, `1Y`, `All`) and calendar year selector (`2026`, `2025`, `2024`, …).
  - Overall Wealth Growth analytics with **Month-over-Month** and **Year-over-Year** charts, KPIs, and historical month-end snapshot logging.
  - Monthly Cash Flow summary, Top Budget Watchlist, and a Needs Review queue.
- **Interactive Cash Flow (Sankey)**:
  - 4-column Sankey visualization (`Income Sources → Total Income → Category Groups → Specific Categories & Net Savings`) across Month, Year, Rolling 12M, and All Time.
  - Hover ribbon percentages, deficit handling, monthly trend bars, and click-to-drill-down directly into filtered transactions.
- **Ask Sampat AI Assistant**:
  - Private, strictly read-only financial chatbot powered by **Vertex AI Gemini 3 Flash** (with Gemini 2.5 Flash fallback) available to workspace owners and invited household members.
  - Grounded on deterministic live workspace query tools (net worth, cash flow, top merchants, recurring charges, budgets, transaction search, net worth history) with tool-transparency badges.
- **Transactions, Smart Transfers & Rules**:
  - Inline editing for transaction **Type** (`Expense`, `Income`, `Transfer`) and **Category**, double-click merchant/notes editing, **Split** transactions, **Bulk** edits, **CSV** import, and full **`Ctrl+Z` / `Cmd+Z` Undo & Redo**.
  - **Smart Transfer Pair Detection**: automatically pairs opposite-sign legs across accounts into collapsed, expandable `From → To` rows (with a **Hide Transfers** toggle).
  - **Strict Auto-Categorization Rules** (matching exact/starts-with/contains merchant, account, direction, and amount range) with one-click rule toast on categorization/review, inline rule editing, and backfill.
- **Categories & Monthly Budgets**:
  - Customizable categories (including `Family` categories like **Kids** and **Kids Education**) with add, rename, re-group, recolor, and delete management directly from any category dropdown.
  - Inline monthly budget targets with category group rollups and month-to-month navigation.
- **Accounts & Plaid Integration (24-Month History)**:
  - Grouped **By Institution** (default) or **By Type** (`Cash`, `Investments`, `Manual Assets`, `Credit Cards`, `Loans`).
  - Plaid Link requesting up to **24 months** of transaction history (`days_requested: 730`), Update Mode (`+ Add / Manage Accounts`), **Refresh All Accounts**, manual accounts, and JSON backup export.
  - Built-in **BYOK Plaid API Setup** wizard so each independent workspace can use its own free 10-bank Plaid quota with AES-256-GCM encrypted credentials.
- **Monthly Wealth Summaries & 8 Smart Alerts**:
  - Per-member opt-in (default OFF) automated monthly summary emails with customizable sections (Net Worth growth, asset breakdown, income vs. expense gap, top 5 spending categories, unreviewed reminder).
  - 8 configurable smart alerts (large transaction, bank re-auth, low cash floor, possible duplicate charge, net worth swing, high credit card balance, weekly review nudge, recurring subscription price hike) with in-app bell and optional email digest.
- **Private Household Sharing & Interactive Demo**:
  - Dedicated Google Sign-In login gate backed by Firebase Authentication and audited Cloud Firestore security rules (`firestore.rules`).
  - Workspace Owner can rename workspaces and invite household members with **Editor** or **Read-only Viewer** access.
  - Built-in zero-login `/demo` mode for sharing Sampat with friends without exposing any real financial data.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons, Outfit Font (Cyber Lagoon Dark & Light themes)
- **Backend**: Node.js 22, Express, Firebase Admin SDK, Plaid Node SDK, `@google/genai` (Vertex AI), Nodemailer
- **Data & Hosting**: Cloud Firestore, Firebase Auth, Google Cloud Run, Cloud Secret Manager, Cloud Scheduler

---

## Local Development

```bash
# Install dependencies
npm install

# Run typecheck and build frontend
npm run typecheck
npm run build

# Start Express server (serves API + built frontend)
npm start
```

---

## Server Environment Variables

Secrets and credentials are supplied via environment variables / Cloud Secret Manager (never committed to source):

| Variable | Description |
| --- | --- |
| `ALLOWED_USER_EMAIL` | Primary workspace owner / platform admin Google email |
| `APP_PUBLIC_URL` | Public URL of your deployed instance (e.g., `https://sampat.cloud.run`) |
| `TOKEN_ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM encryption of Plaid tokens & BYOK secrets |
| `CRON_SECRET` | Shared secret for scheduled `/api/cron/*` endpoints |
| `PLAID_CLIENT_ID` | *(Optional)* Server-managed Plaid client ID (or configure BYOK in Settings) |
| `PLAID_SECRET` | *(Optional)* Server-managed Plaid secret (stored in Secret Manager) |
| `PLAID_ENV` | `sandbox` or `production` |
| `PLAID_WEBHOOK_URL` | Public webhook endpoint (`<APP_PUBLIC_URL>/api/plaid/webhook`) |
| `PLAID_REDIRECT_URI` | Allowed OAuth redirect URI (typically `<APP_PUBLIC_URL>`) |
| `SMTP_USER` | *(Optional)* Gmail address for monthly summary & alert emails |
| `SMTP_APP_PASSWORD` | *(Optional)* Gmail App Password (stored in Secret Manager) |
| `SAMPAT_AI_MODEL` | *(Optional)* Vertex AI model override (default: `gemini-3-flash-preview`) |
