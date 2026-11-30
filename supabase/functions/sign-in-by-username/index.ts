import { createClient } from 'npm:@supabase/supabase-js@2';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
};

function reply(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply({ error: 'Send a POST request.' }, 405);

  const body = await request.json().catch(() => null);
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username) || !password || password.length > 1024) {
    return reply({ error: 'Enter a valid username and password.' }, 400);
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY');
  const unavailable = { error: 'Sign-in is unavailable. Try again in a moment.' };
  if (!url || !serviceKey || !publicKey) return reply(unavailable, 503);

  const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };
  const service = createClient(url, serviceKey, { auth });
  const client = createClient(url, publicKey, { auth });
  try {
    const { data: account, error: lookupError } = await service.from('profiles')
      .select('id,account_email').eq('username', username).maybeSingle();
    if (['PGRST205', '42P01', '42703'].includes(lookupError?.code ?? '')) {
      return reply({ error: 'Username sign-in needs the database schema and username migration. See the project README.' }, 503);
    }
    if (lookupError) return reply(unavailable, 503);
    if (!account?.account_email) return reply({ error: 'Incorrect username or password.' }, 401);

    const { data, error } = await client.auth.signInWithPassword({ email: account.account_email, password });
    if (error?.status === 429) return reply({ error: 'Too many sign-in attempts. Try again later.' }, 429);
    if (error || !data.session || data.user?.id !== account.id) {
      return reply({ error: 'Incorrect username or password.' }, 401);
    }
    const { access_token, refresh_token } = data.session;
    return reply({ access_token, refresh_token }, 200);
  } catch {
    return reply(unavailable, 503);
  }
});
