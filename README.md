# KKC Food Bazaar Management System

React, Vite, Tailwind CSS v4, Supabase, React Router, Lucide, and Recharts. The application uses Philippine pesos and Manila dates and times.

## Local development

Use Node.js 22.12 or newer. Run these commands from the repository root.

```sh
npm ci
npm run dev
npm run lint
npm run build
```

On Windows PowerShell with script execution disabled, use `npm.cmd` for these commands. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in `.env`; keep `.env` out of Git. A publishable or legacy anon key is safe for the browser. Never put service-role keys or SMTP credentials in frontend files.

## Supabase authentication

The app uses native Supabase email/password authentication. Signup asks for full name, email, password, and password confirmation. Email confirmation returns to `/auth/callback` and password recovery returns to `/reset-password`. **Remember me** keeps the session across visits. A management account needs both a verified email and administrator approval. Approved Staff can use staff features. Administrators retain finance and settings permissions.

1. In **Authentication → Sign In / Providers**, enable Email and require email confirmation. Use your configured Custom SMTP for verification and password recovery messages.
2. In **Authentication → URL Configuration**, allow `http://localhost:5173/auth/callback` and `http://localhost:5173/reset-password`. Add the equivalent paths for the deployed app origin, such as `https://your-app.vercel.app/auth/callback` and `https://your-app.vercel.app/reset-password`.
3. Keep **Confirm email** on and set suitable signup and mail quotas in **Authentication → Rate Limits**. The app uses the native signup, verification, and recovery limits. [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits)
4. For an upgrade, follow the account registration approval rollout below. For a fresh database, apply the canonical migrations in chronological order with `20261130_bazaar_system.sql` first, and appoint the first verified owner through the SQL in the rollout guide.

Verified administrators can add and edit business records. Removal uses each module's existing archive, cancellation, or void workflow to preserve inventory and financial history.

## Account registration approval

New registrations appear at **User Management** and receive a native verification email. A separate mail worker sends the review request to the configured super administrator. The administrator can open either link to preview the request, sign in when necessary, and confirm the decision. Approving an account assigns Staff access. Approval and email verification are independent. User Management also supports suspension, reactivation, role changes, email retries, and removal.

The [registration approval rollout guide](database/REGISTRATION_APPROVAL_ROLLOUT.md) covers the schema migration, first super administrator, SMTP secrets, worker schedule, API routes, and verification steps.

## Operations and reporting

- Inventory counts servings. Starting and closing bazaars preserves stock. Record a carryover when you want to document stock taken from a previous event. Carryover records the quantity already held. Restocking increases stock.
- Checkout and subsequent payment requests carry unique request IDs. The database validates event status, prices, stock, and balances, and commits each operation as a single transaction. Editing an order changes customer and notes. To correct sold items, void the original order and create a corrected order while a bazaar is active.
- Before confirming a void or refund, return the corresponding money through the original methods. The app records the refund in the ledger. Voiding restores stock and preserves the order, payment history, and audit log.
- Use **Products & Inventory → Adjust stock → Receive purchase batch** for product purchases and any associated production costs. Each paid batch creates one stock purchase expense for cash reporting. Checkout snapshots the weighted average cost of stock on hand for profit reports, which exclude the purchase expense from operating costs. Existing sales retain their original cost snapshots. Profit is unavailable whenever a valid sale in the selected period lacks a cost snapshot.
- Sales use the order date. Payments and refunds use their actual ledger date. They retain the original order's event and the event active at the time they were collected. Payment and cash-flow reports can filter by either attribution.
- Upload product photos, receipts, and original branding through the app. Storage buckets are private and use signed image URLs. A temporary street-food illustration supplies the banner until the original is uploaded in **Settings → General**. The menu poster appears in **New Order** after upload.
- The Settings export covers app records and audit history. Supabase project backups are used for database restoration and separate Storage object backups.

## Vercel deployment

Import this repository into Vercel with the **Vite** preset. Use the repository root, `npm run build`, and the `dist` output directory. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in the Vercel environment. The SPA rewrite in [vercel.json](vercel.json) supports direct Auth links. Add the deployed origin's `/auth/callback` and `/reset-password` URLs to Supabase Auth URL Configuration. [Vercel's Vite deployment guide](https://vercel.com/docs/frameworks/vite)

## Public Customer Balance Checker

Apply [the customer balance migration](database/migrations/20261202101000_public_customer_balance.sql) to the existing Supabase database, then deploy the frontend. On Vercel, the existing SPA rewrite handles `/check-balance`. For GitHub Pages, `npm run deploy` builds the app with the repository base path and creates a direct page at `/food-bazaar-system/check-balance/`. For a permanent QR link, use [the Vercel balance checker URL](https://kkcfoodbazaar.vercel.app/check-balance). That URL is independent of the current bazaar.

The checker starts disabled. An administrator can turn it on in **Settings → General → Edit settings → Enable public customer balance checking**. After enabling, open the URL in a signed-out window and check an approved customer record. Disable the same setting to stop both public endpoints from returning customer data.

While enabled, anyone who searches a matching name can view that customer's purchase and payment history and balance. No identity verification occurs. Duplicate names have separate numbered results, but those numbers alone may not identify which result belongs to a customer. Search limits and temporary selection tokens reduce routine bulk access but cannot guarantee privacy. Enable the feature only if this disclosure is appropriate for your customers.

The two read-only business endpoints are `POST /rest/v1/rpc/search_customer_balances` with `p_name` and `POST /rest/v1/rpc/get_customer_balance` with `p_selection`. Both use the public Supabase key. Search starts as soon as the customer types a character, accepts up to 160 characters, and returns at most 10 matches, each with a selection token valid for 15 minutes. The migration adds two private tables for temporary selection tokens and rate-limit counters. Limits apply per minute to each network when the hosted proxy provides its IP header, with a shared fallback bucket otherwise. Global limits apply independently. [Supabase Data API security](https://supabase.com/docs/guides/api/securing-your-api)

Totals use the balances already maintained by the existing order and payment operations. The statement includes linked customer purchases from completed bazaars and archived customer records. Walk-in purchases without an associated customer record and voided transactions are excluded. The public response omits contact details, notes, payment references, internal identifiers, and administrative financial records.

Run `npm run lint` and `npm run build`. The isolated database test in `scripts/test-date-bazaars.mjs` exercises the public queries and permissions. Run `node scripts/test-public-balance-ui.mjs` against a fixture Vite server using the Playwright configuration in [the existing test instructions](database/DATE_BAZAAR_ROLLOUT.md#testing).
