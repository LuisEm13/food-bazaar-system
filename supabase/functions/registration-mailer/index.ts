import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@7';
import { registrationMailer } from './worker.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
const appUrl = env('BAZAAR_APP_URL') || env('APP_URL');
const adminEmail = env('APPROVAL_ADMIN_EMAIL').trim().toLowerCase();
const secret = env('APPROVAL_WORKER_SECRET');
const smtpPort = Number(env('APPROVAL_SMTP_PORT') || '465');
const supabaseUrl = env('SUPABASE_URL');
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const smtpHost = env('APPROVAL_SMTP_HOST');
const smtpUser = env('APPROVAL_SMTP_USER');
const smtpPassword = smtpHost === 'smtp.gmail.com'
  ? env('APPROVAL_SMTP_PASSWORD').replace(/\s/g,'')
  : env('APPROVAL_SMTP_PASSWORD');
const sender = env('APPROVAL_SMTP_FROM');
const validUrl = (() => {
  try {
    const url = new URL(appUrl);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))
      && !url.username && !url.password;
  } catch { return false; }
})();
const ready = validUrl && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail) && secret.length >= 32
  && supabaseUrl && serviceKey && smtpHost && [465,2525].includes(smtpPort);

if (!ready) {
  Deno.serve(() => Response.json({ error:'Registration email delivery is not configured.' },
    { status:503, headers:{ 'Cache-Control':'no-store' } }));
} else {
  const service = createClient(supabaseUrl,serviceKey,{ auth:{ persistSession:false, autoRefreshToken:false } });
  const transportOptions = {
    host:smtpHost, port:smtpPort, secure:smtpPort === 465, requireTLS:true,
    connectionTimeout:8000, greetingTimeout:8000, socketTimeout:18000,
  };
  const transport = smtpUser && smtpPassword && sender
    ? nodemailer.createTransport({ ...transportOptions, auth:{ user:smtpUser, pass:smtpPassword } })
    : null;
  Deno.serve(registrationMailer({
    secret,
    config:{ appUrl, adminEmail },
    verify:async () => {
      if (!transport) throw Object.assign(new Error('SMTP credentials are missing.'),{ code:'MISSING_CREDENTIALS' });
      await transport.verify();
    },
    verifyConnection:async () => { await nodemailer.createTransport(transportOptions).verify(); },
    deliveryConfigured:Boolean(transport),
    claim:async (email: string, hash: string) => {
      const { data, error } = await service.rpc('claim_registration_email',{ p_admin_email:email, p_token_hash:hash });
      if (error) throw error;
      return data;
    },
    finish:async (id: string, claim: string, sent: boolean) => {
      const { error } = await service.rpc('finish_registration_email',{ p_id:id, p_claim:claim, p_sent:sent });
      if (error) throw error;
    },
    send:async (message: { to:string; subject:string; html:string; text:string }) => {
      if (!transport) throw new Error('SMTP credentials are missing.');
      const result = await transport.sendMail({ from:sender, ...message });
      if (!result.accepted.length) throw new Error('The SMTP server did not accept the message.');
    },
  }));
}
