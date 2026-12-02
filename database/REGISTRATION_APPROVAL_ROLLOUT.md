# Account registration approval rollout

## Deploy in this order

1. Enable **Confirm email** in Supabase Auth and retain the current verification and recovery SMTP setup. Confirm that the deployed frontend's `/auth/callback` and `/reset-password` URLs are in the Auth redirect allowlist. Include the repository prefix when using GitHub Pages.
2. Deploy the updated `manage-bazaar-users` Edge Function before running the migration. The updated function requires the new super administrator permission check. User removal will be temporarily unavailable until the migration is installed. The previous function granted removal permissions to ordinary administrators.
3. Apply [the registration approval migration](migrations/20261202102000_registration_approval.sql) through the project's normal migration process or Supabase SQL Editor. It preserves existing active accounts and roles. It chooses the oldest active, verified administrator as the first super administrator. Existing accepted accounts have no historical approval time to display. Existing inactive registrations are available for manual review or reactivation as applicable.
4. Check that the intended recipient is a verified super administrator. If the migration selected a different owner, the database owner can appoint the intended existing verified administrator using the SQL below. For a fresh project with no existing administrator, first create and verify a trusted owner through Supabase Auth, then run the SQL. The current super administrator can manage additional privileged accounts through User Management.
5. Configure the Edge Function secrets and deploy `registration-mailer`. Enable `pg_cron` and `pg_net` in Supabase, add the two required Vault entries, then run [the schedule script](schedule_registration_mailer.sql). It polls the email queue every minute. Keep the existing Auth SMTP configuration in place.
6. Publish the frontend using the existing Vercel integration. For GitHub Pages, run `npm run deploy` with the standard published environment. The build prepares direct route entry pages for the email links and auth callbacks. Use an approved test account to verify the end-to-end email flow before sharing signup.

```sql
-- Run as the database owner with the verified owner's actual email.
update public.profiles p
set role='admin', active=true, approval_status='approved', is_super_admin=true,
    approved_at=coalesce(p.approved_at,now())
from auth.users u
where u.id=p.id and p.deleted_at is null and u.deleted_at is null
  and u.email_confirmed_at is not null and not u.is_anonymous
  and lower(u.email)=lower('verified-owner@example.com')
returning p.id;
```

## Edge Function configuration

Set the following in **Supabase → Edge Functions → Secrets**. The frontend keeps its existing Supabase public key and URL.

| Setting | Value |
| --- | --- |
| `BAZAAR_APP_URL` | The public frontend base URL. Include the repository prefix on GitHub Pages. The worker also accepts `APP_URL`. |
| `APPROVAL_ADMIN_EMAIL` | The email of an active, verified super administrator. Review links are bound to this account. |
| `APPROVAL_WORKER_SECRET` | A random secret of at least 32 characters for scheduled requests. Use the same value for `kkc_registration_worker_secret` in Vault. |
| `APPROVAL_SMTP_HOST`, `APPROVAL_SMTP_PORT` | Use the same provider as signup and password recovery. Set port 465 for implicit TLS or 2525 if the provider offers STARTTLS there. Hosted Supabase Edge Functions block SMTP ports 25 and 587. |
| `APPROVAL_SMTP_USER`, `APPROVAL_SMTP_PASSWORD` | SMTP credentials from that provider. Edge Functions do not inherit the separate Supabase Auth SMTP configuration. |
| `APPROVAL_SMTP_FROM` | The verified sender and display name, for example `KKC Food Bazaar <no-reply@example.com>`. |

The worker uses the Supabase URL and service role key provided by its runtime. Keep all SMTP and worker credentials out of the frontend and source control. Disable the SMTP provider's click tracking for these messages so it preserves the review link fragment. [Supabase Custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [Edge Function limits](https://supabase.com/docs/guides/functions/limits)

Add `kkc_project_url` and `kkc_registration_worker_secret` in **Database → Vault**. Use the Supabase project URL and the same random secret configured for the worker. Deploy the worker with JWT verification set to false as in `supabase/config.toml`. The endpoint verifies its own worker secret on every request. Deploy `manage-bazaar-users` with its existing verified JWT configuration.

```sh
supabase functions deploy manage-bazaar-users --project-ref YOUR_PROJECT_REF
supabase functions deploy registration-mailer --project-ref YOUR_PROJECT_REF
```

If a message fails, the worker retries after five and fifteen minutes. The account stays in its current state, and the administrator can use **View Account Details** to check delivery and **Resend Approval Email** to retry. SMTP acceptance is recorded as sent. Final delivery still depends on the provider and recipient inbox. A fresh review link invalidates the previous one.

## API and data changes

- Native Supabase Auth still handles signup, login, verification, and password recovery.
- The frontend adds `/account-pending`, `/account-approval`, and `/users`. The email link uses a URL fragment for its token. Only a signed-in super administrator matching the token recipient can preview it and confirm a decision. Opening the link cannot change account status.
- Authenticated super administrator RPCs are `POST /rest/v1/rpc/review_registration_token`, `manage_registration`, `pending_registration_count`, and `registration_delivery_status`. Mutations stay on POST. The existing `manage-bazaar-users` function uses the same authority check for removal.
- `POST /functions/v1/registration-mailer` is restricted to the scheduled worker secret. Its claim and delivery RPCs are restricted to the service role. The mail queue has per-request resend cooldowns and a global processing limit. Original signup attempts use Supabase Auth rate limits.
- The migration adds approval, reviewer, role, and session revocation fields to profiles, plus two private tables for the email queue and token hashes. Tokens are generated from 32 random bytes, expire after 24 hours, and are discarded on decision or resend. Profile changes use the existing audit log. Removing the last active super administrator's access is blocked.
- Pending, rejected, and suspended sessions can read their own status but cannot access management data. Suspension revokes Supabase sessions and blocks old session tokens at the database gate. Reactivation requires a new login. The public Customer Balance Checker remains available under its own setting.

## Verify the release

Run `npm run lint`, `npm run build`, `node scripts/test-date-bazaars.mjs`, and `node scripts/test-registration-mailer.mjs`. With the fixture server and Playwright settings in [the bazaar testing guide](DATE_BAZAAR_ROLLOUT.md#testing), run `node scripts/test-registration-approval-ui.mjs` at the default mobile width and at `KKC_UI_WIDTH=1440`. Run `node scripts/test-public-balance-ui.mjs` to check the public flow.

The automated worker test uses a simulated mail transport. After configuring SMTP in the target environment, register an authorized test email, confirm that the configured super administrator receives the review request, and verify that the applicant receives the resulting approval or rejection notification. Check the Edge Function logs and User Management delivery status if either message is missing.
