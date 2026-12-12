import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { FormDialog, Field, Select } from './Ui';
import { useToast } from '../hooks/useToast';
import { useDraftKey, useDraftRequest, useDraftState } from '../hooks/useDraft';
import { recordPayment } from '../services/paymentService';
import { orderNumber, methods } from '../utils/calculations';
import { fromLocal, localTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';

export function PaymentDetailsFields({ refund = false, children }) {
  useLanguage();
  return <>
    <Select label={t("Payment method")} name="method" translateOptions options={methods} />
    {children}
    <Field label={refund ? t("Refund reason") : 'Reference number (optional)'} full><input name="reference" maxLength={160} required={refund} /></Field>
  </>;
}

export default function PaymentDialog({ sale, refund = false, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey(refund ? 'refund' : 'order-payment',sale.id,sale.event_id);
  const [entered,setEntered] = useDraftState('amount',null,{key});
  const [initialTime] = useState(() => localTime());
  const request = useDraftRequest(key);
  const notify = useToast();
  async function submit(data) {
    await recordPayment({ p_sale: sale.id, p_request: request(), p_amount: String(data.get('amount')), p_method: data.get('method'), p_reference: String(data.get('reference')).trim(), p_paid_at: data.get('paid_at') === initialTime ? null : fromLocal(data.get('paid_at')), p_refund: refund });
    notify(refund ? 'Refund recorded.' : 'Payment recorded.');
    onSaved();
  }
  const limit = Number(refund ? sale.amount_paid : sale.balance);
  return <FormDialog draftKey={key} revision={sale.updated_at}
    title={(refund ? t("Record refund · ") : t("Record payment · ")) + orderNumber(sale)} onClose={onClose} onSubmit={submit} submit={refund ? t("Record refund") : t("Save payment")}>
    <p className="notice full">{sale.customer_name} · {refund ? t("Paid ") : t("Remaining balance ")}{money(limit)}</p>
    <Field label={t("Amount in ₱")}><input type="number" data-draft-managed name="amount" min="0.01" max={limit} step="0.01" value={entered ?? (refund ? '' : limit)} onChange={(event) => setEntered(event.target.value)} required /></Field>
    <PaymentDetailsFields refund={refund}>
      <Field label={t("Date and time (Manila)")} full><input type="datetime-local" name="paid_at" defaultValue={initialTime} min={localTime(sale.created_at)} max={localTime()} required /></Field>
    </PaymentDetailsFields>
  </FormDialog>;
}
