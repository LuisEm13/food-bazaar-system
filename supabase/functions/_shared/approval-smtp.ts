import nodemailer from 'npm:nodemailer@7';

export const env = (name: string) => Deno.env.get(name) ?? '';

export function approvalSmtp() {
  const host=env('APPROVAL_SMTP_HOST');
  const port=Number(env('APPROVAL_SMTP_PORT') || '465');
  const user=env('APPROVAL_SMTP_USER');
  const configuredPassword=env('APPROVAL_SMTP_PASSWORD');
  const pass=host==='smtp.gmail.com' ? configuredPassword.replace(/\s/g,'') : configuredPassword;
  const sender=env('APPROVAL_SMTP_FROM');
  const options={host,port,secure:port===465,requireTLS:true,connectionTimeout:8000,greetingTimeout:8000,socketTimeout:18000};
  const transport=host && [465,2525].includes(port) && user && pass && sender ? nodemailer.createTransport({...options,auth:{user,pass}}) : null;
  return {host,port,sender,transport,verifyConnection:() => nodemailer.createTransport(options).verify()};
}
