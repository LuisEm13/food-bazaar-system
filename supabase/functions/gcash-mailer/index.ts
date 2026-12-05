import { createClient } from 'npm:@supabase/supabase-js@2';
import { approvalSmtp, env } from '../_shared/approval-smtp.ts';
import { paymentMailer } from './worker.mjs';

const service=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
const {sender,transport}=approvalSmtp();
const configuredSender=/^(?:(?:KKC Food Bazaar|"KKC Food Bazaar")\s*<\s*kkcfoodbazaar@gmail\.com\s*>|kkcfoodbazaar@gmail\.com)$/i.test(sender.trim());
const appUrl=env('BAZAAR_APP_URL') || env('APP_URL');

Deno.serve(paymentMailer({
  secret:env('APPROVAL_WORKER_SECRET'),appUrl,
  claim:async () => {
    const {data,error}=await service.rpc('claim_gcash_notification');
    if (error) throw error;
    return data;
  },
  finish:async (id:string,claim:string,sent:boolean) => {
    const {error}=await service.rpc('finish_gcash_notification',{p_id:id,p_claim:claim,p_sent:sent});
    if (error) throw error;
  },
  send:async (message:{to:string;subject:string;html:string;text:string;messageId:string}) => {
    if (!configuredSender || !transport || !/^https:\/\//.test(appUrl)) throw new Error('Payment SMTP is not configured.');
    const {accepted}=await transport.sendMail({...message,from:{name:'KKC Food Bazaar',address:'kkcfoodbazaar@gmail.com'}});
    if (!accepted.length) throw new Error('SMTP did not confirm acceptance.');
  },
  cleanup:async () => {
    await Promise.all([['orphaned_gcash_proofs','payment-proofs'],['orphaned_gcash_qr_images','payment-qr']].map(async ([fn,bucket]) => {
      const {data,error}=await service.rpc(fn);
      if (error) throw error;
      if (data.length) {
        const {error:removal}=await service.storage.from(bucket).remove(data);
        if (removal) throw removal;
      }
    }));
  },
}));
