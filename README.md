# Meridian — Personal Wealth & Cash Flow

A personalized financial dashboard inspired by Monarch and Empower for tracking net worth, cash flow, monthly budgets, connected bank & brokerage accounts, and household-shared transactions.

## Features

- **Overview & Wealth Growth**:
  - Total Net Worth chart with rolling ranges (`1M`, `3M`, `6M`, `1Y`, `All`) and calendar year selector (`2026`, `2025`, `2024`, …).
  - Overall Wealth Growth analytics with **Month-over-Month** and **Year-over-Year** charts, KPIs, and historical month-end snapshot logging.
  - Monthly Cash Flow summary, Top Budget Watchlist, and a Needs Review queue.
- **Transactions**:
  - Inline editing for transaction **Type** (`Expense`, `Income`, `Transfer`) and **Category**, double-click merchant/notes editing, split transactions, bulk edits, CSV import, and auto-categorization rules with backfill.
  - Orphaned transaction cleanup and pending-to-posted deduplication.
- **Categories & Monthly Budgets**:
  - Customizable categories (including `Family` categories like **Kids** and **Kids Education**) with full add, rename, re-group, recolor, and delete management.
  - Inline monthly budget targets with category group rollups and month-to-month navigation.
- **Accounts & Plaid Integration**:
  - Grouped **By Institution** (default) or **By Type** (`Cash`, `Investments`, `Manual Assets`, `Credit Cards`, `Loans`).
  - Plaid Link for banks, credit cards, and brokerages, Update Mode (`+ Add / Manage Accounts`), **Refresh All Accounts**, manual accounts, and JSON backup export.
- **Private Household Sharing**:
  - Dedicated Google Sign-In login gate backed by Firebase Authentication and Cloud Firestore security rules (`firestore.rules`).
  - Workspace Owner can invite household members with **Editor** or **Read-only Viewer** access.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons
- **Backend**: Node.js 22, Express, Firebase Admin SDK, Plaid Node SDK
- **Data & Hosting**: Cloud Firestore, Firebase Auth, Google Cloud Run, Cloud Secret Manager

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

## Server Environment Variables

Plaid credentials and token encryption keys are supplied via environment variables / Cloud Secret Manager (never committed to source):

| Variable | Description |
| --- | --- |
| `ALLOWED_USER_EMAIL` | Primary workspace owner Google email |
| `PLAID_CLIENT_ID` | Plaid client ID |
| `PLAID_SECRET` | Plaid secret (stored in Secret Manager) |
| `PLAID_ENV` | `sandbox`, `development`, or `production` |
| `PLAID_WEBHOOK_URL` | Public webhook endpoint (`/api/plaid/webhook`) |
| `TOKEN_ENCRYPTION_KEY` | 32-byte hex key for AES-256-GCM encryption of Plaid access tokens |
| `CRON_SECRET` | Optional shared secret for `/api/cron/daily-snapshot` |
