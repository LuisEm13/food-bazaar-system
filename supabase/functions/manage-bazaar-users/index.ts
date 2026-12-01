import { createClient } from 'npm:@supabase/supabase-js@2';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ error: 'Send a POST request.' }, 405);

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const publishableKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !serviceKey || !publishableKey) {
    return reply({ error: 'User management is missing server configuration.' }, 503);
  }
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return reply({ error: 'Sign in to manage users.' }, 401);
  const auth = { autoRefreshToken: false, persistSession: false };
  const service = createClient(url, serviceKey, { auth });
  const caller = createClient(url, publishableKey, { auth, global: { headers: { Authorization: authHeader } } });
  const { data: { user }, error: tokenError } = await service.auth.getUser(authHeader.slice(7));
  if (tokenError || !user) return reply({ error: 'Your session has expired. Sign in again.' }, 401);
  const { data: profile, error: profileError } = await caller.from('profiles').select('role,active').eq('id',user.id).maybeSingle();
  if (profileError || !profile?.active || profile.role !== 'admin' || !user.email_confirmed_at) {
    return reply({ error: 'Only verified, active administrators can manage users.' }, 403);
  }

  const body = await request.json().catch(() => null);
  if (body?.action === 'delete') {
    const id = typeof body.id === 'string' ? body.id.toLowerCase() : '';
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      return reply({ error: 'Choose a valid user.' }, 400);
    }
    if (id === user.id) return reply({ error: 'You cannot delete your own account.' }, 403);

    const { data: target, error: targetError } = await caller.from('profiles').select('id,deleted_at').eq('id', id).maybeSingle();
    if (targetError) return reply({ error: 'Could not verify the selected account. Try again.' }, 503);
    if (!target) return reply({ error: 'This user could not be found.' }, 404);
    if (target.deleted_at) return reply({ id });

    const { error } = await service.auth.admin.deleteUser(id, true);
    if (error) {
      console.error('User deletion failed', { code: error.code, status: error.status });
      return reply({ error: 'The account could not be deleted. Refresh the user list and try again.' }, 409);
    }
    return reply({ id });
  }

  const appUrl = Deno.env.get('BAZAAR_APP_URL');
  if (!appUrl) return reply({ error: 'Account invitations are missing server configuration.' }, 503);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !name || name.length > 120) {
    return reply({ error: 'Enter a valid name and email address.' }, 400);
  }
  const { data, error } = await service.auth.admin.inviteUserByEmail(email, {
    data: { display_name: name },
    redirectTo: new URL('/reset-password',appUrl).href,
  });
  if (error || !data.user) {
    const message = error?.code === 'email_exists' || error?.code === 'user_already_exists' ? 'That account already exists. Review its access in Settings.' : 'Supabase could not send the invitation. Check email provider settings and try again.';
    return reply({ error: message }, error?.code === 'over_email_send_rate_limit' ? 429 : 400);
  }
  const { error: accessError } = await caller.rpc('set_user_access', { p_id:data.user.id, p_role:'admin', p_active:true });
  if (accessError) return reply({ error: 'Supabase sent the invitation. Review the account status in Settings.' }, 409);
  return reply({ id:data.user.id }, 201);
});
