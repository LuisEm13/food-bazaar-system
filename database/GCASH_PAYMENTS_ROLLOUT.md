# GCash proof of payment rollout

## Deploy after production approval

1. Apply [20261205120000_gcash_payment_submissions.sql](migrations/20261205120000_gcash_payment_submissions.sql) to the linked Supabase project through MCP `apply_migration` or the Supabase SQL Editor. The migration assumes the existing budget and registration migrations are already applied.
2. Deploy the two new Edge Functions to the linked Supabase project.

   ```sh
   supabase functions deploy gcash-payments gcash-mailer --remote=<project-ref> --use-api --no-verify-jwt --yes
   ```

3. Apply [schedule_gcash_mailer.sql](schedule_gcash_mailer.sql). The job polls once per minute and also removes abandoned files. It reuses the existing registration mailer's Vault entries and requires `pg_cron` and `pg_net`.
4. Deploy the approved frontend changes from `main` to Vercel.
5. In **Settings → Payment Settings**, upload the supplied `Gcash QR Code.png`. Scan it in GCash and check that the recipient matches the official account before enabling submissions. Enter the account name, add any instructions, and enable online submissions. The QR image is managed through Storage and can be replaced or removed from Settings.
6. Enable payment email notifications and set the administrator's authorized recipient.

For the direct payment update, apply [20261206090000_direct_gcash_payment.sql](migrations/20261206090000_direct_gcash_payment.sql) before deploying the updated frontend from `main`. The existing Edge Functions support the new upload sessions.

For inline payment status, apply [20261207100000_customer_payment_status.sql](migrations/20261207100000_customer_payment_status.sql) before deploying from `main`. The Vercel payment-status function reads the existing `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` environment variables. It does not require a service-role key or changes to the deployed mailer.

The account approval mailer already deployed can keep running during this rollout. The repository's registration mailer now imports the same SMTP helper as the new worker. Its templates, outbox, endpoint, and secrets are unchanged. Supabase Auth SMTP requires no changes.

## Configuration

| Location | Name | Use |
|---|---|---|
| Supabase Edge Functions | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase-provided runtime values used by the Edge Functions. The service role stays on the server. |
| Supabase Edge Functions | `BAZAAR_APP_URL` or `APP_URL` | Vercel site URL. Used for email links and browser origin checks. |
| Supabase Edge Functions | `APPROVAL_SMTP_HOST`, `APPROVAL_SMTP_PORT`, `APPROVAL_SMTP_USER`, `APPROVAL_SMTP_PASSWORD`, `APPROVAL_SMTP_FROM` | Existing SMTP settings. Keep Gmail on `smtp.gmail.com`, implicit TLS port `465`, with the verified sender `KKC Food Bazaar <kkcfoodbazaar@gmail.com>`. [Supabase Edge Functions limits](https://supabase.com/docs/guides/functions/limits) |
| Supabase Edge Functions | `APPROVAL_WORKER_SECRET` | Authenticates the existing registration worker and the new payment worker. |
| Supabase Vault | `kkc_project_url`, `kkc_registration_worker_secret` | Existing scheduler values. The worker secret matches the Edge Function secret. |
| App settings | Notification recipient | Administrator-managed destination. The sender stays `kkcfoodbazaar@gmail.com`. |

The private `payment-proofs` and `payment-qr` buckets accept JPEG, PNG, and WebP files up to 5 MB. The upload function checks the size and image structure before storage. Proofs use random paths and are available to verified administrators through 60-second signed URLs. Check My Balance remembers recent payment receipts for up to 90 days in first-party `HttpOnly` cookies. The database matches each receipt to the selected balance record before returning its status.

## Verification and exception handling

- Selecting a balance in the public checker lets **Magbayad Dito** open the QR and issue a 15-minute session for submitting proof against that balance. On a new device, an administrator can use **Copy private recovery link** from the submission details after confirming the customer's identity. Opening the link saves access on that browser. Confirm the actual payment before posting credit.
- Verify the actual funds in official GCash transaction history and enter the verified transaction reference when available. The same normalized reference cannot be credited through both the proof workflow and the manual payment workflow. Empty references are supported.
- Review the oldest-first breakdown before confirming. The database checks the outstanding balances from the time of submission again and posts allocations atomically. Orders created later are outside that submission's scope. Date-based bazaar payments and imported debt collections keep their original source links and actual receipt date. A single verified transfer can therefore appear as several allocation rows without double counting.
- If the amount exceeds eligible balances or the customer already paid, use **Reconcile Payment** to record the amount, date, reference, and investigation note. Resolve the discrepancy in official GCash history before approving an eligible amount. A reconciliation note alone posts no money. Any excess refund or other settlement happens outside this workflow and should be documented before approval.
- For a failed notification, check **Payment Settings** and the `gcash-mailer` Edge Function logs, then use **Retry notification**. SMTP acceptance is the status recorded by the app. Confirm inbox delivery separately. The worker does not email screenshots and requires the administrator to sign in through the review link.

The payment flow is disabled until an administrator configures the official QR image and account name. Local SMTP tests use an injected simulated transport. Verify real Gmail sender, recipient, inbox rendering, and delivery during an approved staged rollout.

## Local checks

- `npm run build` and `npm run lint`
- `node scripts/test-date-bazaars.mjs` covers migration replay and the GCash financial workflow with PostgreSQL fixtures.
- `node scripts/test-realtime-orders-db.mjs` uses a disposable PostgreSQL server and two connections to verify that concurrent approvals post one payment.
- `node scripts/test-gcash-delivery.mjs` exercises the image checks, HTML email, worker authorization, SMTP failure, and retry logic.
- `node scripts/test-gcash-ui.mjs` uses a preview build and a mocked backend to test the customer and administrator flows in Chromium.

The local mobile benchmark used three runs per build, mocked Supabase responses, and emulated network latency. It measured 13 Login requests and 10 Dashboard API requests before and after. Login image transfer remained 86,664 bytes. Median Login readiness was 984 ms before and 987 ms after. The total gzip size of all JavaScript chunks increased from 408,325 to 420,819 bytes, including the new lazy-loaded components. Production timings and live Gmail inbox delivery were outside this local test.

## Changed areas

| Area | Files |
|---|---|
| Customer payment | `src/pages/CustomerBalance.jsx`, `src/components/CustomerGcashDialog.jsx`, `src/pages/Customers.jsx` |
| Administrator verification and settings | `src/pages/Payments.jsx`, `src/components/GcashSubmissions.jsx`, `src/pages/Settings.jsx`, `src/components/GcashSettings.jsx`, `src/components/ProtectedRoute.jsx` |
| History, presentation, and API | `src/pages/BazaarHistory.jsx`, `src/services/gcashService.js`, `src/services/api.js`, `src/index.css`, `src/localization/fil.js` |
| Database and scheduled work | `database/migrations/20261205120000_gcash_payment_submissions.sql`, `database/schedule_gcash_mailer.sql` |
| Edge Functions | `supabase/config.toml`, `supabase/functions/gcash-payments/`, `supabase/functions/gcash-mailer/`, `supabase/functions/_shared/approval-smtp.ts`, `supabase/functions/registration-mailer/index.ts` |
| Tests | `scripts/test-gcash-*`, `scripts/test-date-bazaars.mjs`, `scripts/test-db-bootstrap.mjs`, `scripts/test-realtime-orders-db.mjs` |
