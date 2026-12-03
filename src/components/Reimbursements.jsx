import { useState } from 'react';
import { Coins, HandCoins, Users, Wallet } from 'lucide-react';
import { listPayables, listReimbursements, recordReimbursement } from '../services/reimbursementService';
import { listRecorders } from '../services/salesService';
import { signedImage } from '../services/api';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { useToast } from '../hooks/useToast';
import { day, dateOnly, dateTime } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { matches, methods, sumMoney } from '../utils/calculations';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import StatCard from './StatCard';
import { Details, EventSelect, Field, FormDialog, Load, SearchField, Select, Status } from './Ui';

const statuses = ['Unpaid','Partially Paid','Fully Reimbursed'];

async function loadReimbursements() {
  const [payables, payments, users] = await Promise.all([listPayables(), listReimbursements(), listRecorders()]);
  return { payables, payments, users:new Map(users.map((user) => [user.id,user.display_name])) };
}

function PayForm({ payable, onClose, onSaved }) {
  const [requestId] = useState(() => crypto.randomUUID());
  return <FormDialog title="Record Reimbursement" submit="Record payment" onClose={onClose} onSubmit={async (form) => {
    await recordReimbursement({
      p_id:requestId, p_expense:payable.id, p_amount:form.get('amount'), p_method:form.get('method'),
      p_date:form.get('date'), p_reference:form.get('reference'), p_notes:form.get('notes'),
    });
    onSaved();
  }}>
    <p className="notice full">This payment comes from Overall Cash or Overall GCash based on the selected payment method.</p>
    <Field label="Contributor name"><input value={payable.contributor} readOnly /></Field>
    <Field label="Outstanding amount"><input value={money(payable.remaining)} readOnly /></Field>
    <Field label="Amount to reimburse (₱)"><input name="amount" type="number" min="0.01" max={payable.remaining} step="0.01" defaultValue={payable.remaining} required /></Field>
    <Select label="Payment method" name="method" options={methods} />
    <Field label="Payment date"><input name="date" type="date" min={payable.record_date} max={day()} defaultValue={day()} required /></Field>
    <Field label="Reference number (optional)"><input name="reference" maxLength={160} /></Field>
    <Field label="Notes" full><textarea name="notes" maxLength={500} /></Field>
  </FormDialog>;
}

function PaymentHistory({ payable, payments, users, bazaar, onClose, onPay }) {
  const [receipt,setReceipt] = useState(null);
  async function loadReceipt() {
    setReceipt({ loading:true });
    try { setReceipt({ url:await signedImage('bazaar-receipts',payable.receipt_path) }); }
    catch (error) { setReceipt({ error:error.message }); }
  }
  return <Dialog title={payable.contributor + ' · ' + payable.name} onClose={onClose} wide>
    <Details entries={[
      ['Bazaar',bazaar],['Purchase date',dateOnly(payable.record_date)],['Date recorded',dateTime(payable.recorded_at)],['Status',payable.status],
      ['Advanced',money(payable.advanced)],['Reimbursed',money(payable.reimbursed)],['Outstanding',money(payable.remaining)],
      ['Description',payable.description || '—'],['Notes',payable.notes || '—'],
    ]} />
    {payable.receipt_path && <div className="attachment">{receipt?.url
      ? <a className="button secondary" href={receipt.url} target="_blank" rel="noreferrer">Open receipt</a>
      : <button className="button secondary" onClick={loadReceipt} disabled={receipt?.loading}>Load receipt</button>}
      {receipt?.error && <p className="notice error">{receipt.error}</p>}</div>}
    <h3 className="section-label">Reimbursement Payment History</h3>
    <DataTable rows={payments} empty="No reimbursement payments recorded" columns={[
      { key:'payment_date',label:'Date',render:(row) => dateOnly(row.payment_date) },
      { key:'amount',label:'Amount',render:(row) => money(row.amount) },
      { key:'method',label:'Method' },{ key:'reference',label:'Reference' },{ key:'notes',label:'Notes' },
      { key:'recorded_by',label:'Recorded by',render:(row) => users.get(row.recorded_by) },
    ]} />
    {Number(payable.remaining) > 0 && <div className="form-actions"><button className="button primary" onClick={onPay}>Record reimbursement</button></div>}
  </Dialog>;
}

export default function Reimbursements({ events, initialEvent = '' }) {
  const query = useData(loadReimbursements,'finance');
  useFundsRefresh(query.reload);
  const notify = useToast();
  const [search,setSearch] = useState('');
  const [eventId,setEventId] = useState(initialEvent);
  const [status,setStatus] = useState('');
  const [dialog,setDialog] = useState(null);
  const bazaar = (id) => events.find((item) => item.id === id)?.name || '—';
  return <Load query={query}>{({ payables, payments, users }) => {
    const scoped = payables.filter((row) => !eventId || eventId === row.event_id);
    const visible = scoped.filter((row) => (!status || status === row.status) && matches(search,row.name,row.description,row.contributor));
    const selected = payables.find((row) => row.id === dialog?.id);
    const unpaid = new Set(scoped.filter((row) => Number(row.remaining) > 0).map((row) => row.contributor.trim().replace(/\s+/g,' ').toLowerCase())).size;
    return <>
      <div className="stat-grid">
        <StatCard label="Total Personal Advances" value={money(sumMoney(scoped,'advanced'))} icon={Coins} />
        <StatCard label="Total Reimbursed" value={money(sumMoney(scoped,'reimbursed'))} icon={HandCoins} />
        <StatCard label="Outstanding Reimbursement Balance" value={money(sumMoney(scoped,'remaining'))} icon={Wallet} tone="red" />
        <StatCard label="Unpaid Contributors" value={number(unpaid)} icon={Users} />
      </div>
      <div className="toolbar card-toolbar">
        <SearchField value={search} onChange={setSearch} placeholder="Search contributor or purchase" />
        <EventSelect events={events} value={eventId} onChange={(event) => setEventId(event.target.value)} />
        <Select label="Status" empty="All statuses" options={statuses} value={status} onChange={(event) => setStatus(event.target.value)} />
      </div>
      <DataTable rows={visible} empty="No matching personal advances" columns={[
        { key:'contributor',label:'Contributor' },{ key:'name',label:'Product or expense' },
        { key:'event_id',label:'Bazaar',render:(row) => bazaar(row.event_id) },
        { key:'advanced',label:'Advanced',render:(row) => money(row.advanced) },
        { key:'reimbursed',label:'Reimbursed',render:(row) => money(row.reimbursed) },
        { key:'remaining',label:'Remaining',render:(row) => money(row.remaining) },
        { key:'recorded_at',label:'Date recorded',render:(row) => dateTime(row.recorded_at) },
        { key:'status',label:'Status',render:(row) => <Status value={row.status} /> },
        { key:'actions',label:'Actions',render:(row) => <div className="table-actions">
          <button className="text-button" onClick={() => setDialog({ mode:'history', id:row.id })}>View payments</button>
          {Number(row.remaining) > 0 && <button className="text-button" onClick={() => setDialog({ mode:'pay', id:row.id })}>Reimburse</button>}
        </div> },
      ]} />
      {selected && dialog.mode === 'history' && <PaymentHistory payable={selected} payments={payments.filter((row) => row.expense_id === selected.id)} users={users} bazaar={bazaar(selected.event_id)} onClose={() => setDialog(null)} onPay={() => setDialog({ mode:'pay', id:selected.id })} />}
      {selected && dialog.mode === 'pay' && <PayForm payable={selected} onClose={() => setDialog(null)} onSaved={() => {
        notify('Reimbursement recorded.');
        setDialog({ mode:'history', id:selected.id });
      }} />}
    </>;
  }}</Load>;
}
