import { translate as t, translateError, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Coins, HandCoins, Users, Wallet } from 'lucide-react';
import { listPayables, listReimbursements, profitShareSummary, recordReimbursement } from '../services/reimbursementService';
import { availableFunds, eventBudget } from '../services/fundsService';
import { listRecorders } from '../services/salesService';
import { signedImage } from '../services/api';
import { useData } from '../hooks/useData';
import { useBazaarScope } from '../hooks/useBazaar';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { useToast } from '../hooks/useToast';
import { day, dateOnly, dateTime } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, matches, methods, sumMoney } from '../utils/calculations';
import { ProfitShareDetails } from './ProfitSharing';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import StatCard from './StatCard';
import { BazaarSelect, Details, Field, FormDialog, Load, SearchField, Select, Status } from './Ui';

const statuses = ['Unpaid','Partially Paid','Fully Reimbursed'];
const sources = { general:'General funds',sales:'Collected sales',budget:'Allocated bazaar budget' };

async function loadReimbursements() {
  const [payables, payments, users] = await Promise.all([listPayables(), listReimbursements(), listRecorders()]);
  return { payables, payments, users:new Map(users.map((user) => [user.id,user.display_name])) };
}

const loadFunds = () => availableFunds();

function PayForm({ payable, event, onClose, onSaved }) {
  useLanguage();
  const [requestId] = useState(() => crypto.randomUUID());
  const [allocation,setAllocation] = useState('combined');
  const [method,setMethod] = useState('Cash');
  const [source,setSource] = useState('general');
  const [entered,setEntered] = useState(null);
  const sharing = payable.share_percentage != null;
  const open = ['upcoming','active'].includes(event?.status);
  const loadBudget = useCallback(() => open ? eventBudget(payable.event_id) : null,[open,payable.event_id]);
  const budget = useData(loadBudget,open ? 'events finance openings' : '');
  const checkGeneral = sharing && source === 'general';
  const funds = useData(checkGeneral ? loadFunds : nullLoader,checkGeneral ? 'orders finance openings' : '');
  const maximum = allocation === 'share' ? payable.profit_share_remaining : allocation === 'advance' ? payable.advance_remaining : payable.remaining;
  const currentAmount = entered ?? maximum;
  const balance = funds.data?.[method.toLowerCase()];
  return <FormDialog title={t("Record Reimbursement")} submit={t("Record payment")} onClose={onClose} onSubmit={async (form) => {
    await recordReimbursement({
      p_id:requestId, p_expense:payable.id, p_amount:form.get('amount'), p_method:form.get('method'),
      p_date:form.get('date'), p_reference:form.get('reference'), p_notes:form.get('notes'),
      p_allocation:sharing ? allocation : undefined,p_source:source,
    });
    onSaved();
  }}>
    <Field label={t("Contributor name")}><input value={payable.contributor} readOnly /></Field>
    <Field label={t("Outstanding amount")}><input value={money(payable.remaining)} readOnly /></Field>
    {sharing && <Select label="Payment allocation" value={allocation} translateOptions options={[
      ['combined','Advance first, then profit share'],...(payable.advance_remaining > 0 ? [['advance','Original advance only']] : []),
      ...(payable.profit_share_remaining > 0 ? [['share','Finalized profit share only']] : []),
    ]} onChange={(event) => { setAllocation(event.target.value); setEntered(null); }} />}
    <Field label={t("Amount to reimburse (₱)")}><input name="amount" type="number" min="0.01" max={maximum} step="0.01" value={currentAmount} onChange={(event) => setEntered(event.target.value)} required /></Field>
    <Select label={t("Payment method")} name="method" translateOptions options={methods} value={method} onChange={(event) => setMethod(event.target.value)} />
    <Select label={t('Funding source')} value={source} translateOptions options={[
      ['general',sources.general],...(event ? [['sales',sources.sales]] : []),
      ...(open && budget.data?.fixed ? [['budget',sources.budget]] : []),
    ]} onChange={(event) => setSource(event.target.value)} />
    {balance != null && Number(currentAmount) > Number(balance) && <p className="notice error full" role="status">{t('The selected fund is insufficient. The amount remains payable.')}</p>}
    <Field label={t("Payment date")}><input name="date" type="date" min={payable.record_date} max={day()} defaultValue={day()} required /></Field>
    <Field label="Reference number (optional)"><input name="reference" maxLength={160} /></Field>
    <Field label="Notes" full><textarea name="notes" maxLength={500} /></Field>
  </FormDialog>;
}

const nullLoader = () => null;

function PaymentHistory({ payable, payments, users, bazaar, onClose, onPay }) {
  useLanguage();
  const [receipt,setReceipt] = useState(null);
  const sharingEvent = payable.share_percentage == null ? null : payable.event_id;
  const loadShare = useCallback(async () => {
    if (!sharingEvent) return null;
    const summary = await profitShareSummary(sharingEvent);
    return summary.rows.find((share) => share.expense_id === payable.id) ?? null;
  },[sharingEvent,payable.id]);
  const sharing = useData(loadShare,sharingEvent ? 'orders finance inventory events' : '');
  async function loadReceipt() {
    setReceipt({ loading:true });
    try { setReceipt({ url:await signedImage('bazaar-receipts',payable.receipt_path) }); }
    catch (error) { setReceipt({ error:error.message }); }
  }
  return <Dialog title={payable.contributor + ' · ' + payable.name} onClose={onClose} wide>
    <Details entries={[
      ['Bazaar',bazaar],['Purchase date',dateOnly(payable.record_date)],['Date recorded',dateTime(payable.recorded_at)],['Status',t(payable.status)],
      ['Original advance',money(payable.original_advance ?? payable.advanced)],['Already paid',money(payable.reimbursed)],['Remaining payable',money(payable.remaining)],
      ['Description',payable.description || '—'],['Notes',payable.notes || '—'],
    ]} />
    {sharingEvent && <Load query={sharing}>{(share) => <>
      <h3 className="section-label">{t(share.finalized_at ? 'Finalized profit share' : 'Estimated profit share')}</h3>
      <ProfitShareDetails share={share} />
      {share.needs_adjustment && <p className="notice">{t('Sales or costs changed after closing. Review the finalized share before paying it.')}</p>}
    </>}</Load>}
    {payable.receipt_path && <div className="attachment">{receipt?.url
      ? <a className="button secondary" href={receipt.url} target="_blank" rel="noreferrer">{t("Open receipt")}</a>
      : <button className="button secondary" onClick={loadReceipt} disabled={receipt?.loading}>{t("Load receipt")}</button>}
      {receipt?.error && <p className="notice error">{translateError(receipt.error)}</p>}</div>}
    <h3 className="section-label">{t("Reimbursement Payment History")}</h3>
    <DataTable rows={payments} empty={t("No reimbursement payments recorded")} columns={[
      { key:'payment_date',label:'Date',render:(row) => dateOnly(row.payment_date) },
      { key:'amount',label:'Amount',render:(row) => money(row.amount) },
      ...(sharingEvent ? [
        { key:'principal',label:'Advance repayment',render:(row) => money(Number(row.amount)-Number(row.profit_share_amount ?? 0)) },
        { key:'profit_share_amount',label:'Profit share payment',render:(row) => money(row.profit_share_amount ?? 0) },
      ] : []),
      { key:'method',label:'Method' },{ key:'funding_source',label:'Funding source',render:(row) => t(sources[row.funding_source || 'general']) },
      { key:'reference',label:'Reference' },{ key:'notes',label:'Notes' },
      { key:'recorded_by',label:'Recorded by',render:(row) => users.get(row.recorded_by) },
    ]} />
    {Number(payable.remaining) > 0 && <div className="form-actions"><button className="button primary" onClick={onPay}>{t("Record reimbursement")}</button></div>}
  </Dialog>;
}

export default function Reimbursements({ events }) {
  useLanguage();
  const query = useData(loadReimbursements,'finance orders inventory events');
  useFundsRefresh(query.reload);
  const notify = useToast();
  const [search,setSearch] = useState('');
  const [eventId,setEventId] = useBazaarScope('');
  const [status,setStatus] = useState('');
  const [dialog,setDialog] = useState(null);
  const bazaar = (id) => events.find((item) => item.id === id)?.name || '—';
  return <Load query={query}>{({ payables, payments, users }) => {
    const scoped = payables.filter((row) => eventId === '' || (eventId && eventId === row.event_id));
    const visible = scoped.filter((row) => (!status || status === row.status) && matches(search,row.name,row.description,row.contributor));
    const selected = payables.find((row) => row.id === dialog?.id);
    const contributorKey = (row) => row.contributor.trim().replace(/\s+/g,' ').toLowerCase();
    const unpaid = new Set(scoped.filter((row) => Number(row.remaining) > 0).map(contributorKey)).size;
    const grouped = groupBy(visible,contributorKey);
    const anySharing = scoped.some((row) => row.share_percentage != null);
    const table = (rows) => <DataTable rows={rows} empty={t("No matching personal advances")} columns={[
      { key:'contributor',label:'Contributor' },{ key:'name',label:'Product or expense',render:(row) => row.share_percentage == null ? row.name : row.product_name ?? row.name },
      { key:'event_id',label:'Bazaar',render:(row) => bazaar(row.event_id) },
      { key:'advanced',label:'Original advance',render:(row) => money(row.original_advance ?? row.advanced) },
      ...(anySharing ? [
        { key:'profit_share',label:'Finalized profit share',render:(row) => money(row.profit_share ?? 0) },
        { key:'total_payable',label:'Total contributor payable',render:(row) => money(row.total_payable ?? row.advanced) },
      ] : []),
      { key:'reimbursed',label:'Already paid',render:(row) => money(row.reimbursed) },
      { key:'remaining',label:'Remaining payable',render:(row) => money(row.remaining) },
      { key:'status',label:'Status',render:(row) => <Status value={row.status} /> },
      { key:'actions',label:'Actions',render:(row) => <div className="table-actions">
        <button className="text-button" onClick={() => setDialog({ mode:'history', id:row.id })}>{t(row.share_percentage == null ? 'View payments' : 'View details and payments')}</button>
        {Number(row.remaining) > 0 && <button className="text-button" onClick={() => setDialog({ mode:'pay', id:row.id })}>{t("Reimburse")}</button>}
      </div> },
    ]} />;
    return <>
      <div className="stat-grid">
        <StatCard label={t("Total Personal Advances")} value={money(sumMoney(scoped,'advanced'))} icon={Coins} />
        <StatCard label={t("Total Reimbursed")} value={money(sumMoney(scoped,'reimbursed'))} icon={HandCoins} />
        <StatCard label={t("Outstanding Reimbursement Balance")} value={money(sumMoney(scoped,'remaining'))} icon={Wallet} tone="red" />
        {eventId !== '' && <StatCard label={t("Outstanding reimbursements across all bazaars")} value={money(sumMoney(payables,'remaining'))} icon={Wallet} tone="red" />}
        <StatCard label={t("Unpaid Contributors")} value={number(unpaid)} icon={Users} />
      </div>
      <div className="toolbar card-toolbar">
        <SearchField value={search} onChange={setSearch} placeholder={t("Search contributor or purchase")} />
        <BazaarSelect value={eventId} onChange={(id) => { setEventId(id); setDialog(null); }} modes={[[ '', 'All bazaars' ]]} />
        <Select label="Status" empty={t("All statuses")} translateOptions options={statuses} value={status} onChange={(event) => setStatus(event.target.value)} />
      </div>
      {anySharing && grouped.size ? [...grouped].map(([key,rows]) => <details className="customer-event" key={key} open={grouped.size === 1 || undefined}>
        <summary>{rows[0].contributor} · {t('Remaining payable')} {money(sumMoney(rows,'remaining'))}</summary>
        <div className="customer-event-body"><Details entries={[
          ['Original advance',money(sumMoney(rows,(row) => row.original_advance ?? row.advanced))],['Finalized profit share',money(sumMoney(rows,'profit_share'))],
          ['Total contributor payable',money(sumMoney(rows,(row) => row.total_payable ?? row.advanced))],['Already paid',money(sumMoney(rows,'reimbursed'))],
        ]} />{table(rows)}</div>
      </details>) : table(visible)}
      {selected && dialog.mode === 'history' && <PaymentHistory payable={selected} payments={payments.filter((row) => row.expense_id === selected.id)} users={users} bazaar={bazaar(selected.event_id)} onClose={() => setDialog(null)} onPay={() => setDialog({ mode:'pay', id:selected.id })} />}
      {selected && dialog.mode === 'pay' && <PayForm payable={selected} event={events.find((event) => event.id === selected.event_id)} onClose={() => setDialog(null)} onSaved={() => {
        notify('Reimbursement recorded.');
        setDialog({ mode:'history', id:selected.id });
      }} />}
    </>;
  }}</Load>;
}
