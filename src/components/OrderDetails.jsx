import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { Printer, XCircle } from 'lucide-react';
import { Dialog } from './ConfirmDialog';
import { Details, FormDialog, Field, Select, Status } from './Ui';
import DataTable from './DataTable';
import Receipt from './Receipt';
import { LinkedCustomerPaymentReceipt } from './CustomerDebtPayment';
import { BundleBreakdown } from './BundlePrices';
import PaymentDialog from './PaymentDialog';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useToast } from '../hooks/useToast';
import { editOrder, voidOrder } from '../services/salesService';
import { dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { labelFor, orderNumber } from '../utils/calculations';

export function OrderDetails({ sale, payments, customers, recorders, onClose, onSaved, initial = 'view' }) {
  useLanguage();
  const [view, setView] = useState(initial);
  const [payment, setPayment] = useState(null);
  const { profile } = useAuth();
  const { events } = useBazaar();
  const notify = useToast();
  const pay = payments.filter((entry) => entry.sale_id === sale.id);
  const orderId = orderNumber(sale);
  const admin = profile.role === 'admin';
  const back = () => initial === 'view' ? setView('view') : onClose();
  const changed = () => { onSaved(); onClose(); };
  if (view === 'pay' || view === 'refund') return <PaymentDialog sale={sale} refund={view === 'refund'} onClose={back} onSaved={changed} />;
  if (view === 'receipt' && payment?.customer_payment_id) return <LinkedCustomerPaymentReceipt id={payment.customer_payment_id} onClose={back} onChanged={onSaved} />;
  if (view === 'receipt') return <Dialog title={payment ? t("Payment receipt") : t("Order receipt")} onClose={back}><Receipt sale={sale} payment={payment} /><div className="form-actions"><button className="button primary" onClick={() => window.print()}><Printer size={17} />{t(" Print receipt")}</button></div></Dialog>;
  if (view === 'void') return <FormDialog title={t("Void ") + orderId} onClose={back} submit={t("Confirm void")} onSubmit={async (form) => {
    await voidOrder(sale.id, form.get('reason')); notify('Order voided and inventory restored.'); changed();
  }}><p className="notice danger-note full"><XCircle size={18} />{t(" Inventory will be restored. Confirm you have returned ")}{money(sale.amount_paid)}{t(" in collected payments to the customer through the original payment methods.")}</p><Field label={t("Reason")} full><textarea required name="reason" maxLength={500} /></Field></FormDialog>;
  if (view === 'edit') return <FormDialog draft="edit-order" record={sale.id} eventId={sale.event_id} revision={sale.updated_at}
    title={t("Edit ") + orderId} onClose={back} onSubmit={async (form) => {
    await editOrder({ p_sale: sale.id, p_customer: form.get('customer') || null, p_notes: form.get('notes') });
    notify('Order details updated.'); changed();
  }}><Select name="customer" label="Customer" defaultValue={sale.customer_id || ''} empty="Walk-in" options={customers.filter((customer) => !customer.archived || customer.id === sale.customer_id).map((customer) => [customer.id, customer.name])} /><Field label={t("Order notes")} full><textarea name="notes" defaultValue={sale.notes} maxLength={500} /></Field></FormDialog>;
  return <Dialog title={orderId} onClose={onClose} wide>
    <Details entries={[
      ['Customer', sale.customer_name], ['Bazaar', events.find((event) => event.id === sale.event_id)?.name],
      ['Recorded at', dateTime(sale.created_at)], ['Recorded by', recorders.find((person) => person.id === sale.recorded_by)?.display_name],
      ['Total', money(sale.total)], ['Paid', money(sale.amount_paid)], ['Balance', sale.voided_at ? '—' : money(sale.balance)],
      ['Status', <Status value={labelFor(sale.status)} />], ['Notes', sale.notes || '—'], ...(sale.voided_at ? [['Void reason', sale.void_reason]] : [])
    ]} />
    <h3 className="section-label">{t("Order items")}</h3><DataTable rows={sale.sale_items} columns={[
      { key: 'product_name', label: 'Product' }, { key: 'serving_size', label: 'Serving' }, { key: 'quantity', label: 'Quantity' },
      { key: 'unit_price', label: 'Pricing', render: (item) => item.pricing_snapshot ? <BundleBreakdown pricing={item.pricing_snapshot} /> : money(item.unit_price) },
      { key: 'subtotal', label: 'Subtotal', render: (item) => money(item.subtotal) },
    ]} />
    <h3 className="section-label">{t("Payment history")}</h3><DataTable rows={pay} empty={t("No payments recorded")} columns={[
      { key: 'paid_at', label: 'Date', render: (item) => dateTime(item.paid_at) }, { key: 'method', label: 'Method' }, { key: 'amount', label: 'Amount', render: (item) => money(item.amount) }, { key: 'reference', label: 'Reference',render:(item) => item.reference || item.customer_payment_id }, { key: 'print', label: 'Receipt', render: (item) => <button className="text-button" onClick={() => { setPayment(item); setView('receipt'); }}>{t("View receipt")}</button> }
    ]} />
    <div className="form-actions wrap"><button className="button secondary" onClick={() => { setPayment(null); setView('receipt'); }}><Printer size={17} />{t(" Receipt")}</button>{!sale.voided_at && <>
      {admin && <><button className="button secondary" onClick={() => setView('edit')}>{t("Edit details")}</button>{Number(sale.amount_paid) > 0 && <button className="button secondary" onClick={() => setView('refund')}>{t("Record refund")}</button>}<button className="button danger" onClick={() => setView('void')}>{t("Void order")}</button></>}
      {Number(sale.balance) > 0 && <button className="button primary" onClick={() => setView('pay')}>{t("Record payment")}</button>}
    </>}</div>
  </Dialog>;
}
