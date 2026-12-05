import { useEffect, useRef, useState } from 'react';
import { CloudUpload, Download } from 'lucide-react';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { appUrl } from '../lib/supabase';
import { gcashStatus, openPayment, paymentImage } from '../services/gcashService';
import { money } from '../utils/formatCurrency';
import { dateTime } from '../utils/formatDate';
import { Dialog } from './ConfirmDialog';
import { Details, Field, FormDialog } from './Ui';

const maxBytes=5*1024*1024;
const imageTypes=['image/jpeg','image/png','image/webp'];
const paymentStatuses={pending:'Pending Verification',approved:'Payment Confirmed',rejected:'Payment Not Confirmed',removed:'Submission Removed'};

export default function CustomerGcashDialog({ selection, onClose }) {
  useLanguage();
  const [payment,setPayment]=useState(null);
  const [loadError,setLoadError]=useState('');
  const [loadAttempt,setLoadAttempt]=useState(0);
  const [receipt,setReceipt]=useState(null);
  const [photo,setPhoto]=useState(null);
  const [preview,setPreview]=useState('');
  const [imageError,setImageError]=useState('');
  const [progress,setProgress]=useState(null);
  const [request,setRequest]=useState(() => crypto.randomUUID());
  const fileInput=useRef(null);
  useEffect(() => {
    let active=true;
    let qrUrl;
    async function loadPayment() {
      try {
        const session=await openPayment(selection);
        if (!active) return;
        if (!session?.token) throw new Error(session?.error || 'Online GCash payments are unavailable.');
        const qr=await paymentImage('qr',{token:session.token});
        if (!active) return;
        qrUrl=URL.createObjectURL(qr);
        const ext={'image/jpeg':'jpg','image/webp':'webp'}[qr.type] || 'png';
        setPayment({...session,qr:qrUrl,ext});
      } catch (error) {
        if (active) setLoadError(error.message);
      }
    }
    loadPayment();
    return () => {
      active=false;
      if (qrUrl) URL.revokeObjectURL(qrUrl);
    };
  },[selection,loadAttempt]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); },[preview]);
  function choosePhoto(event) {
    const file=event.target.files?.[0];
    if (!file) return;
    if (!imageTypes.includes(file.type) || file.size>maxBytes || !file.size) {
      setPhoto(null);
      setPreview('');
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
  if (!payment) return <Dialog title={t('Pay with GCash')} onClose={onClose}>
    {loadError ? <>
      <p className="notice error" role="alert">{translateError(loadError)}</p>
      <button type="button" className="text-button" onClick={() => {
        setLoadError('');
        setLoadAttempt((attempt) => attempt+1);
      }}>{t('Try again')}</button>
    </> : <p role="status">{t('Loading GCash QR code…')}</p>}
  </Dialog>;
  return <FormDialog title={t('Pay with GCash')} onClose={onClose} submit={t('Submit Payment')} pendingLabel={t('Submitting payment…')} formClassName="gcash-payment-form" showCancel={false} onSubmit={async (form) => {
    if (!photo) throw new Error('Upload your payment screenshot.');
    const amount=String(form.get('amount'));
    if (Number(amount)<=0 || Number(amount)>Number(payment.outstanding)) throw new Error('The payment amount exceeds the current outstanding balance.');
    setProgress(0);
    try { setReceipt(await paymentImage('proof',{token:payment.token,requestId:request,amount,file:photo,onProgress:setProgress})); }
    finally { setProgress(null); }
  }}>
    <div className="payment-qr full">
      <img src={payment.qr} alt={t('Official GCash QR code')} />
      <span className="muted">{payment.account_name}</span>
      <a className="button secondary" href={payment.qr} download={'KKC-GCash-QR.'+payment.ext}><Download size={16} />{t('Save QR Code')}</a>
      {payment.instructions && <p className="muted">{payment.instructions}</p>}
    </div>
    <Field label={t('Amount Paid (₱)')} full><input type="number" inputMode="decimal" name="amount" min="0.01" max={payment.outstanding} step="0.01" defaultValue={payment.outstanding}
      onChange={() => setRequest(crypto.randomUUID())} required /></Field>
    <Field label={t('Payment screenshot')} full>
      <span className="payment-screenshot-picker">
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label={t('Payment screenshot')} onChange={choosePhoto} />
        <CloudUpload size={25} aria-hidden="true" />
        <strong>{t(photo ? 'Replace screenshot' : 'Upload screenshot')}</strong>
        <small className="muted">{t('JPG, PNG, or WebP up to 5 MB.')}</small>
      </span>
    </Field>
    {photo && <div className="full">
      <img className="payment-proof-preview" src={preview || undefined} alt={t('Payment screenshot preview')} />
      <button className="text-button" type="button" onClick={() => { setPhoto(null); setPreview(''); setImageError(''); fileInput.current.value=''; }}>{t('Remove screenshot')}</button>
    </div>}
    {imageError && <p className="notice error full" role="alert">{t(imageError)}</p>}
    {progress!=null && <div className="full"><progress aria-label={t('Uploading screenshot')} max="1" value={progress} /><p role="status">{progress===1 ? t('Saving payment proof…') : t('Uploading screenshot')+' '+Math.round(progress*100)+'%'}</p></div>}
    <small className="muted full">{t('Once verified, your payment will go to your oldest unpaid balances first.')}</small>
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
