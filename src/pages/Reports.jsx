import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Download, Printer } from 'lucide-react';
import { useBazaar, useBazaarScope } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { listPreviousBazaars } from '../services/bazaarService';
import { compareEvents, financialOverview, financialSummary } from '../services/reportService';
import { financialReportData } from '../services/previousBalanceService';
import { availableFunds, openingCapitalForBazaar } from '../services/fundsService';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { Breakdown, SeriesChart } from '../components/DeferredCharts';
import { BazaarSelect, DateRange, Header, Load, Panel, Select, Tabs } from '../components/Ui';
import DataTable from '../components/DataTable';
import OrderProducts from '../components/OrderProducts';
import ReportMetrics from '../components/ReportMetrics';
import ProductPerformance from '../components/ProductPerformance';
import { ProfitSharingPanel } from '../components/ProfitSharing';
import { bazaarDate, day, dateOnly, dateTime, inRange, rangeFor } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { humanize, indexBy, labelFor, orderNumber, productNames, sumMoney } from '../utils/calculations';
import { expenseBreakdown, productSales, scopeData, trends } from '../utils/reporting';
import { csv } from '../utils/exportCsv';

const reportTabs = [
  ['sales','Sales Report'],['products','Product Sales Report'],['product-performance','Product Performance'],['inventory','Inventory Report'],['expense-capital','Expense/Capital Report'],
  ['payments','Payment Collection Report'],['unpaid','Unpaid Customer Balance Report'],['profit','Profit and Loss Report'],['cash','Cash Flow Report'],['compare','Bazaar Event Comparison'],
];
const periods = [['all','All time'],['today','Today'],['week','This week'],['month','This month'],['custom','Custom range']];
const grouping = [['daily','Daily'],['weekly','Weekly'],['monthly','Monthly']];
const series = (key,name) => ({ key,name });
const noReportData = () => null;
const col = (key, label, format, value) => ({ key, label, value:value || ((row) => row[key]), format });
const spec = (rows, columns) => ({ rows, columns });
const fundsFlowLabels = [
  ['capital','Capital received'],['collected','Order collections after refunds'],['historical collections','Historical balance collections'],['expenses','Expense outflows'],
  ['outflows','Capital returned'],['adjustments','Balance adjustments'],['transfers','Cash / GCash transfers'],
  ['reimbursements','Reimbursements paid'],
];
const cashColumns = [col('label','Cash flow',t),col('cash','Cash',money),col('gcash','GCash',money),col('total','Combined',money)];

function centralizedCashReport(funds) {
  if (funds.before_cutoff) return spec([],cashColumns);
  const starting = { id:'opening',label:'Opening funds for this period',cash:funds.starting_cash,gcash:funds.starting_gcash,total:Number(funds.starting_cash)+Number(funds.starting_gcash) };
  const labels = [...fundsFlowLabels,...(funds.movements['budget reservations'] ? [['budget reservations','Bazaar budget reservations']] : [])];
  const movements = labels.map(([id,label]) => ({ id,label:t(label),...(funds.movements[id] || { cash:0,gcash:0,total:0 }) }));
  const closing = { id:'balance',label:'Closing available funds',cash:funds.cash,gcash:funds.gcash,total:funds.available };
  return spec([starting,...movements,closing],cashColumns);
}

function configureReport(tab, data, scoped, summary, comparison, timeline, events) {
  const productMap = indexBy(data.products);
  const eventMap = indexBy(events);
  const saleMap = indexBy(data.sales);
  const categoryMap = indexBy(data.categories);
  const customerMap = indexBy(data.customers);
  const source = (id) => eventMap.get(id)?.name ?? '—';
  const order = (row) => orderNumber(saleMap.get(row.sale_id));
  const moneyCol = (key,label) => col(key,label,money);
  if (tab === 'sales') return spec(timeline,[col('label','Period start'),moneyCol('sales','Sales'),col('orders','Orders',number),moneyCol('collected','Collections')]);
  if (tab === 'products') return spec(productSales(scoped.sales),[col('name','Product'),col('quantity','Servings sold',number),moneyCol('sales','Sales')]);
  if (tab === 'inventory') return spec(scoped.movements,[
    col('created_at','Date and time (Manila)',dateTime),col('event_id','Bazaar',source),col('product_id','Product',undefined,(row) => productMap.get(row.product_id)?.product_name),col('kind','Movement',(value) => t(humanize(value))),
    col('quantity','Quantity',number),col('delta','Stock change',number),col('stock_after','Stock after',number),
    col('allocated_cost','Recorded stock value',(value) => value == null ? '—' : money(value)),col('reason','Reason'),
  ]);
  if (tab === 'expense-capital') {
    const records = [
      ...scoped.expenses.map((row) => ({
        ...row, record:row.name, transaction:'Expense', type:row.accounting_type,
        funding:row.funding_source === 'personal' ? 'Personal Advance / Abono' : row.funding_source,
      })),
      ...scoped.capitalRecords.map((row) => ({
        ...row, record:row.contributor, transaction:'Capital', type:row.kind, funding:row.source_funding,
      })),
    ].sort((a,b) => b.record_date.localeCompare(a.record_date) || b.created_at.localeCompare(a.created_at));
    return spec(records,[
      col('record_date','Date',dateOnly),col('record','Record'),col('transaction','Transaction',t),col('type','Type',(value) => t(humanize(value))),
      col('category_id','Category',undefined,(row) => categoryMap.get(row.category_id)?.name),
      moneyCol('amount','Amount'),col('method','Method'),col('event_id','Bazaar',source),col('source_event_id','Source bazaar',source),col('funding','Funding',(value) => t(humanize(value))),
    ]);
  }
  if (tab === 'payments') return spec([...scoped.payments,...scoped.previousCollections].sort((a,b) => b.paid_at.localeCompare(a.paid_at)),[
    col('sale_id','Source',undefined,(row) => row.balance_id ? t('Historical balance collection') : order(row)),
    col('customer','Customer',undefined,(row) => row.balance_id ? customerMap.get(row.customer_id)?.name : saleMap.get(row.sale_id)?.customer_name),
    moneyCol('amount','Amount'),col('method','Method'),col('paid_at','Collected at (Manila)',dateTime),
    col('event_id','Original bazaar',undefined,(row) => row.balance_id ? dateOnly(row.bazaar_date) : source(row.event_id)),
    col('collection_event_id','Collection bazaar',source),col('reference','Reference'),
  ]);
  if (tab === 'unpaid') {
    const receivables = scoped.previousBalances.filter((row) => Number(row.balance) > 0);
    return spec([...scoped.sales.filter((sale) => Number(sale.balance) > 0),...receivables],[
      col('order_no','Source',undefined,(row) => row.bazaar_date ? t('Imported previous balance') : orderNumber(row)),
      col('customer_name','Customer',undefined,(row) => row.customer_name ?? customerMap.get(row.customer_id)?.name),
      col('status','Status',(value) => t(labelFor(value))),
      {
        ...col('products','Products',undefined,(row) => row.bazaar_date ? row.purchased_items : productNames(row)),
        render:(row) => row.bazaar_date ? row.purchased_items : <OrderProducts items={row.sale_items} />,
      },
      col('total','Original amount',money,(row) => row.bazaar_date ? row.original_amount : row.total),
      col('amount_paid','Recorded payments',money,(row) => row.bazaar_date ? row.collected : row.amount_paid),
      moneyCol('balance','Outstanding'),col('created_at','Entered at (Manila)',dateTime),
      col('event_id','Original bazaar',undefined,(row) => row.bazaar_date ? dateOnly(row.bazaar_date) : source(row.event_id)),
    ]);
  }
  if (tab === 'profit') return spec([
    ['Sales revenue',summary.sales],['Cost of goods sold',summary.complete_cost ? summary.cost : null],['Gross profit',summary.gross],
    ['Operating expenses',summary.operating],['Inventory losses',summary.inventory_losses],
    ['Purchase cost corrections',summary.purchase_cost_adjustments],['Net profit',summary.profit],
  ].map(([name,total]) => ({ id:name,name,total })),[col('name','Line item',t),col('total','Amount',(value) => value == null ? t('Unavailable') : money(value))]);
  if (tab === 'cash' && summary.funds) return centralizedCashReport(summary.funds);
  if (tab === 'cash') return spec([
    { id:'capital', label:'Capital contributions', records:scoped.contributions, total:summary.external_capital },
    { id:'transfers-in', label:'Transfers received', records:scoped.transfersIn, total:sumMoney(scoped.transfersIn,'amount') },
    { id:'transfers-out', label:'Transfers sent', records:scoped.transfersOut, total:-summary.transfers_out, outflow:true },
    { id:'returns', label:'Capital returned', records:scoped.returns, total:-summary.capital_returns, outflow:true },
    { id:'payments', label:'Collections after refunds', records:scoped.payments, total:summary.collected },
    { id:'historical-payments', label:'Historical balance collections to shared funds', records:scoped.previousCollections, total:sumMoney(scoped.previousCollections,'amount') },
    { id:'expenses', label:'Bazaar-funded expense outflows', records:scoped.expenses.filter((row) => row.funding_source !== 'personal'), total:-sumMoney(scoped.expenses.filter((row) => row.funding_source !== 'personal'),'amount'), outflow:true },
  ].map(({ records, outflow, ...row }) => ({
    ...row, cash:(outflow ? -1 : 1)*sumMoney(records.filter((record) => record.method === 'Cash'),'amount'),
    gcash:(outflow ? -1 : 1)*sumMoney(records.filter((record) => record.method === 'GCash'),'amount'),
  })).concat([{ id:'balance',label:'Closing available funds',cash:summary.closing?.cash ?? summary.cash,gcash:summary.closing?.gcash ?? summary.gcash,total:summary.closing?.available ?? summary.available }])
    .flatMap((row,index) => index === 0 && summary.opening
      ? [{ id:'opening',label:'Opening available funds',cash:summary.opening.cash,gcash:summary.opening.gcash,total:summary.opening.available },row] : [row]),[
    ...cashColumns,
  ]);
  return spec(comparison,[
    col('name','Bazaar date'),col('status','Record type',t),
    ...[['sales','Sales'],['collected','Collections'],['unpaid','Outstanding'],['expenses','Recorded expenses'],['profit','Net profit']]
      .map(([key,label]) => col(key,label,(value) => value == null ? t('Unavailable') : money(value))),
    col('orders','Orders',(value) => value == null ? t('Unavailable') : number(value)),
    col('items','Items sold',(value) => value == null ? t('Unavailable') : number(value)),
  ]);
}

function ReportChart({ tab, scoped, timeline, comparison, categories, funds }) {
  useLanguage();
  if (tab === 'sales') return <Panel title={t("Sales performance")}><SeriesChart type="area" data={timeline} series={[series('sales','Sales revenue'),series('collected','Collections')]} /></Panel>;
  if (tab === 'products') return <Panel title={t("Best-selling products")}><SeriesChart data={productSales(scoped.sales).slice(0,8)} currency={false} nameKey="name" series={[series('quantity','Servings sold')]} /></Panel>;
  if (tab === 'expense-capital') return <>
    <Panel title={t("Expenses and capital by date")}><SeriesChart data={timeline} series={[series('expenses','Expenses'),series('capital','Capital received')]} /></Panel>
    <Panel title={t("Expense breakdown")}><Breakdown data={expenseBreakdown(scoped.expenses,categories)} currency /></Panel>
  </>;
  if (tab === 'payments') return <Panel title={t("Collections by date")}><SeriesChart data={timeline} series={[series('collected','Order collections'),series('historical_collections','Historical balance collections')]} /></Panel>;
  if (tab === 'profit') return <Panel title={t("Revenue and expenses")}><SeriesChart data={timeline} series={[series('sales','Sales revenue'),series('expenses','Total expenses')]} /></Panel>;
  if (tab === 'cash' && funds) {
    if (funds.before_cutoff) return null;
    const rows = centralizedCashReport(funds).rows.slice(1,-1);
    return <Panel title={t("Cash and GCash movements")}><SeriesChart data={rows} series={[series('cash','Cash'),series('gcash','GCash')]} /></Panel>;
  }
  if (tab === 'cash') return <Panel title={t("Inflows and outflows")}><SeriesChart data={timeline} series={[series('capital','Capital received'),series('collected','Order collections'),series('historical_collections','Historical balance collections'),series('cash_expenses','Bazaar-funded expenses'),series('capital_out','Capital outflows')]} /></Panel>;
  if (tab === 'compare') return <Panel title={t("Bazaar performance")}><SeriesChart data={comparison} nameKey="name" series={[series('sales','Sales revenue'),series('expenses','Expense/Capital')]} /></Panel>;
  return null;
}

export default function Reports() {
  const language = useLanguage();
  const { events, eventsQuery, selected } = useBazaar();
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get('tab');
  const reportTab = ['capital','expenses'].includes(requestedTab) ? 'expense-capital' : requestedTab;
  const tab = reportTabs.some(([id]) => id === reportTab) ? reportTab : 'sales';
  const aggregateOnly = tab === 'product-performance';
  const imports = useData(tab === 'compare' ? listPreviousBazaars : noReportData,tab === 'compare' ? 'history' : '');
  const imported = imports.data;
  const [event, setEvent] = useBazaarScope('');
  const [period, setPeriod] = useState('all');
  const [custom, setCustom] = useState({});
  const [group, setGroup] = useState('daily');
  const [collection, setCollection] = useState(false);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [printing, setPrinting] = useState(false);
  const { from, to } = period === 'custom' ? custom : rangeFor(period,day());
  const comparing = tab === 'compare';
  const cashFlow = tab === 'cash';
  const eventScope = comparing ? '' : event;
  const collectionScope = (cashFlow && Boolean(eventScope)) || (tab === 'payments' && collection);
  const hasReportScope = !aggregateOnly && eventScope !== null;
  const loadReport = useCallback((signal) => hasReportScope
    ? financialReportData({ event:eventScope,collection:collectionScope,signal }) : null,[hasReportScope,eventScope,collectionScope]);
  const query = useData(loadReport,hasReportScope ? 'catalog customers orders receivables finance inventory' : '',{abortable:true});
  const loadTotals = useCallback(async () => {
    if (!hasReportScope) return null;
    const options = { event:eventScope, collection:collectionScope };
    const financials = (comparing ? financialSummary : financialOverview)({ ...options, from,to });
    const period = eventScope
      ? Promise.all([financials,openingCapitalForBazaar(eventScope)]).then(([summary,capitalReceived]) => ({
          ...summary, capitalReceived,
        }))
      : financials;
    if (!eventScope && cashFlow) {
      const [summary,funds] = await Promise.all([period,availableFunds({ from,to })]);
      return { ...summary,funds };
    }
    if (!cashFlow || !from) return period;
    const prior = new Date(from + 'T12:00:00+08:00');
    prior.setUTCDate(prior.getUTCDate() - 1);
    const [summary, opening, closing] = await Promise.all([
      period, financialSummary({ ...options, to:day(prior) }), financialSummary({ ...options, to }),
    ]);
    return { ...summary, opening, closing };
  },[hasReportScope,eventScope,from,to,collectionScope,comparing,cashFlow]);
  const totals = useData(loadTotals,hasReportScope ? 'events orders receivables finance inventory openings' : '');
  useFundsRefresh(totals.reload,hasReportScope);
  useFundsRefresh(query.reload,hasReportScope);
  const loadComparison = useCallback(async () => {
    if (tab !== 'compare') return [];
    const chosen = (item) => !first && !second || item.id === first || item.id === second;
    const native = await compareEvents(events.filter((item) => chosen(item) && item.status !== 'cancelled'),{ from,to });
    const snapshots = (imported ?? []).filter((item) => chosen(item) && inRange(item.event_date,from,to)).map((item) => ({
      id:item.id,event_date:item.event_date,name:'Bazaar — ' + bazaarDate(item.event_date) + ' (' + item.name + ')',
      status:item.recording_method === 'complete' ? 'Imported summary' : 'Imported profit only',
      profit:item.net_profit,sales:item.recording_method === 'complete' ? item.sales : null,
    }));
    return [...native,...snapshots].sort((a,b) => b.event_date.localeCompare(a.event_date));
  },[events,imported,tab,first,second,from,to]);
  const comparisonQuery = useData(loadComparison,tab === 'compare' ? 'events orders finance inventory' : '');
  const title = t(reportTabs.find(([id]) => id === tab)[1]);
  const comparable = [...events.filter((event) => event.status !== 'cancelled'),
    ...(imported ?? []).map((item) => ({ ...item, name:bazaarDate(item.event_date) + ' · ' + item.name + ' (imported)' }))];
  function print() {
    flushSync(() => setPrinting(true));
    try { window.print(); }
    finally { setPrinting(false); }
  }
  return <><Header title={t("Sales & Financial Reports")} subtitle={t("Review sales, collections, capital, and expenses by bazaar.")} />
    <Tabs items={reportTabs} value={tab} onChange={(id) => setParams(id === 'sales' ? {} : { tab:id })} />
    {tab === 'product-performance' ? <>
      <div className="toolbar card-toolbar"><BazaarSelect onChange={setEvent} /></div>
      <Load query={eventsQuery}>{() => <ProductPerformance event={selected} />}</Load>
    </> : <>
    <div className="toolbar card-toolbar">
      {comparing ? <><Select label={t("First bazaar")} options={comparable.map((item) => [item.id,item.name])} empty={t("Any bazaar")} value={first} onChange={(e) => { setFirst(e.target.value); if (e.target.value === second) setSecond(''); }} /><Select label={t("Second bazaar")} options={comparable.filter((item) => item.id !== first).map((item) => [item.id,item.name])} empty={t("Any bazaar")} value={second} onChange={(e) => setSecond(e.target.value)} /></> : <BazaarSelect value={event} onChange={setEvent} modes={[[ '', 'All bazaars' ]]} />}
      <Select label={t("Date scope")} translateOptions options={periods} value={period} onChange={(e) => setPeriod(e.target.value)} />{period === 'custom' && <DateRange filters={custom} setFilters={setCustom} />}
      {tab !== 'compare' && <Select label={t("Group by")} translateOptions options={grouping} value={group} onChange={(e) => setGroup(e.target.value)} />}
      {tab === 'payments' && <Select label={t("Payment attribution")} options={[[ 'original',t("Original order bazaar") ],['collection',t("Collection bazaar")]]} value={collection ? 'collection' : 'original'} onChange={(e) => setCollection(e.target.value === 'collection')} />}
    </div>
    {eventScope === null && <Load query={eventsQuery}>{() => <p className="muted">{t("Choose a bazaar to view its reports.")}</p>}</Load>}
    <Load query={query} hideStale>{(data) => <Load query={totals} hideStale>{(summary) => <Load query={comparisonQuery}>{(comparison) => {
      const scoped = scopeData(data,{ event:eventScope,from,to,collection:collectionScope });
      const timeline = trends(tab === 'payments' || tab === 'cash' ? scoped : { ...scoped,previousCollections:[] },group);
      const report = configureReport(tab,data,scoped,summary,comparison,timeline,events);
      const metrics = {
        ...summary,
        cash_collections:sumMoney(scoped.payments.filter((payment) => payment.method === 'Cash'),'amount'),
        gcash_collections:sumMoney(scoped.payments.filter((payment) => payment.method === 'GCash'),'amount'),
        ...(tab === 'unpaid' || tab === 'payments' || tab === 'cash' ? {
          receivables:Number(summary.unpaid) + sumMoney(scoped.previousBalances,'balance'),
          historical_collections:tab === 'cash' && summary.funds ? summary.funds.movements?.['historical collections']?.total ?? 0 : sumMoney(scoped.previousCollections,'amount'),
        } : {}),
      };
      const columns = report.columns.map((column) => ({ ...column, render:column.render ?? ((row) => {
        const value = column.value(row);
        return column.format && (value != null || column.key === 'profit' || tab === 'profit') ? column.format(value) : value ?? '—';
      }) }));
      const scope = [eventScope ? events.find((item) => item.id === eventScope)?.name : t('All bazaars'),from && t('From ') + dateOnly(from),to && t('Through ') + dateOnly(to),collectionScope && t('By collection bazaar')].filter(Boolean).join(' · ');
      return <><div className="actions report-actions"><button className="button secondary" disabled={!report.rows.length} onClick={() => csv('bazaar-' + tab + '-report',report.rows,report.columns.map((column) => [column.value,column.label]))}><Download size={17} />{t(" Export CSV")}</button><button className="button secondary" onClick={print}><Printer size={17} />{t(" Print report")}</button></div>
        <section className="report-print print-area">
          <div className="section-heading"><div><h2>{title}</h2><p>{scope}</p></div></div>
          {tab !== 'compare' && <ReportMetrics summary={metrics} sales={scoped.sales}
            adjustedProfitLabel={language === 'fil' ? 'Kita Bawas Utang' : undefined} />}
          {tab === 'cash' && summary.funds?.configured && <p className="notice">{summary.funds.before_cutoff ? t("The selected dates end before the opening balance.") : t('Business-wide movements use the end-of-day opening balance on {date}.',{ date:dateOnly(summary.funds.effective_date) })}</p>}
          {tab === 'cash' && eventScope && <p className="muted">{t("Choose All bazaars to see how reimbursements and historical balance collections affect shared Cash and GCash.")}</p>}
          {!summary.complete_cost && (tab === 'profit' || tab === 'sales') && <p className="notice">{t("Profit is unavailable because one or more sales have no cost-per-serving snapshot.")}</p>}
          <ReportChart tab={tab} scoped={scoped} timeline={timeline} comparison={comparison} categories={data.categories} funds={summary.funds} />
          {tab === 'profit' && eventScope && !from && !to && <ProfitSharingPanel event={events.find((item) => item.id === eventScope)} compact
            query={{ data:summary.sharing,error:summary.sharingError,reload:totals.reload }} />}
          {tab === 'inventory' && !eventScope && !from && !to && <Panel title={t("Current stock")}><DataTable rows={data.products} pageSize={printing ? Math.max(1,data.products.length) : 15} columns={[{ key:'product_name',label:'Product' },{ key:'stock',label:'Available servings' }]} /></Panel>}
          <DataTable key={tab} columns={columns} rows={report.rows} pageSize={printing ? Math.max(1,report.rows.length) : 15} empty={t("No records in this reporting period")} />
        </section>
      </>;
    }}</Load>}</Load>}</Load>
    </>}
  </>;
}
