import { useCallback, useState } from 'react';
import { CalendarDays, ChartNoAxesColumnIncreasing, Clock3, Coins, CreditCard, HandCoins, Package, Plus, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import banner from '../assets/branding/food-bazaar-banner.jpg';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { financialSummary, reportData, staffData } from '../services/reportService';
import { Breakdown, SeriesChart } from '../components/Charts';
import { DateRange, Load, Panel, Select, Status } from '../components/Ui';
import DataTable from '../components/DataTable';
import StatCard from '../components/StatCard';
import EmptyState from '../components/EmptyState';
import FundsTracker from '../components/FundsTracker';
import { day, dateOnly, dateTime, rangeFor } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { indexBy, labelFor, orderNumber, sum, sumMoney } from '../utils/calculations';
import { productSales, scopeData, trends } from '../utils/reporting';

const periods = [['current','Current Bazaar'],['previous','Previous Bazaar'],['today','Today'],['week','This Week'],['month','This Month'],['custom','Custom Date Range'],['all','All Time']];
export default function Dashboard() {
  const admin = useAuth().profile.role === 'admin';
  const { events, active, settings, eventsQuery } = useBazaar();
  const [period, setPeriod] = useState('current');
  const [custom, setCustom] = useState({});
  const previous = events.filter((event) => event.status === 'completed').sort((a,b) => (b.closed_at || b.event_date).localeCompare(a.closed_at || a.event_date))[0];
  const selected = period === 'current' ? active : period === 'previous' ? previous : null;
  const hasEventScope = ['current','previous'].includes(period);
  const missingScope = hasEventScope && !selected;
  const today = day();
  const dates = period === 'custom' ? custom : rangeFor(period,today);
  const event = selected?.id;
  const dataEvent = missingScope ? 'missing' : event;
  const query = useData(admin ? reportData : staffData);
  const loadSummary = useCallback(async () => {
    if (!admin || missingScope) return missingScope ? { profit:0 } : {};
    const options = { event, collection:true };
    const period = financialSummary({ ...options, from:dates.from, to:dates.to });
    const [summary, daily, balance] = await Promise.all([period,financialSummary({ event, from:today, to:today }),
      dates.from ? financialSummary({ ...options, to:dates.to }) : period]);
    return { ...summary, today:daily.sales, remaining_capital:balance.remaining_capital };
  }, [admin,event,dates.from,dates.to,today,missingScope]);
  const totalsQuery = useData(loadSummary);
  return <>
    <section className="dashboard-banner" style={{ '--banner': 'url("' + (settings?.banner || banner) + '")' }}>
      <div className="banner-content"><div className="banner-event"><CalendarDays size={16} /> {active ? 'Active bazaar' : 'Bazaar management'}</div><h1>{active?.name || settings?.organization || 'KKC Food Bazaar'}</h1>
        <p>{active ? [dateOnly(active.event_date),active.location].filter(Boolean).join(' · ') : 'No bazaar is currently active.'}</p>
        <div className="actions wrap"><Link className="button primary" to={active ? '/orders/new' : '/bazaars'}>{active ? <><Plus size={17} /> New Order</> : 'View bazaars'}</Link></div>
      </div>
    </section>
    {admin && <FundsTracker mode="dashboard" />}
    <div className="dashboard-tools"><div><h2>Overview</h2><p>{selected?.name || periods.find(([id]) => id === period)?.[1]}</p></div><div className="toolbar"><Select label="Dashboard period" options={periods} value={period} onChange={(e) => setPeriod(e.target.value)} />{period === 'custom' && <DateRange filters={custom} setFilters={setCustom} />}</div></div>
    <div className="actions wrap quick-actions"><Link className="button secondary" to="/orders/new"><ShoppingBag size={16} /> New Order</Link>{admin && <><Link className="button secondary" to="/finance?tab=expenses&new=1"><ReceiptText size={16} /> Add Expense</Link><Link className="button secondary" to="/finance?tab=capital&new=1"><Coins size={16} /> Add Capital</Link></>}<Link className="button secondary" to="/payments?tab=unpaid"><CreditCard size={16} /> Record Payment</Link></div>
    <Load query={eventsQuery}>{() => <Load query={query}>{(data) => <Load query={totalsQuery}>{(totals) => {
      const scoped = scopeData(data, { event:dataEvent, ...dates, collection:true });
      const todaySales = scopeData(data,{ event:dataEvent, from:today, to:today }).sales;
      const items = scoped.sales.flatMap((sale) => sale.sale_items);
      const chart = trends(scoped);
      const bestseller = productSales(scoped.sales).slice(0,6).map((item) => ({ name:item.name,value:item.quantity }));
      const products = data.products.filter((item) => item.is_active);
      const low = products.filter((item) => item.stock > 0 && item.stock <= item.low_stock_threshold);
      const out = products.filter((item) => !item.stock);
      const salesById = indexBy(data.sales);
      const records = [
        ['Orders',scoped.orders.length],['Payments',scoped.payments.length],['Expenses',scoped.expenses.length],
      ];
      const metrics = [
        ['Total Sales',money(totals.sales ?? sumMoney(scoped.sales,'total')),Wallet],
        ["Today's Sales",money(totals.today ?? sumMoney(todaySales,'total')),CalendarDays],
        ...(admin ? [['Total Capital / Puhunan',money(totals.capital ?? 0),Coins],['Total Expenses',money(totals.expenses ?? 0),ReceiptText,'red'],['Net Profit',totals.profit == null ? 'Unavailable' : money(totals.profit),ChartNoAxesColumnIncreasing,'red',totals.profit == null ? 'Missing cost snapshots' : undefined]] : []),
        ['Total Collected Payments',money(totals.collected ?? sumMoney(scoped.payments,'amount')),HandCoins],
        ['Total Unpaid Balance',money(totals.unpaid ?? sumMoney(scoped.sales,'balance')),Clock3,'red'],
        ...(admin ? [['Remaining Capital',money(totals.remaining_capital ?? 0),Coins]] : []),
        ['Total Orders',number(totals.orders ?? scoped.sales.length),ShoppingBag],
        ['Total Items Sold',number(totals.items ?? sum(items,'quantity')),Package],
      ];
      if (missingScope) return <><div className="stat-grid dashboard-stats">{metrics.map(([label,value,icon,tone,detail]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} detail={detail} />)}</div><div className="dashboard-grid"><EmptyState title={period === 'current' ? 'No active bazaar yet' : 'No completed bazaars yet'}>Choose a different period to see sales and collections.</EmptyState><InventoryOverview products={products} low={low} out={out} /></div></>;
      return <><div className="stat-grid dashboard-stats">{metrics.map(([label,value,icon,tone,detail]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} detail={detail} />)}</div>
      <div className="dashboard-grid">
        <Panel title="Daily sales"><SeriesChart type="area" data={chart} series={[{ key:'sales',name:'Sales' }]} /></Panel>
        <Panel title="Payment status"><Breakdown data={[
          { name:'Paid',value:scoped.sales.filter((sale) => sale.status === 'paid').length,color:'#29804d' },
          { name:'Partially paid',value:scoped.sales.filter((sale) => sale.status === 'partial').length,color:'#d57941' },
          { name:'Unpaid',value:scoped.sales.filter((sale) => sale.status === 'unpaid').length,color:'#AD1014' },
        ]} /></Panel>
        <Panel title="Sales performance"><SeriesChart data={chart} currency={false} series={[{ key:'orders',name:'Orders',color:'#F5BB0C' }]} /></Panel>
        <Panel title="Best-selling products"><Breakdown data={bestseller} /></Panel>
        {admin && <Panel title="Revenue versus expenses"><SeriesChart data={chart} series={[{ key:'sales',name:'Sales revenue' },{ key:'expenses',name:'Expenses' }]} /></Panel>}
        <InventoryOverview products={products} low={low} out={out} />
      </div>
      <div className="section-heading"><h2>Recent activity</h2><span>{records.filter(([,count],i) => count || i < 2).map(([label,count]) => count + ' ' + label.toLowerCase()).join(' · ')}</span></div>
      <div className="dashboard-grid activity-grid">
        <Panel title="Recent customer orders" action={<Link className="text-button" to="/transactions">All transactions</Link>}><DataTable pageSize={5} rows={scoped.orders.slice(0,5)} empty="No recent transactions" columns={[
          { key:'order',label:'Order',render:(sale) => <strong>{orderNumber(sale)}</strong> },{ key:'customer_name',label:'Customer' },{ key:'total',label:'Amount',render:(sale) => money(sale.total) },{ key:'status',label:'Status',render:(sale) => <Status value={labelFor(sale.status)} /> },{ key:'created_at',label:'Order date',render:(sale) => dateTime(sale.created_at) },
        ]} /></Panel>
        <Panel title="Recent payments" action={<Link className="text-button" to="/payments">All payments</Link>}><DataTable rows={scoped.payments.slice(0,5)} empty="No recent payments" columns={[
          { key:'sale_id',label:'Order',render:(pay) => orderNumber(salesById.get(pay.sale_id)) },{ key:'method',label:'Method' },{ key:'amount',label:'Amount',render:(pay) => money(pay.amount) },{ key:'paid_at',label:'Collected at',render:(pay) => dateTime(pay.paid_at) },
        ]} /></Panel>
        {admin && <Panel title="Recent expenses" action={<Link className="text-button" to="/finance?tab=expenses">All expenses</Link>}><DataTable rows={scoped.expenses.slice(0,5)} empty="No recent expenses" columns={[
          { key:'name',label:'Expense' },{ key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
        ]} /></Panel>}
      </div></>;
    }}</Load>}</Load>}</Load>
  </>;
}

function InventoryOverview({ products, low, out }) {
  return <Panel title="Inventory overview" action={<Link className="text-button" to="/products">View inventory</Link>}>
    <div className="inventory-summary"><div><strong>{number(sum(products,'stock'))}</strong><span>Servings in stock</span></div><div><strong>{low.length}</strong><span>Low stock</span></div><div><strong>{out.length}</strong><span>Out of stock</span></div></div>
    {[...out,...low].length ? <ul className="alert-list">{[...out,...low].slice(0,6).map((item) => <li key={item.id}><span>{item.product_name}</span><Status value={item.stock ? item.stock + ' left' : 'Out of stock'} /></li>)}</ul> : <p className="muted">No stock alerts.</p>}
  </Panel>;
}
