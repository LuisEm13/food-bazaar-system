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

The app uses native Supabase email/password authentication. Signup asks for full name, email, password, and password confirmation. Login uses email and password. Email confirmation returns to `/auth/callback`; password recovery returns to `/reset-password`. **Remember me** keeps the session across browser visits. With the box unchecked, the session stays in the current tab. Protected routes require an active administrator profile.

1. In **Authentication → Sign In / Providers**, enable Email and require email confirmation. Use your configured Custom SMTP for verification and password recovery messages.
2. In **Authentication → URL Configuration**, allow `http://localhost:5173/auth/callback` and `http://localhost:5173/reset-password`. Add the equivalent paths for the deployed app origin, such as `https://your-app.vercel.app/auth/callback` and `https://your-app.vercel.app/reset-password`.
3. Apply the [verified administrator registration migration](database/migrations/20261130063000_verified_admin_registration.sql) before enabling signups in Supabase Auth. It restricts new accounts to approved email addresses and requires verification before granting access to business records.
4. In **Settings → Users**, approve each new administrator's email address. They can then use **Sign up** and verify their email. For a fresh database with no administrator, the database owner can add the first owner's exact, lowercase email to `public.bazaar_signup_emails` before signup.
5. For a first database install, run [database/preflight.sql](database/preflight.sql), then [database/schema.sql](database/schema.sql) as the database owner, followed by [the profile/auth migration](database/migrations/20261130010000_username_auth.sql) and the verified administrator registration migration above.

Verified administrators can add and edit business records. Removal uses each module's existing archive, cancellation, or void workflow to preserve inventory and financial history.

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
