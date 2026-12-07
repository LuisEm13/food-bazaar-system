import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { CalendarDays, ChartNoAxesColumnIncreasing, Clock3, Coins, HandCoins, Package, ShoppingBag, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import banner from '../assets/branding/food-bazaar-banner.webp';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { dashboardData, financialOverview } from '../services/reportService';
import { closingValues } from '../services/productService';
import { Breakdown, SeriesChart } from '../components/DeferredCharts';
import { DateRange, EventSelect, Load, Panel, Select, Status } from '../components/Ui';
import DataTable from '../components/DataTable';
import StatCard from '../components/StatCard';
import { ProfitSharingPanel } from '../components/ProfitSharing';
import ProfitReceivableCards from '../components/ProfitReceivableCards';
import EmptyState from '../components/EmptyState';
import { dateOnly, dateTime, rangeFor } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { indexBy, labelFor, orderNumber, sum, sumMoney } from '../utils/calculations';
import { productSales, scopeData, trends } from '../utils/reporting';

const periods = [['current','Current Active Bazaar'],['upcoming','Upcoming Bazaar'],['previous','Previous Bazaar'],['specific','Specific Bazaar Date'],['all','All Bazaars'],['today','Today'],['week','This Week'],['month','This Month'],['custom','Custom Date Range']];
function DashboardMetrics({totals,scoped,sales}) {
  const display = (formatter,value) => value == null ? '?' : formatter(value);
  const metrics = [
    ['Total Sales',display(money,totals?.sales ?? (scoped && sumMoney(scoped.sales,'total'))),Wallet],
    ...(totals ? [
      ['Actual Product Purchases',display(money,totals.purchases),Coins],
      ['Gross Profit',totals.gross == null ? 'Incomplete' : money(totals.gross),ChartNoAxesColumnIncreasing],
    ] : []),
    ['Total Collected Payments',display(money,totals?.collected ?? (scoped && sumMoney(scoped.payments,'amount'))),HandCoins],
    ...(!totals ? [['Total Unpaid Balance',display(money,scoped && sumMoney(scoped.sales,'balance')),Clock3,'red']] : []),
    ['Unpaid orders',display(number,totals?.unpaid_orders ?? (scoped && scoped.sales.filter((item) => item.balance > 0).length)),Clock3],
    ['Total Orders',display(number,totals?.orders ?? scoped?.orders.length),ShoppingBag],
    ['Total Items Sold',display(number,totals?.items ?? (scoped && sum(scoped.sales.flatMap((sale) => sale.sale_items),'quantity'))),Package],
  ];
  return <div className="stat-grid dashboard-stats">{totals && <ProfitReceivableCards summary={totals} sales={sales} unavailable="Incomplete" />}
    {metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}</div>;
}

export default function Dashboard() {
  useLanguage();
  const admin = useAuth().profile.role === 'admin';
  const { events, active, settings, eventsQuery } = useBazaar();
  const [period, setPeriod] = useState('current');
  const [custom, setCustom] = useState({});
  const [specific, setSpecific] = useState('');
  const previous = events.find((event) => event.status === 'completed');
  const upcoming = events.filter((event) => event.status === 'upcoming').at(-1);
  const selected = period === 'current' ? active : period === 'previous' ? previous : period === 'upcoming' ? upcoming
    : period === 'specific' ? events.find((event) => event.id === specific) : null;
  const hasEventScope = ['current','previous','upcoming','specific'].includes(period);
  const missingScope = hasEventScope && !selected;
  const dates = period === 'custom' ? custom : rangeFor(period);
  const event = selected?.id;
  const inventoryEvent = selected ? selected.inventory_isolated ? event : null : undefined;
  const loadData = useCallback((signal) => missingScope ? null
    : dashboardData({event,inventoryEvent,from:dates.from,to:dates.to,admin,signal}),[admin,event,inventoryEvent,dates.from,dates.to,missingScope]);
  const query = useData(loadData,admin ? 'catalog orders finance inventory' : 'catalog orders',{abortable:true});
  const loadSummary = useCallback(async () => {
    if (!admin || missingScope) return missingScope ? { profit:0 } : {};
    return financialOverview({ event, from:dates.from, to:dates.to });
  }, [admin,event,dates.from,dates.to,missingScope]);
  const totalsQuery = useData(loadSummary,admin && !missingScope ? 'events orders finance inventory' : '');
  useFundsRefresh(totalsQuery.reload,admin && !missingScope);
  const closedId = selected?.inventory_isolated && selected.status === 'completed' ? selected.id : null;
  const loadClosing = useCallback(() => admin && closedId ? closingValues(closedId) : Promise.resolve([]),[admin,closedId]);
  const closingQuery = useData(loadClosing,admin && closedId ? 'catalog inventory' : '');
  return <>
    <section className="dashboard-banner" style={{ '--banner': 'url("' + (settings?.banner || banner) + '")' }}>
      <div className="banner-content"><div className="banner-event"><CalendarDays size={16} /> {active ? t("Active bazaar") : t("Bazaar management")}</div><h1>{active?.name || settings?.organization || 'KKC Food Bazaar'}</h1>
        {active?.location && <p>{active.location}</p>}
        {!active && <><p>{t("No bazaar is currently active.")}</p><div className="actions wrap"><Link className="button primary" to="/bazaars">{t("View bazaars")}</Link></div></>}
      </div>
    </section>
    <div className="dashboard-tools"><div><h2>{hasEventScope ? t("Bazaar overview") : t("Performance overview")}</h2><p>{selected?.name || t(periods.find(([id]) => id === period)?.[1])}</p>{selected && <Status value={selected.status} />}</div><div className="toolbar"><Select label={t("Dashboard period")} translateOptions options={periods} value={period} onChange={(e) => setPeriod(e.target.value)} />{period === 'specific' && <EventSelect events={events} value={specific} empty={t("Choose a bazaar date")} onChange={(event) => setSpecific(event.target.value)} />}{period === 'custom' && <DateRange filters={custom} setFilters={setCustom} />}</div></div>
    <Load query={eventsQuery}>{() => missingScope
      ? <EmptyState title={period === 'specific' ? t("Choose a bazaar date") : t("No bazaar for this selection")}>{t("Choose a different date to see sales and collections.")}</EmptyState>
      : <>
    {admin && <Load query={totalsQuery} hideStale>{(totals) => <>
      <DashboardMetrics totals={totals} sales={query.data?.sales} />
      {selected && <ProfitSharingPanel event={selected} compact query={{ data:totals.sharing,error:totals.sharingError,reload:totalsQuery.reload }} />}
    </>}</Load>}
    <Load query={query} hideStale>{(data) => {
      const scoped = scopeData(data, { event, ...dates });
      const chart = trends(scoped);
      const bestseller = productSales(scoped.sales).slice(0,6).map((item) => ({ name:item.name,value:item.quantity }));
      const products = data.products.filter((item) => item.is_active && !missingScope &&
        (!selected || (selected.inventory_isolated ? item.event_id === selected.id : item.event_id == null)))
        .map((item) => ({ ...item, stock:closedId ? item.closing_stock ?? 0 : item.stock }));
      const low = products.filter((item) => item.stock > 0 && item.stock <= item.low_stock_threshold);
      const out = products.filter((item) => !item.stock);
      const salesById = indexBy(data.sales);
      const records = [
        ['Orders',scoped.orders.length],['Payments',scoped.payments.length],['Expenses',scoped.expenses.length],
      ];
      return <>{!admin && <DashboardMetrics scoped={scoped} />}
      <div className="dashboard-grid">
        <Panel title={t("Daily sales")}><SeriesChart defer type="area" data={chart} series={[{ key:'sales',name:'Sales' }]} /></Panel>
        <Panel title={t("Payment status")}><Breakdown defer data={[
          { name:'Paid',value:scoped.sales.filter((sale) => sale.status === 'paid').length,color:'#29804d' },
          { name:'Partially paid',value:scoped.sales.filter((sale) => sale.status === 'partial').length,color:'#d57941' },
          { name:'Unpaid',value:scoped.sales.filter((sale) => sale.status === 'unpaid').length,color:'#AD1014' },
        ]} /></Panel>
        <Panel title={t("Sales performance")}><SeriesChart defer data={chart} currency={false} series={[{ key:'orders',name:'Orders',color:'#F5BB0C' }]} /></Panel>
        <Panel title={t("Best-selling products")}><Breakdown defer data={bestseller} /></Panel>
        {admin && <Panel title={t("Revenue versus expenses")}><SeriesChart defer data={chart} series={[{ key:'sales',name:'Sales revenue' },{ key:'expenses',name:'Expenses' }]} /></Panel>}
        <InventoryOverview products={products} low={low} out={out} eventId={selected?.id} value={closedId && admin && closingQuery.data ? sumMoney(closingQuery.data,'stock_value') : null} />
      </div>
      <div className="section-heading"><h2>{t("Recent activity")}</h2><span>{records.filter(([,count],i) => count || i < 2).map(([label,count]) => count + ' ' + label.toLowerCase()).join(' · ')}</span></div>
      <div className="dashboard-grid activity-grid">
        <Panel title={t("Recent customer orders")} action={<Link className="text-button" to="/transactions">{t("All transactions")}</Link>}><DataTable pageSize={5} rows={scoped.orders.slice(0,5)} empty={t("No recent transactions")} columns={[
          { key:'order',label:'Order',render:(sale) => <strong>{orderNumber(sale)}</strong> },{ key:'customer_name',label:'Customer' },{ key:'total',label:'Amount',render:(sale) => money(sale.total) },{ key:'status',label:'Status',render:(sale) => <Status value={labelFor(sale.status)} /> },{ key:'created_at',label:'Order date',render:(sale) => dateTime(sale.created_at) },
        ]} /></Panel>
        <Panel title={t("Recent payments")} action={<Link className="text-button" to="/payments?tab=all">{t("All payments")}</Link>}><DataTable rows={scoped.payments.slice(0,5)} empty={t("No recent payments")} columns={[
          { key:'sale_id',label:'Order',render:(pay) => orderNumber(pay.sale ?? salesById.get(pay.sale_id)) },{ key:'method',label:'Method' },{ key:'amount',label:'Amount',render:(pay) => money(pay.amount) },{ key:'paid_at',label:'Collected at',render:(pay) => dateTime(pay.paid_at) },
        ]} /></Panel>
        {admin && <Panel title={t("Recent expenses")} action={<Link className="text-button" to="/finance?tab=expenses">{t("All expenses")}</Link>}><DataTable rows={scoped.expenses.slice(0,5)} empty={t("No recent expenses")} columns={[
          { key:'name',label:'Expense' },{ key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
        ]} /></Panel>}
      </div></>;
    }}</Load></>}</Load>
  </>;
}

function InventoryOverview({ products, low, out, eventId, value }) {
  useLanguage();
  return <Panel title={t("Inventory overview")} action={<Link className="text-button" to={eventId ? '/products?event=' + eventId : '/products'}>{t("View inventory")}</Link>}>
    <div className="inventory-summary"><div><strong>{number(sum(products,'stock'))}</strong><span>{t("Servings in stock")}</span></div><div><strong>{low.length}</strong><span>{t("Low stock")}</span></div><div><strong>{out.length}</strong><span>{t("Out of stock")}</span></div></div>
    {value != null && <p className="muted">{t("Stock value at completion: ")}{money(value)}</p>}
    {[...out,...low].length ? <ul className="alert-list">{[...out,...low].slice(0,6).map((item) => <li key={item.id}><span>{item.product_name}</span><Status value={item.stock ? item.stock + ' left' : 'Out of stock'} /></li>)}</ul> : <p className="muted">{t("No stock alerts.")}</p>}
  </Panel>;
}
