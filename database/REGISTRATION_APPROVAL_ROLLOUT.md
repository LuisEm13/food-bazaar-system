# Account registration approval rollout

## Deploy in this order

1. Enable **Confirm email** in Supabase Auth and retain the current verification and recovery SMTP setup. Confirm that the deployed frontend's `/auth/callback` and `/reset-password` URLs are in the Auth redirect allowlist. Include the repository prefix when using GitHub Pages.
2. Set the Edge Function secrets and Vault entries listed below, enable `pg_cron` and `pg_net`, and deploy `registration-mailer`. Run the SMTP readiness query below. Confirm it returns `smtpReady: true` before activating approval so new requests can reach the administrator.
3. Deploy the updated `manage-bazaar-users` Edge Function just before the migration. User removal will be temporarily unavailable until the new RPC is installed.
4. Apply [the registration approval migration](migrations/20261202102000_registration_approval.sql) through the project's normal migration process or Supabase SQL Editor. It preserves active accounts and roles and chooses the oldest active, verified administrator as the first super administrator. Existing accepted accounts have no historical approval time to display.
5. Check that the intended recipient is a verified super administrator. If the migration selected a different owner, the database owner can appoint the intended existing verified administrator using the SQL below. For a fresh project with no existing administrator, first create and verify a trusted owner through Supabase Auth, then run the SQL.
6. Run [the schedule script](schedule_registration_mailer.sql) to process mail every minute. Publish the frontend using Vercel or run `npm run deploy` for GitHub Pages. Verify delivery with a controlled test registration.

For the Review Account email update on an existing deployment, publish the frontend before redeploying `registration-mailer`. The existing approval and rejection links continue to work until they expire.

For automatic dashboard redirection, apply [the session preservation migration](migrations/20261207110000_preserve_pending_approval_sessions.sql) before publishing the frontend. It keeps valid sessions at first approval. The browser refreshes its own profile while the pending page is visible, using the existing profile RLS policy. Sessions revoked before the migration require a fresh sign-in.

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
| `BAZAAR_APP_URL` | `https://kkcfoodbazaar.vercel.app` for production. Include the repository prefix if deploying to GitHub Pages. The worker also accepts `APP_URL`. |
| `APPROVAL_ADMIN_EMAIL` | The email of an active, verified super administrator. Review links are bound to this account. |
| `APPROVAL_WORKER_SECRET` | A random secret of at least 32 characters for scheduled requests. Use the same value for `kkc_registration_worker_secret` in Vault. |
| `APPROVAL_SMTP_HOST`, `APPROVAL_SMTP_PORT` | `smtp.gmail.com` and `465` for Gmail with implicit TLS. Port `2525` is available for providers that offer STARTTLS there. Hosted Supabase Edge Functions block SMTP ports 25 and 587. |
| `APPROVAL_SMTP_USER`, `APPROVAL_SMTP_PASSWORD` | The full sender Gmail address and a fresh Google App Password. Edge Functions do not inherit the separate Supabase Auth SMTP configuration. |
| `APPROVAL_SMTP_FROM` | The verified sender and display name, for example `KKC Food Bazaar <no-reply@example.com>`. |

The runtime injects `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Keep the frontend environment limited to the Vite Supabase URL and publishable key. If an app password appeared in an IDE share, chat, or Git, revoke it and create a new one. If that same password was used for Auth mail, replace it in Auth SMTP settings too. Disable the provider's click tracking so it preserves the review link fragment. If the hosted runtime cannot use your SMTP server, use an HTTPS provider such as Resend and a verified sender domain. [Edge Function limits](https://supabase.com/docs/guides/functions/limits) · [Supabase Resend example](https://supabase.com/docs/guides/functions/examples/send-emails) · [Google App Passwords](https://support.google.com/mail/answer/185833)

Add `kkc_project_url` and `kkc_registration_worker_secret` in **Database → Vault**. Use the Supabase project URL and the same random secret configured for the worker. Deploy the worker with JWT verification set to false as in `supabase/config.toml`. The endpoint verifies its own worker secret on every request. Deploy `manage-bazaar-users` with its existing verified JWT configuration.

```sh
supabase functions deploy registration-mailer --use-api --no-verify-jwt --remote=qtoifsyqawvqvbdagodx --yes
supabase functions deploy manage-bazaar-users --use-api --remote=qtoifsyqawvqvbdagodx --yes
```

Enable the required extensions before running the probe or scheduler:

```sql
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
```

Run the authenticated SMTP probe from SQL Editor without printing any secret. Run the response query separately after the request completes, using the returned request ID. The probe sends no email. Set the header to `verify-connection` to check only the TLS connection and SMTP handshake. Use `test-delivery` to send one test to the configured administrator. A response with `smtpAccepted: true` means the mail server accepted it. Check the administrator's inbox or Spam to confirm receipt.

```sql
select net.http_post(
  url := rtrim(project.decrypted_secret,'/') || '/functions/v1/registration-mailer',
  headers := jsonb_build_object(
    'Content-Type','application/json',
    'Authorization','Bearer ' || worker.decrypted_secret,
    'x-registration-worker','verify-smtp'
  ),
  body := '{}'::jsonb,
  timeout_milliseconds := 35000
) as request_id
from vault.decrypted_secrets project cross join vault.decrypted_secrets worker
where project.name='kkc_project_url'
  and worker.name='kkc_registration_worker_secret';

-- Replace 123 with the request ID above.
select status_code, timed_out, content from net._http_response where id=123;
```

If a message fails, the worker retries after five and fifteen minutes. The account stays in its current state, and the administrator can use **View Account Details** to check delivery and **Resend Approval Email** to retry. SMTP acceptance is recorded as sent. Final delivery still depends on the provider and recipient inbox. A fresh review link invalidates the previous one.

## API and data changes

- Native Supabase Auth still handles signup, login, verification, and password recovery.
- The frontend adds `/account-pending`, `/account-approval`, and `/users`. The email link uses a URL fragment for its token. Only a signed-in super administrator matching the token recipient can preview it and confirm a decision. Opening the link cannot change account status.
- Authenticated super administrator RPCs are `POST /rest/v1/rpc/review_registration_token`, `manage_registration`, `pending_registration_count`, and `registration_delivery_status`. Mutations stay on POST. The existing `manage-bazaar-users` function uses the same authority check for removal.
- `POST /functions/v1/registration-mailer` is restricted to the scheduled worker secret. Its claim and delivery RPCs are restricted to the service role. The mail queue has per-request resend cooldowns and a global processing limit. Original signup attempts use Supabase Auth rate limits.
- The migration adds approval, reviewer, role, and session revocation fields to profiles, plus private tables for email jobs and token hashes. Tokens are generated from 32 random bytes, expire after 24 hours, and are discarded on decision, resend, or a change to the applicant's email. Profile changes use the existing audit log. Removing the last active super administrator's access is blocked.
- Existing operational RLS policies use `bazaar_private.member()` and `bazaar_private.admin()`. The migration changes those helpers so a valid Auth session still needs an approved, active profile and a verified email. The updated `bazaar_profile_read` policy permits self-read and super administrator access. `bazaar_admin_read` hides approval audit entries from ordinary administrators. The migration revokes the old `set_user_access` RPC from browser roles.
- Suspension revokes Supabase sessions and blocks old session tokens at the database gate. Reactivation requires a new login. The public Customer Balance Checker retains its own setting and anonymous RPC grants.

## Verify the release

Run `npm run lint`, `npm run build`, `node scripts/test-date-bazaars.mjs`, and `node scripts/test-registration-mailer.mjs`. With the fixture server and Playwright settings in [the bazaar testing guide](DATE_BAZAAR_ROLLOUT.md#testing), run `node scripts/test-registration-approval-ui.mjs` at the default mobile width and at `KKC_UI_WIDTH=1440`. Run `node scripts/test-public-balance-ui.mjs` to check the public flow.

The automated worker test uses a simulated mail transport. After configuring SMTP in the target environment, register an authorized test email, confirm that the configured super administrator receives the review request, and verify that the applicant receives the resulting approval or rejection notification. Check the Edge Function logs and User Management delivery status if either message is missing.

## Verified account deletion

Deploy the updated `manage-bazaar-users` Edge Function with both `index.ts` and `delete-account.mjs`. Apply [the deletion migration](migrations/20261202103000_verified_user_deletion.sql), then publish the frontend. The function rejects deletion requests until the migration is installed. The migration does not automatically delete any accounts.

**Delete user** requires an active super administrator and blocks self-deletion and deletion of all super administrators. The Edge Function calls Supabase Auth Admin for a hard delete. The Auth database trigger clears approval jobs, tokens, and signup links in the same transaction. The signup row and its enabled or revoked state are retained. A profile with historical references is detached and anonymized. Accounts that own Storage objects must transfer ownership before deletion. The Edge Function returns success only after a server-side check confirms that Auth, sessions, and signup and approval references are gone, and that the profile is gone or anonymized.

Older soft-deleted accounts appear as **Deletion incomplete**. **Finish deletion** runs the same checks. Validate in staging or with a separately authorized test account. Verify its email, approve it, sign in, delete it through User Management, then check Supabase Auth, the profile, sessions, and signup link. Confirm that fresh registration with an eligible address starts as Pending Staff. Run `node scripts/test-date-bazaars.mjs`, `node scripts/test-user-deletion-edge.mjs`, and the browser test described above for the isolated coverage.
