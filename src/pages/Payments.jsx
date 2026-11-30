import { useState } from 'react';
import { Banknote, CreditCard, HandCoins, Hourglass, Wallet } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { DateRange, EventSelect, Header, Load, SearchField, Select, Tabs } from '../components/Ui';
import DataTable from '../components/DataTable';
import SalesTable from '../components/SalesTable';
import { OrderDetails } from '../components/OrderDetails';
import { Dialog } from '../components/ConfirmDialog';
import StatCard from '../components/StatCard';
import Receipt from '../components/Receipt';
import { useData } from '../hooks/useData';
import { useBazaar } from '../hooks/useBazaar';
import { salesData } from '../services/salesService';
import { dateTime, inRange } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, indexBy, matches, orderNumber, paymentLabels, sumMoney, validSales } from '../utils/calculations';

const tabs = [['all','All Payments'],['unpaid','Unpaid Orders'],['partial','Partially Paid Orders'],['paid','Fully Paid Orders']];
export default function Payments() {
  const query = useData(salesData);
  const { events } = useBazaar();
  const [params, setParams] = useSearchParams();
  const tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'all';
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ event: '', status: '' });
  const [detail, setDetail] = useState(null);
  const eventName = (id) => events.find((event) => event.id === id)?.name || '—';
  return <><Header title="Payments & Unpaid Orders" subtitle="Record collections and follow up on balances across bazaars." />
    <Load query={query}>{(data) => {
      const bySale = indexBy(data.sales);
      const paysBySale = groupBy(data.payments,'sale_id');
      const inScope = (sale) => sale && (!filter.event || sale.event_id === filter.event) && matches(search,sale.customer_name,orderNumber(sale)) && (!filter.status || sale.status === filter.status);
      const sales = validSales(data.sales).filter((sale) => inScope(sale) && inRange(sale.created_at,filter.from,filter.to));
      const payments = data.payments.filter((pay) => inScope(bySale.get(pay.sale_id)) && inRange(pay.paid_at,filter.from,filter.to));
      const count = (status) => sales.filter((sale) => sale.status === status).length;
      const selected = detail && bySale.get(detail.id);
      return <><div className="stat-grid">
        <StatCard label="Collected payments" value={money(sumMoney(payments,'amount'))} icon={HandCoins} /><StatCard label="Unpaid balance" value={money(sumMoney(sales,'balance'))} icon={Hourglass} tone="red" />
        <StatCard label="Partially paid orders" value={number(count('partial'))} icon={CreditCard} /><StatCard label="Unpaid orders" value={number(count('unpaid'))} icon={Hourglass} tone="red" />
        <StatCard label="Cash payments" value={money(sumMoney(payments.filter((pay) => pay.method === 'Cash'),'amount'))} icon={Banknote} /><StatCard label="GCash payments" value={money(sumMoney(payments.filter((pay) => pay.method === 'GCash'),'amount'))} icon={Wallet} />
      </div><Tabs items={tabs} value={tab} onChange={(id) => { setParams(id === 'all' ? {} : { tab: id }); setFilter({ ...filter, status: '' }); }} />
        <div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder="Customer or order number" /><EventSelect events={events} value={filter.event} onChange={(event) => setFilter({ ...filter, event: event.target.value })} /><DateRange filters={filter} setFilters={setFilter} />{tab === 'all' && <Select label="Order status" options={paymentLabels} empty="All statuses" value={filter.status} onChange={(event) => setFilter({ ...filter, status: event.target.value })} />}</div>
        {tab === 'all' ? <DataTable rows={payments} empty="No matching payments" columns={[
          { key:'order', label:'Order', render:(row) => orderNumber(bySale.get(row.sale_id)) },
          { key:'customer', label:'Customer', render:(row) => bySale.get(row.sale_id)?.customer_name },
          { key:'amount', label:'Amount', render:(row) => <strong className={row.amount < 0 ? 'red-text' : ''}>{money(row.amount)}</strong> },
          { key:'method', label:'Method' }, { key:'reference', label:'Reference' }, { key:'paid_at', label:'Collected at', render:(row) => dateTime(row.paid_at) },
          { key:'event', label:'Order bazaar', render:(row) => eventName(row.event_id) },
          { key:'collection', label:'Collection bazaar', render:(row) => eventName(row.collection_event_id) },
          { key:'actions', label:'Actions', render:(row) => <div className="table-actions"><button className="text-button" onClick={() => setDetail({ id:row.sale_id, mode:'view' })}>View order</button><button className="text-button" onClick={() => setDetail({ id:row.sale_id, payment:row })}>Receipt</button></div> },
        ]} /> : <SalesTable compact orders={sales.filter((sale) => sale.status === tab)} empty="No matching orders" events={events} paymentsByOrder={paysBySale} onView={(sale) => setDetail({ id:sale.id, mode:'view' })} onPay={(sale) => setDetail({ id:sale.id, mode:'pay' })} />}
        {selected && (detail.payment ? <Dialog title="Payment receipt" onClose={() => setDetail(null)}><Receipt sale={selected} payment={detail.payment} /><div className="form-actions"><button className="button primary" onClick={() => window.print()}>Print receipt</button></div></Dialog> :
          <OrderDetails key={selected.id + detail.mode} sale={selected} payments={data.payments} customers={data.customers} recorders={data.recorders} initial={detail.mode} onClose={() => setDetail(null)} onSaved={query.reload} />)}
      </>;
    }}</Load>
  </>;
}
