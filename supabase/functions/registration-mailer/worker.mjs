const subjects = {
  request: "New Account Approval Request | KKC's Food Bazaar",
  approved: "Your Account Has Been Approved | KKC's Food Bazaar",
  rejected: "Account Registration Update | KKC's Food Bazaar",
};
const manila = new Intl.DateTimeFormat('en-PH', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Manila' });
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g,(char) =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const asHex = (bytes) => Array.from(bytes,(byte) => byte.toString(16).padStart(2,'0')).join('');
const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));

function appLink(app, route) {
  const base = new URL(app);
  base.pathname = base.pathname.replace(/\/?$/,'/');
  base.search = '';
  base.hash = '';
  return new URL(route,base);
}

function actionLink(app, action, token) {
  const link = appLink(app,'account-approval');
  link.hash = new URLSearchParams({ action, token }).toString();
  return link.href;
}

function button(href, label, variant) {
  const colors = variant === 'red'
    ? 'background:#fff;color:#8d0d13;border:1px solid #8d0d13'
    : variant === 'green' ? 'background:#17613b;color:#fff;border:1px solid #17613b' : 'background:#f5bb0c;color:#26190a;border:1px solid #e3a800';
  return '<a href="' + escapeHtml(href) + '" style="display:inline-block;margin:6px 8px 6px 0;padding:12px 16px;border-radius:8px;font-weight:bold;text-decoration:none;' + colors + '">' + label + '</a>';
}

export function renderRegistrationEmail(job, config, token) {
  const { appUrl, adminEmail } = config;
  const name = escapeHtml(job.name);
  const login = appLink(appUrl,'login').href;
  const registered = manila.format(new Date(job.created_at)) + ' (Manila time)';
  const heading = job.kind === 'request' ? 'New account approval request' : job.kind === 'approved' ? 'Your account is approved' : 'Account registration update';
  let text;
  let content;
  if (job.kind === 'request') {
    const approve = actionLink(appUrl,'approve',token);
    const reject = actionLink(appUrl,'reject',token);
    text = 'Name: ' + job.name + '\nEmail: ' + job.email + '\nRegistered: ' + registered + '\nStatus: Pending\n\nApprove Account: ' + approve
      + '\nReject Request: ' + reject + '\n\nSign in to confirm your decision. The links expire after 24 hours.';
    content = '<p>A new registration needs your review.</p><p><strong>Name</strong> ' + name + '<br><strong>Email</strong> ' + escapeHtml(job.email)
      + '<br><strong>Registered</strong> ' + escapeHtml(registered) + '<br><strong>Status</strong> Pending</p>'
      + button(approve,'Approve Account','green') + button(reject,'Reject Request','red')
      + '<p>Sign in to confirm your decision. These links expire after 24 hours.</p>';
  } else if (job.kind === 'approved') {
    const copy = "Good news! Your account has been approved by the administrator. You can now sign in to the KKC's Food Bazaar Management System.";
    const verification = 'If you have not verified your email yet, open the verification email first.';
    text = 'Hi ' + job.name + ',\n\n' + copy + '\n' + verification + '\n\nSign In: ' + login;
    content = '<p>Hi ' + name + ',</p><p>' + escapeHtml(copy) + '</p><p>' + verification + '</p>' + button(login,'Sign In','gold');
  } else {
    const copy = 'Your account registration was not approved. Please contact the administrator for assistance.';
    text = 'Hi ' + job.name + ',\n\n' + copy + (job.reason ? '\nReason: ' + job.reason : '');
    content = '<p>Hi ' + name + ',</p><p>' + copy + '</p>' + (job.reason ? '<p><strong>Reason</strong> ' + escapeHtml(job.reason) + '</p>' : '');
  }
  return {
    to:job.kind === 'request' ? adminEmail : job.email,
    subject:subjects[job.kind],
    text,
    html:'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'
      + '<body style="margin:0;background:#fdf6e4;color:#27211c;font:16px/1.55 Arial,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px">'
      + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #ebdfd4;border-radius:12px">'
      + '<tr><td style="padding:17px 24px;background:#8d0d13;color:#fff4cf;font-size:19px;font-weight:bold">KKC\'s Food Bazaar</td></tr>'
      + '<tr><td style="padding:18px 24px 24px"><h1 style="font-size:23px;line-height:1.25;color:#8d0d13">' + heading + '</h1>' + content + '</td></tr>'
      + '</table></td></tr></table></body></html>',
  };
}

function reply(status, body) {
  return Response.json(body,{ status, headers:{ 'Cache-Control':'no-store' } });
}

export function registrationMailer({ secret, config, claim, finish, send, verify, verifyConnection, deliveryConfigured }) {
  const expected = digest(secret);
  return async (request) => {
    if (request.method !== 'POST') return reply(405,{ error:'Use POST.' });
    const header = request.headers.get('Authorization') ?? '';
    if (header.length > 256 || !header.startsWith('Bearer ')) return reply(401,{ error:'Unauthorized.' });
    const provided = await digest(header.slice(7));
    const expectedDigest = await expected;
    let difference = 0;
    for (let i = 0; i < provided.length; i++) difference |= provided[i] ^ expectedDigest[i];
    if (difference !== 0) return reply(401,{ error:'Unauthorized.' });
    const mode = request.headers.get('x-registration-worker');
    if (mode === 'verify-smtp' || mode === 'verify-connection') {
      const checkConnection = mode === 'verify-connection';
      try {
        await (checkConnection ? verifyConnection() : verify());
        return reply(200,checkConnection ? { smtpReachable:true } : { smtpReady:true, appUrl:config.appUrl });
      } catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,25}$/.test(error.code) ? error.code : 'UNKNOWN';
        return reply(503,checkConnection ? { smtpReachable:false, code } : { smtpReady:false, code });
      }
    }
    if (!deliveryConfigured) return reply(503,{ error:'Registration email delivery is not configured.' });
    if (mode === 'test-delivery') {
      const text = 'The KKC Food Bazaar registration mailer sent this test. No account action is required.';
      try {
        await send({
          to:config.adminEmail,
          subject:'KKC Food Bazaar registration mailer test',
          text,
          html:'<p>' + text + '</p>',
        });
        return reply(200,{ smtpAccepted:true });
      } catch {
        return reply(503,{ smtpAccepted:false });
      }
    }
    const deadline = Date.now() + 50_000;
    let processed = 0;
    try {
      while (processed < 4 && Date.now() < deadline) {
        const token = asHex(crypto.getRandomValues(new Uint8Array(32)));
        const job = await claim(config.adminEmail,asHex(await digest(token)));
        if (!job) break;
        let sent = false;
        try {
          await send(renderRegistrationEmail(job,config,token));
          sent = true;
        } catch {
          // The provider error may contain addresses or other message data.
          console.warn('Registration email delivery failed.');
        }
        await finish(job.id,job.claim_id,sent);
        processed++;
      }
      return reply(200,{ processed });
    } catch {
      console.error('Registration email worker could not update the outbox.');
      return reply(503,{ error:'The registration email queue is unavailable.' });
    }
  };
}
