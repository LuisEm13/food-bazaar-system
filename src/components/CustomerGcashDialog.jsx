import { useEffect, useRef, useState } from 'react';
import { Download, ImageUp } from 'lucide-react';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { appUrl } from '../lib/supabase';
import { gcashEnabled, gcashStatus, openPayment, paymentImage } from '../services/gcashService';
import { money } from '../utils/formatCurrency';
import { dateTime } from '../utils/formatDate';
import { Dialog } from './ConfirmDialog';
import { Details, Field, FormDialog } from './Ui';

const steps = ['Scan or save the GCash QR code.','Pay using GCash.','Enter the amount you paid.',
  'Upload the payment screenshot.','Submit the payment for verification.'];
const maxBytes=5*1024*1024;
const imageTypes=['image/jpeg','image/png','image/webp'];
const paymentStatuses={pending:'Pending Verification',approved:'Payment Confirmed',rejected:'Payment Not Confirmed'};

export default function CustomerGcashDialog({ selection, balance, accessCode, onClose }) {
  useLanguage();
  const [payment,setPayment]=useState(null);
  const [available,setAvailable]=useState(null);
  const [receipt,setReceipt]=useState(null);
  const [photo,setPhoto]=useState(null);
  const [preview,setPreview]=useState('');
  const [imageError,setImageError]=useState('');
  const [progress,setProgress]=useState(null);
  const [request,setRequest]=useState(() => crypto.randomUUID());
  const fileInput=useRef(null);
  const qrUrl=useRef('');
  useEffect(() => {
    let mounted=true;
    gcashEnabled().then((enabled) => { if (mounted) setAvailable(Boolean(enabled)); },
      () => { if (mounted) setAvailable(false); });
    return () => { mounted=false; };
  },[]);
  useEffect(() => () => { if (qrUrl.current) URL.revokeObjectURL(qrUrl.current); },[]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); },[preview]);
  function choosePhoto(event) {
    const file=event.target.files?.[0];
    if (!file) return;
    if (!imageTypes.includes(file.type) || file.size>maxBytes || !file.size) {
      setImageError('Choose a valid JPG, PNG, or WebP image up to 5 MB.');
      event.target.value='';
      return;
    }
    setImageError('');
    setPhoto(file);
    setPreview(URL.createObjectURL(file));
    setRequest(crypto.randomUUID());
  }
  if (receipt) {
    const url=new URL(appUrl('check-balance'));
    url.hash=new URLSearchParams({payment_status:receipt.status_key}).toString();
    return <Dialog title={t('Payment proof received')} onClose={onClose}>
      <p className="notice success">{t('We received your payment proof. An administrator will verify it before your balance changes.')}</p>
      <Details entries={[[ 'Submission ID',receipt.id ]]} />
      <a className="button primary" href={url.href} target="_blank" rel="noreferrer">{t('Open your private status link')}</a>
      <Field label={t('Private status code')}><input readOnly value={receipt.status_key} /></Field>
    </Dialog>;
  }
  if (!payment && available!==true) return <Dialog title={t('Pay with GCash')} onClose={onClose}>
    <p role="status">{t(available===null ? 'Checking GCash availability…' : 'Online GCash payments are unavailable.')}</p>
  </Dialog>;
  if (!payment) return <FormDialog title={t('Pay with GCash')} onClose={onClose} submit={t('Continue')} onSubmit={async (form) => {
    const token=await openPayment(selection,String(form.get('code')).trim());
    if (!token || token.error) throw new Error(token?.error || 'Online GCash payments are unavailable.');
    const qr=await paymentImage('qr',{token:token.token});
    qrUrl.current=URL.createObjectURL(qr);
    setPayment({...token,qr:qrUrl.current,ext:{'image/jpeg':'jpg','image/webp':'webp'}[qr.type] || 'png'});
  }}>
    <Details entries={[[ 'Customer',balance.name ],['Remaining balance',money(balance.balance)]]} />
    <Field label={t('Private payment access code')} full><input name="code" defaultValue={accessCode} autoCapitalize="none" maxLength={24} required /></Field>
    <p className="muted full">{t('Ask the bazaar administrator for your private payment link or access code.')}</p>
  </FormDialog>;
  return <FormDialog key="submit-proof" title={t('Pay with GCash')} onClose={onClose} submit={t('Submit Payment')} pendingLabel={t('Submitting payment…')} onSubmit={async (form) => {
    if (!photo) throw new Error('Upload your payment screenshot.');
    const amount=String(form.get('amount'));
    if (Number(amount)<=0 || Number(amount)>Number(payment.outstanding)) throw new Error('The payment amount exceeds the current outstanding balance.');
    setProgress(0);
    try { setReceipt(await paymentImage('proof',{token:payment.token,requestId:request,amount,file:photo,onProgress:setProgress})); }
    finally { setProgress(null); }
  }}>
    <div className="full"><Details entries={[[ 'Customer',balance.name ],['Remaining balance',money(payment.outstanding)],['GCash account name',payment.account_name]]} /></div>
    <div className="payment-qr full">
      <img src={payment.qr} alt={t('Official GCash QR code')} />
      <a className="button secondary" href={payment.qr} download={'KKC-GCash-QR.'+payment.ext}><Download size={16} />{t('Save QR Code')}</a>
    </div>
    <ol className="full payment-instructions">{steps.map((step) => <li key={step}>{t(step)}</li>)}</ol>
    {payment.instructions && <p className="muted full">{payment.instructions}</p>}
    <Field label={t('Amount Paid (₱)')} full><input type="number" inputMode="decimal" name="amount" min="0.01" max={payment.outstanding} step="0.01" defaultValue={payment.outstanding}
      onChange={() => setRequest(crypto.randomUUID())} required /></Field>
    <Field label={t('Payment screenshot')} full>
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={choosePhoto} />
      <small className="muted">{t('JPG, PNG, or WebP up to 5 MB.')}</small>
    </Field>
    {photo && <div className="full">
      <img className="payment-proof-preview" src={preview || undefined} alt={t('Payment screenshot preview')} />
      <div className="table-actions"><button className="text-button" type="button" onClick={() => fileInput.current?.click()}><ImageUp size={15} />{t('Replace screenshot')}</button>
        <button className="text-button" type="button" onClick={() => { setPhoto(null); setPreview(''); setImageError(''); fileInput.current.value=''; }}>{t('Remove screenshot')}</button></div>
    </div>}
    {imageError && <p className="notice error full" role="alert">{t(imageError)}</p>}
    {progress!=null && <div className="full"><progress aria-label={t('Uploading screenshot')} max="1" value={progress} /><p role="status">{progress===1 ? t('Saving payment proof…') : t('Uploading screenshot')+' '+Math.round(progress*100)+'%'}</p></div>}
    <label className="configuration-choice full"><input type="checkbox" required />{t('Apply the payment to the oldest outstanding balances first.')}</label>
    <p className="muted full">{t('If you paid more than the outstanding balance, contact the administrator before submitting.')}</p>
  </FormDialog>;
}

export function CustomerPaymentStatus({ statusKey, onClose }) {
  useLanguage();
  const [checked,setChecked]=useState(null);
  const [error,setError]=useState('');
  async function check(key) {
    setError('');
    try {
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) throw new Error('Enter a valid payment status code.');
      const result=await gcashStatus(key);
      if (result?.error) throw new Error(result.error);
      if (!result) throw new Error('The payment status link is invalid or expired.');
      setChecked(result);
    } catch (problem) { setError(problem.message); }
  }
  return <FormDialog title={t('Check Payment Status')} onClose={onClose} submit={t('Check status')} onSubmit={async (form) => check(String(form.get('status')).trim())}>
    <Field label={t('Private status code')} full><input name="status" defaultValue={statusKey} maxLength={36} required /></Field>
    {error && <p className="notice error full" role="alert">{translateError(error)}</p>}
    {checked && <div className="full"><Details entries={[
      ['Submission ID',checked.id],['Payment status',t(paymentStatuses[checked.status])],
      ['Submitted amount',money(checked.amount)],['Submitted at',dateTime(checked.created_at)],
      ...(checked.reason ? [['Reason',checked.reason]] : []),
    ]} /></div>}
  </FormDialog>;
}
