import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Banknote, CalendarDays, Coins, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { deleteEvent, deletePreviousBazaar, listPreviousBazaars, savePreviousBazaar, setEventStatus } from '../services/bazaarService';
import { depositPreviousProfit, eventBudget, openingFundsForBazaar } from '../services/fundsService';
import { closingValues, inventoryValues, sellingPrice } from '../services/productService';
import { rows } from '../services/api';
import { compareEvents, financialOverview, financialSummary, reportData, staffData } from '../services/reportService';
import { Dialog } from '../components/ConfirmDialog';
import { Details, FormDialog, Header, Load, SearchField, Select, Status, Tabs } from '../components/Ui';
import { CreateBazaarDialog } from '../components/ProductSetup';
import CompleteBazaarDialog from '../components/CompleteBazaarDialog';
import EmptyState from '../components/EmptyState';
import DataTable from '../components/DataTable';
import SalesTable from '../components/SalesTable';
import ReportMetrics from '../components/ReportMetrics';
import ProductPerformance from '../components/ProductPerformance';
import StatCard from '../components/StatCard';
import { PreviousBazaarDetails, PreviousBazaarForm, PreviousProfitForm } from '../components/PreviousBazaar';
import { OrderDetails } from '../components/OrderDetails';
import { BundleBreakdown, BundlePriceList } from '../components/BundlePrices';
import { bundlePrices } from '../utils/bundlePricing';
import { weightedServingCost } from '../utils/pieceServing';
import { bazaarDate, day, dateOnly, dateTime } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { amount, cents, groupBy, humanize, indexBy, matches, orderNumber, sum, sumMoney } from '../utils/calculations';
import { productSales, remainingOpeningCash, scopeData } from '../utils/reporting';

const states = [['upcoming','Upcoming'],['active','Active'],['completed','Completed'],['cancelled','Cancelled']];

function matchesBazaar(search, event) {
  return matches(search,event.name,event.legacy_name) || matchesBazaarDate(search,event);
}

function matchesBazaarDate(search, event) {
  return matches(search,event.event_date,bazaarDate(event.event_date),dateOnly(event.event_date));
}

export default function BazaarHistory() {
  useLanguage();
  const admin = useAuth().profile.role === 'admin';
  const { events, active, eventsQuery, selectCreatedEvent } = useBazaar();
  const notify = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  const loadSummaries = useCallback(() => admin ? compareEvents(events,{includeOpeningCapital:true}) : Promise.resolve([]),[admin,events]);
  const totals = useData(loadSummaries,admin ? 'orders finance inventory openings' : '');
  const loadPrevious = useCallback(() => admin ? listPreviousBazaars({ includeDeposits:true }) : Promise.resolve([]),[admin]);
  const previous = useData(loadPrevious,admin ? 'history finance' : '');
  const previousRecord = previous.data?.find((item) => item.id === dialog?.id);
  const showPrevious = admin && (!status || status === 'completed');
  const selected = events.find((item) => item.id === dialog?.id);
  const create = (sourceEventId) => setDialog({ mode:'create', requestId:crypto.randomUUID(), sourceEventId });
  return <><Header title={t("Bazaar History")} subtitle={t("Start a bazaar, review past events, and trace their sales and collections.")}>
    {admin && <><button className="button secondary" onClick={() => setDialog({ mode:'previous-edit', requestId:crypto.randomUUID() })}><Plus size={17} />{t(" Add Previous Bazaar")}</button><button className="button primary" onClick={() => create()}><Plus size={17} />{t(" Create Bazaar")}</button></>}
  </Header><div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search bazaar dates")} /><Select label="Status" empty={t("All statuses")} translateOptions options={states} value={status} onChange={(e) => setStatus(e.target.value)} /></div>
  <Load query={eventsQuery}>{() => <Load query={totals}>{(summaries) => {
    const summaryMap = indexBy(summaries);
    const visible = events.filter((event) => (!status || status === event.status) && matchesBazaar(search,event));
    if (!visible.length) {
      if (showPrevious && (previous.loading || previous.data?.some((event) => matchesBazaarDate(search,event)))) return null;
      return <EmptyState title={t("No matching bazaars")}>{admin ? t("Add a bazaar or record a previous one.") : t("Events will appear when an administrator creates them.")}</EmptyState>;
    }
    return <div className="event-grid">{visible.map((event) => {
      const summary = summaryMap.get(event.id);
      return <article className={'event-card ' + (event.status === 'active' ? 'current' : '')} key={event.id}>
        <div className="event-card-head"><span className="stat-icon gold"><CalendarDays size={21} /></span><Status value={event.status} /></div>
        <h2>{event.name}</h2>
        {summary && <Details entries={[
          ['Capital',money(summary.capitalReceived ?? summary.capital)],['Sales',money(summary.sales)],['Collections',money(summary.collected)],['Expenses',money(summary.expenses)],
          ['Net profit',summary.profit == null ? 'Unavailable' : money(summary.profit)],['Unpaid balance',money(summary.unpaid)],['Orders',number(summary.orders)],['Items sold',number(summary.items)],
          ['Outstanding Abono',money(summary.outstanding_reimbursements ?? 0)],
        ]} />}
        <div className="actions wrap"><button className="button secondary" onClick={() => setDialog({ mode:'view', id:event.id })}>{t("View Bazaar Details")}</button>
          {admin && event.status === 'completed' && <button className="button secondary" onClick={() => create(event.id)}>{t("Use Products for New Bazaar")}</button>}
          {admin && event.status === 'upcoming' && <button className="button primary" disabled={Boolean(active)} title={active ? t("Complete the current bazaar first") : undefined} onClick={() => setDialog({ mode:'start', id:event.id })}>{t("Start Bazaar")}</button>}
          {admin && event.status === 'active' && <button className="button primary" onClick={() => setDialog({ mode:'complete', id:event.id })}>{t("Complete Bazaar")}</button>}
          {admin && event.inventory_isolated && <button className="button danger" onClick={() => setDialog({ mode:'delete', id:event.id })}>{t("Delete Bazaar")}</button>}
        </div>
      </article>;
    })}</div>;
  }}</Load>}</Load>
  {showPrevious && <Load query={previous}>{(records) => {
    const visible = records.filter((event) => matchesBazaarDate(search,event));
    if (!visible.length) return null;
    return <section><div className="section-heading"><h2>{t("Previous Bazaars")}</h2></div><div className="event-grid">{visible.map((event) => <article className="event-card" key={event.id}>
      <div className="event-card-head"><span className="stat-icon gold"><CalendarDays size={21} /></span><Status value="Completed" /></div>
      <h2>{dateOnly(event.event_date)}</h2>
      <Details entries={[[ 'Net profit',money(event.net_profit) ],['Recording method',event.recording_method === 'complete' ? 'Imported financial summary' : 'Imported profit only'],
        ...(event.profit_deposits?.length ? [['Available Funds','Net profit added']] : [])]}/>
      <div className="actions wrap"><button className="button secondary" onClick={() => setDialog({ mode:'previous-view', id:event.id })}>{t("View event")}</button><button className="button secondary" onClick={() => setDialog({ mode:'previous-edit', id:event.id })}>{t("Edit")}</button>
        {Number(event.net_profit)>0 && event.event_date<=day() && !event.profit_deposits?.length && <button className="button secondary" onClick={() => setDialog({ mode:'previous-deposit', id:event.id })}>{t("Add to Available Funds")}</button>}
        <button className="button danger" onClick={() => setDialog({ mode:'previous-delete', id:event.id })}>{t("Delete")}</button>
      </div>
    </article>)}</div></section>;
  }}</Load>}
  {dialog?.mode === 'previous-edit' && <PreviousBazaarForm record={previousRecord} onClose={close} onSave={async (values) => {
    await savePreviousBazaar({ ...values, id:previousRecord?.id ?? dialog.requestId });
    notify(previousRecord ? 'Previous bazaar updated.' : 'Previous bazaar recorded.');
    close(); previous.reload();
  }} />}
  {dialog?.mode === 'previous-view' && previousRecord && <PreviousBazaarDetails record={previousRecord} onClose={close} />}
  {dialog?.mode === 'previous-deposit' && previousRecord && <PreviousProfitForm record={previousRecord} onClose={close} onSave={async (cash,gcash) => {
    await depositPreviousProfit(previousRecord.id,cash,gcash);
    notify('Net profit added to Available Funds.'); close(); previous.reload();
  }} />}
  {admin && dialog?.mode === 'previous-delete' && previousRecord && <FormDialog title={t("Delete Previous Bazaar")} submit={t("Delete Previous Bazaar")} danger onClose={close} onSubmit={async () => {
    await deletePreviousBazaar(previousRecord.id);
    notify('Previous bazaar deleted.'); close(); previous.reload(); totals.reload();
  }}>
    <p className="full"><strong>{dateOnly(previousRecord.event_date)}</strong></p>
    <p className="notice danger-note full">{t("This permanently deletes this recorded previous bazaar.")}</p>
    {previousRecord.profit_deposits?.length > 0 && <div className="full">
      <p>{t("The posted profit will be deducted from Available Funds.")}</p>
      <Details entries={previousRecord.profit_deposits.map((deposit) => [deposit.payment_method,money(deposit.amount)])} />
    </div>}
  </FormDialog>}
  {dialog?.mode === 'create' && <CreateBazaarDialog events={events} requestId={dialog.requestId} sourceEventId={dialog.sourceEventId} onClose={close} onSaved={(id) => {
    selectCreatedEvent(id); notify('Bazaar created.'); close();
  }} />}
  {dialog?.mode === 'start' && selected && <FormDialog title={t("Start Bazaar")} onClose={close} submit={t("Start Bazaar")} onSubmit={async () => {
    await setEventStatus(selected.id,'active'); notify('Bazaar started.'); close(); eventsQuery.reload();
  }}><p className="full"><strong>{selected.name}</strong></p><p className="full">{t("New orders will be recorded under this bazaar.")}</p></FormDialog>}
  {dialog?.mode === 'complete' && selected && <CompleteBazaarDialog event={selected} events={events} onClose={close} onSaved={() => {
    notify('Bazaar completed.'); close(); eventsQuery.reload(); totals.reload();
  }} />}
  {admin && dialog?.mode === 'delete' && selected?.inventory_isolated && <FormDialog title={t("Delete Bazaar")} submit={t("Delete Bazaar")} danger onClose={close} onSubmit={async () => {
    await deleteEvent(selected.id);
    notify('Bazaar deleted.'); close(); eventsQuery.reload();
  }}>
    <p className="full"><strong>{selected.name}</strong></p>
    <p className="notice danger-note full">{t("This permanently removes this bazaar’s orders, payments, expenses, funds, and inventory. Use this for testing only.")}</p>
  </FormDialog>}
  {dialog?.mode === 'view' && selected && <EventDetails key={selected.id} event={selected} admin={admin} events={events} onClose={close} onChanged={totals.reload} />}
  </>;
}

function EventDetails({ event, admin, events, onClose, onChanged }) {
  useLanguage();
  const [tab,setTab] = useState('Overview');
  const [open,setOpen] = useState(null);
  const completed = event.status === 'completed';
  const load = useCallback(async () => {
    const [data,summary,values,opening,budget] = await Promise.all([admin ? reportData({event:event.id}) : staffData({event:event.id}),admin ? financialOverview({ event:event.id }) : null,
      admin && event.inventory_isolated ? completed ? closingValues(event.id) : inventoryValues() : [],
      admin ? openingFundsForBazaar(event.id) : null,admin ? eventBudget(event.id,true) : null]);
    let cashOnHand = null;
    if (opening) {
      const returns = completed ? data.capital.filter((row) => row.event_id === event.id && row.opening_return_ledger_id && !row.voided_at) : [];
      if (returns.length) {
        cashOnHand = sumMoney(returns.filter((row) => row.method === 'Cash'),'amount');
      } else {
        const to = completed && event.closed_at ? day(event.closed_at) : day();
        const funds = await financialSummary({ event:event.id, to, collection:true });
        cashOnHand = remainingOpeningCash(opening,scopeData(data,{ event:event.id, to }),funds);
      }
    }
    return { ...data, summary, values:indexBy(values), opening, cashOnHand, budget };
  },[admin,completed,event.id,event.inventory_isolated,event.closed_at]);
  const query = useData(load,admin ? 'catalog customers orders finance inventory openings' : 'catalog customers orders');
  const loadHistoricalPayments = useCallback(() => tab==='Payment history'
    ? rows('bazaar_previous_collections','id,event_id,amount,method,paid_at,reference,collection_event_id','paid_at',{
      filter:(request) => request.eq('event_id',event.id),
    }) : null,[tab,event.id]);
  const historicalPayments=useData(loadHistoricalPayments,tab==='Payment history' ? 'receivables' : '');
  if (!query.data) return <Dialog title={event.name} onClose={onClose} wide><Load query={query}>{() => null}</Load></Dialog>;
  const tabs = ['Overview','Product lineup','Transactions','Products sold','Payment history','Outstanding balances',...(admin ? ['Product Performance','Inventory movements','Capital contributions','Expenses','Reimbursements'] : [])];
  return <Load query={query}>{(data) => {
    const scoped = scopeData(data,{ event:event.id });
    const expenseCapital = sumMoney([...scoped.expenses,...scoped.capital.filter((row) => !row.opening_funds_id)],'amount');
    const orderMap = indexBy(data.sales);
    const payments = groupBy(data.payments,'sale_id');
    const productMap = indexBy(data.products);
    const categoryMap = indexBy(data.categories);
    const onView = (sale) => { if (sale) setOpen({ id:sale.id,mode:'view' }); };
    const onPay = (sale) => setOpen({ id:sale.id,mode:'pay' });
    const selected = open && orderMap.get(open.id);
    if (selected) return <OrderDetails sale={selected} payments={data.payments} customers={data.customers} recorders={data.recorders} initial={open.mode} onClose={() => setOpen(null)} onSaved={() => { query.reload(); onChanged(); }} />;
    return <Dialog title={event.name} onClose={onClose} wide>
      <Tabs items={tabs} value={tab} onChange={setTab} />
      {tab === 'Overview' && <><Details entries={[[ 'Status',<Status value={event.status} /> ],['Bazaar date',dateOnly(event.event_date)],['Started',dateTime(event.started_at)],['Completed',dateTime(event.closed_at)]]} />
        {admin ? <ReportMetrics compact summary={data.summary} expenseCapital={expenseCapital}>
          {data.budget?.fixed ? <>
            <StatCard label="Starting Budget" value={money(data.budget.starting)} icon={Coins} />
            <StatCard label="Remaining Budget" value={money(data.budget.remaining)} icon={Banknote}
              detail={completed ? t('Released back to general funds {amount}',{amount:money(data.budget.returned)}) : undefined} />
          </> : <>
          <StatCard label={t("Opening Balance")} value={data.opening ? money(amount(cents(data.opening.cash) + cents(data.opening.gcash))) : 'Not set'} icon={Coins}
            detail={Number(data.opening?.gcash) > 0 ? 'Cash ' + money(data.opening.cash) + ' · GCash ' + money(data.opening.gcash) : undefined} />
          <StatCard label="Cash on Hand" value={data.cashOnHand == null ? '—' : money(data.cashOnHand)} icon={Banknote}
            detail={data.opening && (completed ? 'Unused opening cash at completion' : 'Unused opening cash')} />
          </>}
        </ReportMetrics> : <Details entries={[[ 'Orders',scoped.sales.length ],['Items sold',sum(scoped.sales.flatMap((sale) => sale.sale_items),'quantity')],['Outstanding',money(sumMoney(scoped.sales,'balance'))]]} />}
        {admin && data.budget?.remaining != null && <Details entries={[
          ['Additional budget allocations',money(data.budget.additional)],['Budget Spending',money(data.budget.spent)],
          ...(!data.budget.fixed ? [['Remaining Budget',money(data.budget.remaining)]] : []),
          ...(data.budget.closed ? [
            ['Collected Sales Payments',money(data.budget.collected)],['Outstanding balance',money(data.budget.outstanding)],
            ['Actual product purchases',money(data.budget.product_costs)],['Total Personal Advances',money(data.budget.personal_advances)],
            ['Contributor Profit Share',money(data.budget.contributor_shares)],
            ['Bazaar retained earnings at completion',data.budget.retained_earnings == null ? t('Incomplete') : money(data.budget.retained_earnings)],
          ] : []),
        ]} />}
      </>}
      {tab === 'Product lineup' && event.inventory_isolated && <DataTable rows={data.products.filter((item) => item.event_id === event.id)} empty={t("No products were assigned to this bazaar")} columns={[
        { key:'product_name',label:'Product' },{ key:'serving_size',label:'Serving' },
        { key:'price',label:'Selling price',render:(item) => <>{money(sellingPrice(item))}<BundlePriceList bundles={bundlePrices(item)} /></> },
        { key:'stock',label:event.status === 'completed' ? 'Stock at completion' : 'Available stock',render:(item) => {
          const loose = completed ? item.closing_loose_pieces : item.loose_pieces;
          return <>{item.closing_stock ?? item.stock}{loose > 0 && <small className="block muted">{t('{count} loose pieces',{count:number(loose)})}</small>}</>;
        } },
        ...(admin ? [{ key:'value',label:'Stock value',render:(item) => money(data.values.get(item.id)?.stock_value ?? 0) },{ key:'cost',label:'Remaining stock cost per serving',render:(item) => {
          const qty = item.closing_stock ?? item.stock;
          const value = data.values.get(item.id)?.stock_value;
          return qty && value != null ? money(weightedServingCost({ ...item,stock:qty,stock_value:value,
            loose_pieces:completed ? item.closing_loose_pieces : item.loose_pieces })) : '—';
        } }] : []),
      ]} />}
      {tab === 'Product lineup' && !event.inventory_isolated && <>
        <p className="muted">{t("Products and prices come from recorded orders. Event inventory balances were unavailable for legacy shared stock.")}</p>
        <DataTable rows={scoped.sales.flatMap((sale) => sale.sale_items)} empty={t("No product prices recorded in orders")} columns={[
          { key:'product_name',label:'Product' },{ key:'serving_size',label:'Serving' },
          { key:'quantity',label:'Quantity' },{ key:'unit_price',label:'Recorded price',render:(item) => item.pricing_snapshot ? <BundleBreakdown pricing={item.pricing_snapshot} /> : money(item.unit_price) },
        ]} />
      </>}
      {['Transactions','Outstanding balances'].includes(tab) && <SalesTable compact orders={tab === 'Transactions' ? scoped.orders : scoped.sales.filter((sale) => sale.balance > 0)} events={events} paymentsByOrder={payments} onView={onView} onPay={onPay} />}
      {tab === 'Products sold' && <DataTable rows={productSales(scoped.sales)} columns={[{ key:'name',label:'Product' },{ key:'quantity',label:'Servings sold' },{ key:'sales',label:'Amount',render:(row) => money(row.sales) }]} />}
      {tab === 'Product Performance' && admin && <ProductPerformance event={event} />}
      {tab === 'Payment history' && <Load query={historicalPayments}>{(historical) => <DataTable
        rows={[...scoped.payments,...historical.filter((row) => row.event_id===event.id)].sort((a,b) => b.paid_at.localeCompare(a.paid_at))} columns={[
          { key:'sale_id',label:'Source',render:(row) => row.sale_id ? orderNumber(orderMap.get(row.sale_id)) : t('Imported previous balance') },
          { key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'paid_at',label:'Collected at',render:(row) => dateTime(row.paid_at) },
          { key:'reference',label:'Reference' },{ key:'collection_event_id',label:'Collection bazaar',render:(row) => events.find((item) => item.id === row.collection_event_id)?.name },
          { key:'actions',label:'Actions',render:(row) => row.sale_id && <button className="text-button" onClick={() => onView(orderMap.get(row.sale_id))}>{t("View order")}</button> },
        ]} />}</Load>}
      {tab === 'Inventory movements' && <DataTable rows={scoped.movements} columns={[
        { key:'product_id',label:'Product',render:(row) => productMap.get(row.product_id)?.product_name },{ key:'kind',label:'Movement',render:(row) => t(humanize(row.kind)) },{ key:'quantity',label:'Quantity' },{ key:'delta',label:'Stock change' },{ key:'stock_after',label:'Stock after' },{ key:'reason',label:'Reason' },{ key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },
      ]} />}
      {tab === 'Capital contributions' && <DataTable rows={scoped.capitalRecords} columns={[
        { key:'contributor',label:'Record' },{ key:'kind',label:'Type',render:(row) => t(row.kind === 'transfer' ? (row.source_event_id === event.id ? 'Transfer sent' : 'Transfer received') : humanize(row.kind)) },{ key:'amount',label:'Amount',render:(row) => money(row.kind === 'return' || row.source_event_id === event.id ? -Number(row.amount) : row.amount) },{ key:'method',label:'Method' },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
      ]} />}
      {tab === 'Expenses' && <DataTable rows={scoped.expenses} columns={[
        { key:'name',label:'Expense' },{ key:'category_id',label:'Category',render:(row) => categoryMap.get(row.category_id)?.name },{ key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
      ]} />}
      {tab === 'Reimbursements' && <>
        <Details entries={[[ 'Reimbursements paid',money(data.summary.reimbursement_outflows) ],['Outstanding Abono',money(data.summary.outstanding_reimbursements)]]} />
        <DataTable rows={scoped.reimbursements} empty={t("No reimbursements paid for this bazaar")} columns={[
          { key:'contributor',label:'Contributor',render:(row) => scoped.expenses.find((expense) => expense.id === row.expense_id)?.advance_contributor },
          { key:'payment_date',label:'Payment date',render:(row) => dateOnly(row.payment_date) },
          { key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'reference',label:'Reference' },
        ]} />
        <div className="form-actions"><Link className="button secondary" to={'/finance?tab=reimbursements&event=' + event.id}>{t("Open Reimbursements / Abono")}</Link></div>
      </>}
    </Dialog>;
  }}</Load>;
}
