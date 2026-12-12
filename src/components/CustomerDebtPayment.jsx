import { useCallback, useId, useState } from 'react';
import { translate as t, useLanguage } from '../localization/language';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useDraftKey, useDraftRequest, useDraftState } from '../hooks/useDraft';
import { useToast } from '../hooks/useToast';
import { getCustomerPaymentReceipt, recordCustomerPayment, reverseCustomerPayment } from '../services/paymentService';
import { amount, cents, orderNumber, sumMoney } from '../utils/calculations';
import { dateOnly, dateTime, fromLocal, localTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { debtAllocation } from '../utils/debtPayments';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import { PaymentDetailsFields } from './PaymentDialog';
import { Details, Field, FormDialog, Load, Select } from './Ui';

const debtLabel = (row) => row.kind === 'order' ? orderNumber(row) : t('Imported previous balance');
const debtKey = (row) => row.kind + ':' + row.id;
const allocationColumns = [
  {key:'order_no',label:'Transaction',render:debtLabel},
  {key:'date',label:'Original bazaar date',render:(row) => dateOnly(row.date)},
  {key:'amount',label:'Payment allocated',render:(row) => money(row.amount)},
  {key:'left',label:'Remaining balance',render:(row) => money(row.left ?? amount(cents(row.balance)-cents(row.amount)))},
];

export function CustomerDebtPayment({ customer, debts, selectedEvent, startWithAll, onClose, onSaved, onRefresh }) {
  useLanguage();
  const admin = useAuth().profile.role === 'admin';
  const notify = useToast();
  const amountId = useId();
  const key = useDraftKey('customer-payment',customer.id,selectedEvent?.id ?? 'all');
  const request = useDraftRequest(key);
  const [enteredTime,setPaidAt] = useDraftState('paid-at',null,{key});
  const paidAt = enteredTime ?? localTime();
  const [scope,setScope] = useDraftState('scope',startWithAll || !selectedEvent ? 'all' : 'selected',{key});
  const [partial,setPartial] = useDraftState('partial','',{key});
  const [payAll,setPayAll] = useDraftState('pay-all',false,{key});
  const eligible = debts.filter((debt) => (scope === 'all' || debt.event_id === selectedEvent?.id)
    && (admin || debt.kind === 'order')
    && (debt.kind === 'order' ? localTime(debt.created_at) <= paidAt : debt.date <= paidAt.slice(0,10)));
  const total = sumMoney(eligible,'balance');
  const payment = payAll ? total.toFixed(2) : partial;
  const preview = debtAllocation(eligible,payment);
  const allocated = preview.filter((row) => row.amount > 0);
  const remaining = amount(cents(total)-cents(sumMoney(allocated,'amount')));

  async function submit(form) {
    if (!(Number(payment)>0 && Number(payment)<=total)) throw new Error('Enter a payment within the outstanding balance and review the allocation.');
    const expected = allocated.map(({kind,id,date,balance,amount:applied}) => ({kind,id,date,balance:Number(balance),amount:applied}));
    try {
      const receipt = await recordCustomerPayment({
        p_request:request(),p_customer:customer.id,p_event:scope === 'selected' ? selectedEvent.id : null,
        p_amount:payment,p_method:form.get('method'),p_reference:String(form.get('reference')).trim(),
        p_paid_at:enteredTime == null ? null : fromLocal(paidAt),p_expected:expected,
      });
      notify('Payment recorded.');
      onSaved(receipt);
    } catch (problem) {
      if (/balances changed|another payment/i.test(problem.message)) onRefresh();
      throw problem;
    }
  }
  return <FormDialog draftKey={key} title={t('Record customer payment')} onClose={onClose} onSubmit={submit} submit={t('Confirm Payment')} wide>
    <div className="full"><Details entries={[
      ['Customer',customer.name],['Total outstanding balance',money(total)],['Outstanding transactions',eligible.length],
    ]} /></div>
    {!admin && debts.some((debt) => debt.kind === 'previous') && <p className="muted full">{t('An administrator can collect imported previous balances.')}</p>}
    <div className="form-grid full customer-payment-fields">
      {selectedEvent && <Select label={t('Payment scope')} data-draft-managed name="payment_scope" value={scope}
        options={[[ 'selected',t('Selected bazaar only') ],['all',t('All debts across all bazaars')]]}
        onChange={(event) => { setScope(event.target.value); setPartial(''); setPayAll(false); }} />}
      {scope === 'selected' && <p className="muted customer-payment-bazaar">{selectedEvent.name}</p>}
      <div className="field customer-payment-amount-field">
        <label htmlFor={amountId}>{t('Payment amount (₱)')}</label>
        <div className="customer-payment-amount">
          <input id={amountId} type="number" inputMode="decimal" min="0.01" max={total} step="0.01"
            value={payment} onChange={(event) => { setPartial(event.target.value); setPayAll(false); }} required />
          <button type="button" className="button secondary" disabled={!total} onClick={() => setPayAll(true)}>{t('Pay All')}</button>
        </div>
      </div>
    </div>
    {!payAll && Number(partial)>total && <p className="notice error full">{t('Enter a payment within the outstanding balance and review the allocation.')}</p>}
    <PaymentDetailsFields>
      <Field label={t('Date and time (Manila)')}><input type="datetime-local" max={localTime()} value={paidAt}
        onChange={(event) => setPaidAt(event.target.value)} required /></Field>
    </PaymentDetailsFields>
    <div className="full">
      <h3 className="section-label">{t('Automatic payment allocation')}</h3>
      <DataTable rows={preview} rowKey={debtKey} columns={allocationColumns} empty={t('No outstanding balances for this payment scope')} />
      <p><strong>{t('Remaining balance after payment')} {money(remaining)}</strong></p>
    </div>
  </FormDialog>;
}

export function LinkedCustomerPaymentReceipt({ id, onClose, onChanged }) {
  useLanguage();
  const load = useCallback(() => getCustomerPaymentReceipt(id),[id]);
  const query = useData(load,'orders receivables');
  if (!query.data) return <Dialog title={t('Consolidated payment receipt')} onClose={onClose}><Load query={query}>{() => null}</Load></Dialog>;
  return <CustomerPaymentReceipt receipt={query.data} onClose={onClose} onChanged={() => { query.reload(); onChanged(); }} />;
}

export function CustomerPaymentReceipt({ receipt, onClose, onChanged }) {
  useLanguage();
  const { settings } = useBazaar();
  const admin = useAuth().profile.role === 'admin';
  const notify = useToast();
  const [reversing,setReversing] = useState(false);
  if (reversing) return <FormDialog title={t('Reverse customer payment')} submit={t('Reverse payment')} onClose={() => setReversing(false)} danger
    onSubmit={async (form) => {
      const changed = await reverseCustomerPayment(receipt.id,form.get('reason'));
      notify('Payment reversed.');
      setReversing(false);
      onChanged(changed);
    }}>
    <p className="full">{t('Confirm that you returned {amount} to {customer}. This restores the original debts.',{amount:money(receipt.amount),customer:receipt.customer_name})}</p>
    <Field label={t('Reason')} full><textarea name="reason" maxLength={160} required /></Field>
  </FormDialog>;
  return <Dialog title={t('Consolidated payment receipt')} onClose={onClose} wide>
    <section className="receipt print-area" aria-label={t('Consolidated payment receipt')}>
      <header>{settings?.logo && <img src={settings.logo} alt="" />}<h2>{settings?.organization || 'KKC Food Bazaar'}</h2><strong>{t('Consolidated payment receipt')}</strong></header>
      <Details entries={[
        ['Customer',receipt.customer_name],['Payment received',money(receipt.amount)],['Payment method',t(receipt.method)],
        ['Collected at',dateTime(receipt.paid_at)],['Recorded by',receipt.recorded_by_name],['Receipt ID',receipt.id],
        ['Reference',receipt.reference || null],['Remaining balance after payment',money(receipt.remaining)],
        ...(receipt.reversed_at ? [['Reversed at',dateTime(receipt.reversed_at)],['Reason',receipt.reversal_reason]] : []),
      ]} />
      <DataTable rows={receipt.allocations} rowKey={debtKey} columns={allocationColumns}
        pageSize={Math.max(1,receipt.allocations.length)} />
      <footer>{settings?.receipt_footer || t('Thank you for supporting KKC Food Bazaar!')}</footer>
    </section>
    <div className="form-actions">
      {admin && !receipt.reversed_at && <button className="button danger" onClick={() => setReversing(true)}>{t('Reverse payment')}</button>}
      <button className="button primary" onClick={() => window.print()}>{t('Print receipt')}</button>
    </div>
  </Dialog>;
}
