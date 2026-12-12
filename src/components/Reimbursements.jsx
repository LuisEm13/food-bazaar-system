import { useDraftKey, useDraftRequest, useDraftState } from '../hooks/useDraft';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Coins, HandCoins, Landmark, PieChart, Users, Wallet } from 'lucide-react';
import { listPayables, listReimbursements, profitShareSummary, recordReimbursement } from '../services/reimbursementService';
import { availableFunds, eventBudget } from '../services/fundsService';
import { productPerformance } from '../services/reportService';
import { listRecorders } from '../services/salesService';
import { signedImage } from '../services/api';
import { useData } from '../hooks/useData';
import { useBazaarScope } from '../hooks/useBazaar';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { useToast } from '../hooks/useToast';
import { day, dateOnly, dateTime } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, matches, methods, sumMoney } from '../utils/calculations';
import { eventProductKey, profitShareMoney, profitSharePercent, reimbursementProfitFor } from '../utils/reimbursementProfit';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import ReimbursementProfitBreakdown from './ReimbursementProfitBreakdown';
import StatCard from './StatCard';
import { BazaarSelect, Details, Field, FormDialog, Load, SearchField, Select, Status } from './Ui';

const statuses = ['Unpaid','Partially Paid','Fully Reimbursed'];
const sources = { general:'General funds',sales:'Collected sales',budget:'Allocated bazaar budget' };

async function loadReimbursements() {
  const [payables, payments, users] = await Promise.all([listPayables(), listReimbursements(), listRecorders()]);
  return { payables, payments, users:new Map(users.map((user) => [user.id,user.display_name])) };
}

const loadFunds = () => availableFunds();
const hasProduct = (row) => row.product_id != null || row.share_percentage != null;

async function loadProductProfits(agreementEvents, performanceEvents) {
  const data = { byExpense:new Map(),byProduct:new Map(),performance:new Map() };
  const agreementLoaders = agreementEvents.map((eventId) => async () => {
    const summary = await profitShareSummary(eventId);
    for (const row of summary.rows) {
      data.byExpense.set(row.expense_id,row);
      data.byProduct.set(eventProductKey(row),row);
    }
  });
  const performanceLoaders = performanceEvents.map((eventId) => async () => {
    const report = await productPerformance(eventId,{includeImages:false});
    for (const row of report.rows) {
      data.performance.set(eventProductKey({event_id:eventId,product_id:row.id}),{
        ...row,profit_after_direct:report.incomplete_orders > 0 ? null : row.profit_after_direct,
      });
    }
  });
  const load = [...agreementLoaders,...performanceLoaders];
  for (let offset=0; offset<load.length; offset+=6) await Promise.all(load.slice(offset,offset+6).map((fetch) => fetch()));
  return data;
}

function PayForm({ payable, event, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey('reimbursement',payable.id,payable.event_id);
  const requestId = useDraftRequest(key);
  const [allocation,setAllocation] = useDraftState('allocation','combined',{key});
  const [method,setMethod] = useDraftState('method','Cash',{key});
  const [source,setSource] = useDraftState('source','general',{key});
  const [entered,setEntered] = useDraftState('entered',null,{key});
  const sharing = payable.share_percentage != null;
  const open = ['upcoming','active'].includes(event?.status);
  const loadBudget = useCallback(() => open ? eventBudget(payable.event_id) : null,[open,payable.event_id]);
  const budget = useData(loadBudget,open ? 'events finance openings' : '');
  const checkGeneral = sharing && source === 'general';
  const funds = useData(checkGeneral ? loadFunds : nullLoader,checkGeneral ? 'orders finance openings' : '');
  const maximum = allocation === 'share' ? payable.profit_share_remaining : allocation === 'advance' ? payable.advance_remaining : payable.remaining;
  const currentAmount = entered ?? maximum;
  const balance = funds.data?.[method.toLowerCase()];
  return <FormDialog draftKey={key} title={t("Record Reimbursement")} submit={t("Record payment")} onClose={onClose} onSubmit={async (form) => {
    await recordReimbursement({
      p_id:requestId(), p_expense:payable.id, p_amount:form.get('amount'), p_method:form.get('method'),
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

function PaymentHistory({ payable, payments, users, event, share, shareQuery, onClose, onPay }) {
  useLanguage();
  const [receipt,setReceipt] = useState(null);
  const product = hasProduct(payable);
  async function loadReceipt() {
    setReceipt({ loading:true });
    try { setReceipt({ url:await signedImage('bazaar-receipts',payable.receipt_path) }); }
    catch (error) { setReceipt({ error:error.message }); }
  }
  return <Dialog title={payable.contributor + ' · ' + payable.name} onClose={onClose} wide>
    <Details entries={[
      ...(!product ? [['Bazaar',event?.name],['Original advance',money(payable.original_advance ?? payable.advanced)],
        ['Already paid',money(payable.reimbursed)],['Remaining payable',money(payable.remaining)]] : []),
      ['Purchase date',dateOnly(payable.record_date)],['Date recorded',dateTime(payable.recorded_at)],['Status',t(payable.status)],
      ['Description',payable.description || '—'],['Notes',payable.notes || '—'],
    ]} />
    {product && <>
      {(shareQuery.error || shareQuery.loading && !shareQuery.data) && <Load query={shareQuery}>{() => null}</Load>}
      <ReimbursementProfitBreakdown payable={payable} share={share} event={event} />
    </>}
    {payable.receipt_path && <div className="attachment">{receipt?.url
      ? <a className="button secondary" href={receipt.url} target="_blank" rel="noreferrer">{t("Open receipt")}</a>
      : <button className="button secondary" onClick={loadReceipt} disabled={receipt?.loading}>{t("Load receipt")}</button>}
      {receipt?.error && <p className="notice error">{translateError(receipt.error)}</p>}</div>}
    <h3 className="section-label">{t("Reimbursement Payment History")}</h3>
    <DataTable rows={payments} empty={t("No reimbursement payments recorded")} columns={[
      { key:'payment_date',label:'Date',render:(row) => dateOnly(row.payment_date) },
      { key:'amount',label:'Amount',render:(row) => money(row.amount) },
      ...(payable.share_percentage != null ? [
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
  const [expanded,setExpanded] = useState(null);
  const getEvent = (id) => events.find((item) => item.id === id);
  const scoped = (query.data?.payables ?? []).filter((row) => eventId === '' || (eventId && eventId === row.event_id));
  const agreements = scoped.filter((row) => row.share_percentage != null);
  const agreementProducts = new Set(agreements.map(eventProductKey));
  const eventKey = (rows) => [...new Set(rows.map((row) => row.event_id).filter(Boolean))].sort().join(',');
  const agreementEvents = eventKey(agreements);
  const performanceEvents = eventKey(scoped.filter((row) => row.product_id != null && !agreementProducts.has(eventProductKey(row))));
  const loadProfits = useCallback(() => loadProductProfits(agreementEvents ? agreementEvents.split(',') : [],
    performanceEvents ? performanceEvents.split(',') : []),[agreementEvents,performanceEvents]);
  const shareQuery = useData(loadProfits,agreementEvents || performanceEvents ? 'orders finance inventory events' : '');
  useFundsRefresh(shareQuery.reload,Boolean(agreementEvents || performanceEvents));
  const shareFor = (row) => !shareQuery.data && agreementProducts.has(eventProductKey(row)) ? undefined
    : reimbursementProfitFor(row,shareQuery.data);
  return <Load query={query}>{({ payables, payments, users }) => {
    const visible = scoped.filter((row) => (!status || status === row.status) && matches(search,row.name,row.description,row.contributor));
    const selected = payables.find((row) => row.id === dialog?.id);
    const contributorKey = (row) => row.contributor.trim().replace(/\s+/g,' ').toLowerCase();
    const unpaid = new Set(scoped.filter((row) => Number(row.remaining) > 0).map(contributorKey)).size;
    const grouped = groupBy(visible,contributorKey);
    const anySharing = agreements.length > 0;
    const products = new Map(scoped.filter(hasProduct).map((row) => [eventProductKey(row),shareFor(row)]));
    for (const row of agreements) products.set(eventProductKey(row),shareFor(row));
    const contributorShares = agreements.map(shareFor);
    const retainedShares = [...products.values()];
    const totalProfit = (shares,field) => shares.some((row) => row?.[field] == null) ? null : sumMoney(shares,field);
    const scopeLabel = eventId === '' ? t('All bazaars') : getEvent(eventId)?.name ?? t('Choose a bazaar');
    const scopeDetail = (includesEstimates) => includesEstimates ? `${scopeLabel} · ${t('Includes estimates')}` : scopeLabel;
    const table = (rows) => <div className="reimbursements-table"><DataTable rows={rows} empty={t("No matching personal advances")} expandedId={expanded}
      renderExpanded={(row) => <ReimbursementProfitBreakdown payable={row} share={shareFor(row)} event={getEvent(row.event_id)} />} columns={[
      { key:'contributor',label:'Contributor' },{ key:'name',label:'Product or expense',render:(row) => <>
        {row.product_name ?? row.name}
        {hasProduct(row) && <button type="button" className="text-button reimbursement-breakdown-toggle" aria-expanded={expanded === row.id}
          onClick={() => setExpanded(expanded === row.id ? null : row.id)}>{t('Profit share breakdown')}</button>}
      </> },
      { key:'event_id',label:'Bazaar',render:(row) => getEvent(row.event_id)?.name ?? '—' },
      { key:'advanced',label:'Original advance',render:(row) => money(row.original_advance ?? row.advanced) },
      ...(anySharing ? [
        { key:'profit_share',label:'Finalized profit share',render:(row) => {
          if (row.share_percentage == null) return '—';
          const share = shareFor(row);
          return <><span className="reimbursement-share-value">{profitShareMoney(share?.contributor_share)} ({profitSharePercent(row.share_percentage)})</span>
            {share && !share.finalized_at && <small className="muted block">{t('Estimated')}</small>}</>;
        } },
        { key:'profit_rate',label:'Profit Share (%)',render:(row) => profitSharePercent(row.share_percentage) },
        { key:'total_payable',label:'Total contributor payable',render:(row) => money(row.total_payable ?? row.advanced) },
      ] : []),
      { key:'reimbursed',label:'Already paid',render:(row) => money(row.reimbursed) },
      { key:'remaining',label:'Remaining payable',render:(row) => money(row.remaining) },
      { key:'status',label:'Status',render:(row) => <Status value={row.status} /> },
      { key:'actions',label:'Actions',render:(row) => <div className="table-actions">
        <button className="text-button" onClick={() => setDialog({ mode:'history', id:row.id })}>{t(hasProduct(row) ? 'View details and payments' : 'View payments')}</button>
        {Number(row.remaining) > 0 && <button className="text-button" onClick={() => setDialog({ mode:'pay', id:row.id })}>{t("Reimburse")}</button>}
      </div> },
    ]} /></div>;
    return <>
      <div className="stat-grid">
        <StatCard label="Total Personal Advances" value={money(sumMoney(scoped,'advanced'))} icon={Coins} detail={scopeLabel} />
        <StatCard label="Total Reimbursed" value={money(sumMoney(scoped,'reimbursed'))} icon={HandCoins} detail={scopeLabel} />
        <StatCard label="Outstanding Reimbursement Balance" value={money(sumMoney(scoped,'remaining'))} icon={Wallet} tone="red" detail={scopeLabel} />
        {eventId !== '' && <StatCard label="Outstanding reimbursements across all bazaars" value={money(sumMoney(payables,'remaining'))} icon={Wallet} tone="red" detail="All bazaars" />}
        <StatCard label="Unpaid Contributors" value={number(unpaid)} icon={Users} detail={scopeLabel} />
        <StatCard label="Total Contributor Profit Share" value={profitShareMoney(totalProfit(contributorShares,'contributor_share'))} icon={PieChart}
          detail={scopeDetail(contributorShares.some((row) => row && !row.finalized_at))} />
        <StatCard label="Total Bazaar Retained Profit from Personally Funded Products" value={profitShareMoney(totalProfit(retainedShares,'retained_profit'))} icon={Landmark}
          detail={scopeDetail(scoped.filter(hasProduct).some((row) => shareFor(row)?.finalized_at == null && getEvent(row.event_id)?.status !== 'completed'))} />
      </div>
      <div className="toolbar card-toolbar">
        <SearchField value={search} onChange={setSearch} placeholder={t("Search contributor or purchase")} />
        <BazaarSelect value={eventId} onChange={(id) => { setEventId(id); setDialog(null); setExpanded(null); }} modes={[[ '', 'All bazaars' ]]} />
        <Select label="Status" empty={t("All statuses")} translateOptions options={statuses} value={status} onChange={(event) => setStatus(event.target.value)} />
      </div>
      {shareQuery.error && <Load query={shareQuery}>{() => null}</Load>}
      {anySharing && grouped.size ? [...grouped].map(([key,rows]) => <details className="customer-event" key={key} open={grouped.size === 1 || undefined}>
        <summary>{rows[0].contributor} · {t('Remaining payable')} {money(sumMoney(rows,'remaining'))}</summary>
        <div className="customer-event-body"><Details entries={[
          ['Original advance',money(sumMoney(rows,(row) => row.original_advance ?? row.advanced))],['Finalized profit share',money(sumMoney(rows,'profit_share'))],
          ['Total contributor payable',money(sumMoney(rows,(row) => row.total_payable ?? row.advanced))],['Already paid',money(sumMoney(rows,'reimbursed'))],
        ]} />{table(rows)}</div>
      </details>) : table(visible)}
      {selected && dialog.mode === 'history' && <PaymentHistory payable={selected} payments={payments.filter((row) => row.expense_id === selected.id)} users={users}
        event={getEvent(selected.event_id)} share={shareFor(selected)} shareQuery={shareQuery}
        onClose={() => setDialog(null)} onPay={() => setDialog({ mode:'pay', id:selected.id })} />}
      {selected && dialog.mode === 'pay' && <PayForm payable={selected} event={getEvent(selected.event_id)} onClose={() => setDialog(null)} onSaved={() => {
        notify('Reimbursement recorded.');
        setDialog({ mode:'history', id:selected.id });
      }} />}
    </>;
  }}</Load>;
}
