import { useCallback, useEffect, useState } from 'react';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { useSearchParams } from 'react-router-dom';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { deleteSubmission, paymentDetail, paymentImage, paymentStatusRecovery, rejectPayment, retryPaymentEmail, reviewPayment, submissions } from '../services/gcashService';
import { appUrl } from '../lib/supabase';
import { dateOnly, dateTime, fromLocal, localTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { rejectionReasons } from '../utils/gcashStatus';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import RowActions from './RowActions';
import { DateRange, Details, Field, FormDialog, Load, SearchField, Select, Status } from './Ui';

const states={pending:'Pending Verification',approved:'Payment Confirmed',rejected:'Payment Not Confirmed'};
const emailStates={pending:'Pending',sent:'Accepted by mail server',failed:'Failed',disabled:'Disabled'};
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function Allocation({ plan }) {
  return <DataTable rows={plan || []} empty={t('No eligible outstanding balances')} columns={[
    {key:'date',label:'Bazaar date',render:(row) => dateOnly(row.date)},
    {key:'kind',label:'Source',render:(row) => t(row.kind==='order'?'Recorded Bazaar Orders':'Imported previous balance')},
    {key:'balance',label:'Outstanding',render:(row) => money(row.balance)},
    {key:'amount',label:'Payment allocation',render:(row) => money(row.amount)},
  ]} />;
}

function ReviewForm({ row, mode, onBack, onSaved }) {
  useLanguage();
  const [amount,setAmount]=useState(String(row.verified_amount ?? row.amount));
  const [received,setReceived]=useState(localTime(row.received_at ?? new Date()));
  const [quote,setQuote]=useState(null);
  const [loading,setLoading]=useState(false);
  const [quoteError,setQuoteError]=useState('');
  const reject=mode==='reject';
  const reconcile=mode==='reconcile';
  const title=reject?'Reject Payment':reconcile?'Reconcile Payment':'Confirm Payment';
  const expected=quote?.amount===amount && quote?.received===received ? quote.plan : null;
  return <FormDialog title={t(title)} submit={t(title)} danger={reject} onClose={onBack} wide onSubmit={async (form) => {
    if (!reject && !reconcile && (!expected || Number(expected.applied)!==Number(amount))) throw new Error('Preview and confirm the eligible payment allocation.');
    if (reject) await rejectPayment(row.id,form.get('note'),form.get('customerReason'));
    else await reviewPayment({ p_id:row.id,p_decision:mode,p_verified:form.has('verified'),p_amount:amount,
      p_received:fromLocal(received),p_reference:form.get('reference'),p_note:form.get('note'),p_expected:expected?.allocations ?? null });
    onSaved(mode);
  }}>
    <strong className="full">{row.name} · {money(row.amount)}</strong>
    {!reject && <>
      <Field label={t('Verified amount (₱)')}><input type="number" min="0.01" max="99999999999999.99" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      <Field label={t('Actual payment date and time (Manila)')}><input type="datetime-local" required max={localTime()} value={received} onChange={(event) => setReceived(event.target.value)} /></Field>
      <Field label={t('Verified GCash reference (optional)')} full><input name="reference" maxLength={160} defaultValue={row.verified_reference ?? ''} /></Field>
      <label className="configuration-choice full"><input name="verified" type="checkbox" required />{t('I verified the funds in the official GCash transaction history.')}</label>
      {!reconcile && <div className="full">
        <button type="button" className="button secondary" disabled={loading || !received || Number(amount)<=0} onClick={async () => {
          setLoading(true);
          setQuoteError('');
          try { setQuote({amount,received,plan:(await paymentDetail(row.id,amount,fromLocal(received))).plan}); }
          catch (problem) { setQuoteError(problem.message); }
          finally { setLoading(false); }
        }}>{t(loading?'Loading…':'Preview payment allocation')}</button>
        {quoteError && <p className="notice error" role="alert">{translateError(quoteError)}</p>}
        {expected && <><Allocation plan={expected.allocations} />
          <Details entries={[[ 'Expected remaining balance',money(Number(expected.outstanding)-Number(expected.applied)) ]]} />
          {Number(expected.applied)<Number(amount) && <p className="notice error" role="alert">{t('The payment exceeds the eligible balance. Save a reconciliation note before crediting funds.')}</p>}
        </>}
      </div>}
      {reconcile && <p className="notice full">{t('Save the received amount and investigation notes. The submission stays pending while the payment is reconciled.')}</p>}
    </>}
    {reject && <Select label={t('Reason shown to customer')} name="customerReason" options={Object.entries(rejectionReasons).map(([code,label]) => [code,t(label)])} />}
    <Field label={t(reject ? 'Private admin note' : 'Reason')} full><textarea name="note" maxLength={500} defaultValue={row.review_note ?? ''} required={reject || reconcile
      || Number(amount)!==Number(row.amount) || Number(amount)!==Number(row.verified_amount ?? amount)} /></Field>
  </FormDialog>;
}

function SubmissionDetail({ id, initial, onClose, onChange, onDelete }) {
  useLanguage();
  const notify=useToast();
  const [mode,setMode]=useState(initial || 'view');
  const [image,setImage]=useState(null);
  const [imageError,setImageError]=useState('');
  const [emailError,setEmailError]=useState('');
  const [recoveryError,setRecoveryError]=useState('');
  const load=useCallback(async () => await paymentDetail(id) ?? {missing:true},[id]);
  const query=useData(load,'finance orders receivables');
  const row=query.data;
  function saved(mode) {
    notify(mode==='approve'?'Payment confirmed.':mode==='reject'?'Payment rejected.':'Reconciliation note saved.');
    setMode('view');
    query.reload();
    onChange();
  }
  if (row && !row.missing && mode!=='view' && row.status==='pending') return <ReviewForm row={row} mode={mode} onBack={() => setMode('view')} onSaved={saved} />;
  return <Dialog title={t('Payment Submission Details')} onClose={onClose} wide>
    <Load query={query}>{(record) => record.missing ? <p>{t('The payment submission is unavailable.')}</p> : <>
      <Details entries={[
        ['Customer',record.name],['Submitted amount',money(record.amount)],
        ['Submitted at',dateTime(record.created_at)],['Payment status',t(states[record.status])],
        ['Outstanding when submitted',money(record.outstanding_at_submission)],['Current outstanding',money(record.plan.outstanding)],
        ['Submission ID',record.id],['Payment email notifications',t(emailStates[record.notification_status])],
        ...(record.review_note ? [['Reason',record.review_note]] : []),
        ...(record.received_at ? [['Received',dateTime(record.received_at)],['Verified amount (₱)',money(record.verified_amount)]] : []),
        ...(record.reviewed_at ? [['Reviewed at',dateTime(record.reviewed_at)]] : []),
        ...(record.verified_reference ? [['Verified GCash reference (optional)',record.verified_reference]] : []),
      ]} />
      {record.duplicate_proof && <p className="notice error">{t('An identical screenshot was submitted before. Verify the transaction in GCash.')}</p>}
      <div className="table-actions">
        <button className="button secondary" onClick={async () => {
          setImageError('');
          try { setImage((await paymentImage('admin-proof',{id})).url); }
          catch (error) { setImageError(error.message); }
        }}>{t('View Screenshot')}</button>
        {record.notification_status==='failed' && <button className="button secondary" onClick={async () => {
          setEmailError('');
          try { await retryPaymentEmail(id); query.reload(); onChange(); }
          catch (error) { setEmailError(error.message); }
        }}>{t('Retry notification')}</button>}
        <button className="button secondary" onClick={async () => {
          setRecoveryError('');
          try {
            const key=await paymentStatusRecovery(id);
            const url=new URL(appUrl('check-balance'));
            url.hash=new URLSearchParams({payment_status:key}).toString();
            await navigator.clipboard.writeText(url.href);
            notify('Private link copied. Share only with the customer after verifying their identity.');
          } catch (error) { setRecoveryError(error.message); }
        }}>{t('Copy private recovery link')}</button>
        <button className="button danger" onClick={() => onDelete(record)}>{t('Delete Submission')}</button>
      </div>
      {record.notification_error && <p className="muted">{t(record.notification_error)}</p>}
      {(imageError || emailError || recoveryError) && <p className="notice error" role="alert">{translateError(imageError || emailError || recoveryError)}</p>}
      {image && <a href={image} target="_blank" rel="noreferrer"><img className="payment-proof-preview" src={image} alt={t('Payment screenshot')} referrerPolicy="no-referrer" /></a>}
      <h3 className="section-label">{t('Original payment allocation')}</h3><Allocation plan={record.original_plan} />
      {record.status==='approved' && record.posted_plan?.allocations && <>
        <h3 className="section-label">{t('Confirmed payment allocation')}</h3><Allocation plan={record.posted_plan.allocations} />
      </>}
      {record.status==='pending' && <>
        <h3 className="section-label">{t('Current payment allocation')}</h3><Allocation plan={record.plan.allocations} />
        <Details entries={[[ 'Expected remaining balance',money(Number(record.plan.outstanding)-Number(record.plan.applied)) ]]} />
        <div className="form-actions">
          <button className="button secondary" onClick={() => setMode('reconcile')}>{t('Reconcile Payment')}</button>
          <button className="button danger" onClick={() => setMode('reject')}>{t('Reject Payment')}</button>
          <button className="button primary" onClick={() => setMode('approve')}>{t('Confirm Payment')}</button>
        </div>
      </>}
    </>}</Load>
  </Dialog>;
}

export default function GcashSubmissions({ onChanged }) {
  useLanguage();
  const notify=useToast();
  const [params,setParams]=useSearchParams();
  const [filter,setFilter]=useState({status:'',bazaar:'',from:'',to:''});
  const [search,setSearch]=useState('');
  const [term,setTerm]=useState('');
  const [page,setPage]=useState(0);
  const [detail,setDetail]=useState(null);
  const [deleting,setDeleting]=useState(null);
  const linked=params.get('submission');
  const selected=detail ?? (uuid.test(linked ?? '') ? {id:linked} : null);
  useEffect(() => {
    const timer=setTimeout(() => { setTerm(search); setPage(0); },250);
    return () => clearTimeout(timer);
  },[search]);
  const load=useCallback(() => submissions({...filter,search:term,page}),[filter,term,page]);
  const query=useData(load,'finance orders receivables');
  function update(values) { setFilter(values); setPage(0); }
  function close() {
    setDetail(null);
    if (linked) { const next=new URLSearchParams(params); next.delete('submission'); setParams(next,{replace:true}); }
  }
  return <>
    <div className="toolbar card-toolbar">
      <SearchField value={search} onChange={setSearch} placeholder={t('Search customer name')} />
      <Select label={t('Payment status')} value={filter.status} empty={t('All statuses')} options={Object.entries(states)} translateOptions
        onChange={(event) => update({...filter,status:event.target.value})} />
      <Field label={t('Bazaar date')}><input type="date" value={filter.bazaar} onChange={(event) => update({...filter,bazaar:event.target.value})} /></Field>
      <DateRange filters={filter} setFilters={update} />
    </div>
    <Load query={query}>{(data) => <>
      <p className="notice">{t('{count} pending payments',{count:data.pending})}</p>
      <DataTable rows={data.rows} pageSize={25} empty={t('No payment submissions found')} columns={[
        {key:'name',label:'Customer'},{key:'amount',label:'Submitted amount',render:(row) => money(row.amount)},
        {key:'dates',label:'Bazaar date',render:(row) => row.dates.map(dateOnly).join(', ')},
        {key:'outstanding',label:'Current outstanding',render:(row) => money(row.outstanding)},
        {key:'created_at',label:'Submitted at',render:(row) => dateTime(row.created_at)},
        {key:'status',label:'Payment status',render:(row) => <><Status value={states[row.status]} />{row.duplicate_proof && <small>{t('Possible duplicate screenshot')}</small>}</>},
        {key:'actions',label:'Actions',render:(row) => <RowActions label={row.name} actions={[
          {label:'View details',onSelect:() => setDetail({id:row.id})},
          ...(row.status==='pending' ? [
            {label:'Confirm Payment',onSelect:() => setDetail({id:row.id,mode:'approve'})},
            {label:'Reject Payment',onSelect:() => setDetail({id:row.id,mode:'reject'})},
          ] : []),
          {label:'Delete Submission',danger:true,onSelect:() => setDeleting(row)},
        ]} />},
      ]} />
      <div className="pagination"><button className="button secondary" disabled={!page} onClick={() => setPage(page-1)}>{t('Previous page')}</button>
        <button className="button secondary" disabled={data.rows.length<25} onClick={() => setPage(page+1)}>{t('Next page')}</button></div>
    </>}</Load>
    {deleting ? <FormDialog title={t('Delete Submission')} submit={t('Delete Submission')} danger onClose={() => setDeleting(null)} onSubmit={async () => {
      await deleteSubmission(deleting.id,deleting.status);
      setDeleting(null);
      close();
      notify('Payment submission deleted.');
      if (page>0 && query.data?.rows.length<=1) setPage(page-1);
      else query.reload();
    }}>
      <strong className="full">{deleting.name} · {money(deleting.amount)}</strong>
      <p className="full">{t(deleting.status==='approved'
        ? 'Delete this submission from the list? The confirmed payment will remain credited to the customer.'
        : 'Delete this submission from the list? Review it first if you received the GCash payment.')}</p>
    </FormDialog> : selected && <SubmissionDetail key={selected.id} id={selected.id} initial={selected.mode} onClose={close}
      onChange={() => { query.reload(); onChanged(); }} onDelete={setDeleting} />}
  </>;
}
