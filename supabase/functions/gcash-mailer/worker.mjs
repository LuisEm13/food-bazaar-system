const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g,(char) =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const manila = new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
const dateFormat = new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeZone:'Asia/Manila'});
const currency = new Intl.NumberFormat('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});
const digest = async (token) => new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));

export function renderPaymentEmail(job,appUrl) {
  const base=new URL(appUrl);
  base.pathname=base.pathname.replace(/\/?$/,'/');
  base.search='';
  base.hash='';
  const url=new URL('payments',base);
  url.search=new URLSearchParams({tab:'submissions',submission:job.id}).toString();
  const amount=currency.format(Number(job.amount));
  const details=[
    ['Customer',job.name],
    ['Bazaar',job.dates.map(date=>dateFormat.format(new Date(date+'T12:00:00+08:00'))).join(', ')],
    ['Payment method','GCash'],['Outstanding when submitted','PHP '+currency.format(Number(job.outstanding))],
    ['Submitted',manila.format(new Date(job.created_at))+' (Manila time)'],
    ['Status','Pending Verification'],['Submission ID',job.id],['Screenshot','Uploaded'],
  ];
  const reminder='Buksan ang dashboard at tingnan ang aktuwal na transaksyon sa opisyal na GCash account bago kumpirmahin ang bayad.';
  const text='May Bagong Isinumiteng Bayad!\nPHP '+amount+'\n'+details.map(([label,value])=>label+': '+value).join('\n')+'\n\nSuriin ang Bayad: '+url.href+'\n'+reminder;
  const rows=details.map(([label,value])=>'<tr><td style="padding:5px 10px 5px 0;color:#6b493a;vertical-align:top">'+escapeHtml(label)+'</td><td style="padding:5px 0;overflow-wrap:anywhere">'+escapeHtml(value)+'</td></tr>').join('');
  const html='<!doctype html><html lang="fil"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
    +'<body style="margin:0;background:#FDF6E4;color:#28211d;font:15px/1.5 Arial,sans-serif"><table role="presentation" width="100%"><tr><td align="center" style="padding:16px 8px">'
    +'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff">'
    +'<tr><td style="padding:16px;background:#AD1014;color:#fff;border-top:5px solid #F5BB0C;font-weight:bold">KKC Food Bazaar</td></tr>'
    +'<tr><td style="padding:18px"><h1 style="font-size:22px;color:#AD1014;margin:0">May Bagong Isinumiteng Bayad!</h1>'
    +'<p style="font-size:30px;font-weight:bold;margin:8px 0 16px">PHP '+escapeHtml(amount)+'</p><table width="100%" cellpadding="0" cellspacing="0">'+rows+'</table>'
    +'<p style="margin:18px 0"><a href="'+escapeHtml(url.href)+'" style="display:inline-block;padding:12px 18px;background:#F5BB0C;color:#281900;border-radius:8px;text-decoration:none;font-weight:bold">Suriin ang Bayad</a></p>'
    +'<p style="margin:0">'+escapeHtml(reminder)+'</p></td></tr><tr><td style="padding:12px 18px;background:#AD1014;color:#fff">KKC Food Bazaar</td></tr></table></td></tr></table></body></html>';
  return { to:job.recipient,subject:'New Payment Submission — PHP '+amount+' | KKC Food Bazaar',html,text,
    messageId:'<payment-'+job.id+'@kkcfoodbazaar.vercel.app>' };
}

export function paymentMailer({secret,appUrl,claim,finish,send,cleanup}) {
  const expected=digest(secret);
  return async (request) => {
    const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
    if (request.method!=='POST') return reply({error:'Use POST.'},405);
    const header=request.headers.get('Authorization') ?? '';
    if (!header.startsWith('Bearer ') || header.length>256 || secret.length<32) return reply({error:'Unauthorized.'},401);
    const [left,right]=await Promise.all([digest(header.slice(7)),expected]);
    let delta=0;
    left.forEach((byte,index)=>{delta|=byte^right[index];});
    if (delta) return reply({error:'Unauthorized.'},401);
    const deadline=Date.now()+45000;
    let accepted=0;
    let processed=0;
    try {
      for (;processed<3 && Date.now()<deadline;processed++) {
        const job=await claim();
        if (!job) break;
        let sent=false;
        try { await send(renderPaymentEmail(job,appUrl)); sent=true; accepted++; }
        catch { console.warn('Payment notification SMTP attempt failed.'); }
        await finish(job.id,job.claim,sent);
      }
      // Run orphan cleanup periodically, including when there are no messages.
      if (new Date().getUTCMinutes()%15===0) await cleanup();
      return reply({processed,smtpAccepted:accepted});
    } catch {
      console.error('Payment mailer could not process its queue.');
      return reply({error:'The payment email queue is unavailable.'},503);
    }
  };
}
