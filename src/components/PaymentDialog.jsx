import { useState } from 'react';
import { FormDialog, Field, Select } from './Ui';
import { useToast } from '../hooks/useToast';
import { recordPayment } from '../services/paymentService';
import { orderNumber, methods } from '../utils/calculations';
import { fromLocal, localTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';

export function PaymentDetailsFields({ refund = false, children }) {
  return <>
    <Select label="Payment method" name="method" options={methods} />
    {children}
    <Field label={refund ? 'Refund reason' : 'Reference number (optional)'} full><input name="reference" maxLength={160} required={refund} /></Field>
  </>;
}

export default function PaymentDialog({ sale, refund = false, onClose, onSaved }) {
  const [initialTime] = useState(() => localTime());
  const [request] = useState(() => crypto.randomUUID());
  const notify = useToast();
  async function submit(data) {
    await recordPayment({ p_sale: sale.id, p_request: request, p_amount: String(data.get('amount')), p_method: data.get('method'), p_reference: String(data.get('reference')).trim(), p_paid_at: data.get('paid_at') === initialTime ? null : fromLocal(data.get('paid_at')), p_refund: refund });
    notify(refund ? 'Refund recorded.' : 'Payment recorded.');
    onSaved();
  }
  const limit = Number(refund ? sale.amount_paid : sale.balance);
  return <FormDialog title={(refund ? 'Record refund · ' : 'Record payment · ') + orderNumber(sale)} onClose={onClose} onSubmit={submit} submit={refund ? 'Record refund' : 'Save payment'}>
    <p className="notice full">{sale.customer_name} · {refund ? 'Paid ' : 'Remaining balance '}{money(limit)}</p>
    <Field label="Amount in ₱"><input type="number" name="amount" min="0.01" max={limit} step="0.01" defaultValue={refund ? '' : limit} required /></Field>
    <PaymentDetailsFields refund={refund}>
      <Field label="Date and time (Manila)" full><input type="datetime-local" name="paid_at" defaultValue={initialTime} min={localTime(sale.created_at)} max={localTime()} required /></Field>
    </PaymentDetailsFields>
  </FormDialog>;
}
