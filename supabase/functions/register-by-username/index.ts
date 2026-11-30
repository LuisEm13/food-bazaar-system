import { createClient } from 'npm:@supabase/supabase-js@2';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ error: 'Send a POST request.' }, 405);

  const body = await request.json().catch(() => null);
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) || !name || name.length > 120 || password.length < 8 || password.length > 1024) {
    return reply({ error: 'Enter a valid name, username, and password (at least 8 characters).' }, 400);
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !serviceKey || !publicKey) return reply({ error: 'Account registration is missing server configuration.' }, 503);

  const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };
  const service = createClient(url, serviceKey, { auth });
  const client = createClient(url, publicKey, { auth });
  const email = `${username}@accounts.kkcbazaar.invalid`;
  try {
    const { data: created, error: createError } = await service.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: name, username },
    });
    if (createError || !created.user) {
      const message = createError?.code === 'email_exists' || createError?.code === 'user_already_exists'
        ? 'That username is already taken.'
        : 'Could not create the account. Check the username and try again.';
      return reply({ error: message }, createError?.status === 429 ? 429 : 400);
    }
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      await service.auth.admin.deleteUser(created.user.id);
      return reply({ error: 'Could not finish signing in. Please try creating the account again.' }, 503);
    }
    return reply({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  } catch {
    return reply({ error: 'Account registration is unavailable. Try again in a moment.' }, 503);
  }
});
