import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BazaarSelect, Header, Load, SearchField, Select } from '../components/Ui';
import SalesTable from '../components/SalesTable';
import { OrderDetails } from '../components/OrderDetails';
import { useData } from '../hooks/useData';
import { useBazaar, useBazaarScope } from '../hooks/useBazaar';
import { salesData } from '../services/salesService';
import { csv } from '../utils/exportCsv';
import { dateTime } from '../utils/formatDate';
import { groupBy, labelFor, matches, methods, orderDigits, orderNumber, paymentLabels, productNames, sum } from '../utils/calculations';

export default function Transactions() {
  useLanguage();
  const { events, eventsQuery } = useBazaar();
  const [eventId, setEventId] = useBazaarScope('');
  const load = useCallback((signal) => eventId == null ? null : salesData({ event:eventId,signal }),[eventId]);
  const query = useData(load,eventId == null ? '' : 'orders customers',{abortable:true});
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ product: '', method: '', status: '', sort: 'new' });
  const [detail, setDetail] = useState(null);
  function exportOrders(rows, data, payments) {
    csv('bazaar-transactions', rows, [
      [orderNumber, 'Order number'], ['customer_name', 'Customer'], [productNames, 'Products'], [(sale) => sum(sale.sale_items,'quantity'), 'Quantity'],
      ['total','Total'], ['amount_paid','Paid'], [(sale) => sale.voided_at ? '' : sale.balance, 'Balance'],
      [(sale) => [...new Set((payments.get(sale.id) || []).map((pay) => pay.method))].join(', '), 'Payment method'],
      [(sale) => t(labelFor(sale.status)), 'Status'], [(sale) => dateTime(sale.created_at), 'Date and time (Manila)'],
      [(sale) => events.find((event) => event.id === sale.event_id)?.name, 'Bazaar'],
      [(sale) => data.recorders.find((user) => user.id === sale.recorded_by)?.display_name, 'Recorded by']
    ]);
  }
  return <><Header title={t("Transactions")} subtitle={t("Search orders, review payments, and manage receipts.")}><Link className="button primary" to="/orders/new"><Plus size={17} />{t(" New Order")}</Link></Header>
    <div className="toolbar card-toolbar"><BazaarSelect value={eventId} onChange={(id) => {
      setEventId(id); setDetail(null); setFilter((current) => ({ ...current, product:'' }));
    }} modes={[[ '', 'All bazaars' ]]} /></div>
    {eventId == null && <Load query={eventsQuery}>{() => <p className="muted">{t("Choose a bazaar to view its transactions.")}</p>}</Load>}
    <Load query={query}>{(data) => {
      const payments = groupBy(data.payments, 'sale_id');
      const products = [...new Map(data.sales.flatMap((sale) => sale.sale_items.map((item) => [item.product_id, item.product_name]))).entries()].sort((a,b) => a[1].localeCompare(b[1]));
      const orders = data.sales.filter((sale) => matches(search, orderNumber(sale), orderDigits(sale), sale.order_no, sale.customer_name)
        && (!filter.product || sale.sale_items.some((item) => String(item.product_id) === filter.product))
        && (!filter.status || sale.status === filter.status)
        && (!filter.method || (payments.get(sale.id) || []).some((item) => item.method === filter.method && item.amount > 0)));
      if (filter.sort === 'old') orders.reverse();
      const selected = detail && data.sales.find((sale) => sale.id === detail.id);
      return <><div className="toolbar card-toolbar">
          <SearchField value={search} onChange={setSearch} placeholder={t("Customer or order number")} />
          <Select label={t("Product")} options={products} empty={t("All products")} value={filter.product} onChange={(event) => setFilter({ ...filter, product: event.target.value })} />
          <Select label={t("Method")} translateOptions options={methods} empty={t("All methods")} value={filter.method} onChange={(event) => setFilter({ ...filter, method: event.target.value })} />
          <Select label="Status" translateOptions options={paymentLabels} empty={t("All statuses")} value={filter.status} onChange={(event) => setFilter({ ...filter, status: event.target.value })} />
          <Select label={t("Sort")} options={[[ 'new',t("Newest first") ],['old',t("Oldest first")]]} value={filter.sort} onChange={(event) => setFilter({ ...filter, sort: event.target.value })} />
          <button className="button secondary" disabled={!orders.length} onClick={() => exportOrders(orders,data,payments)}><Download size={16} />{t(" Export CSV")}</button>
        </div>
        <SalesTable orders={orders} paymentsByOrder={payments} events={events} recorders={data.recorders} onView={(sale) => setDetail({ id: sale.id, mode: 'view' })} onPay={(sale) => setDetail({ id: sale.id, mode: 'pay' })} />
        {selected && <OrderDetails key={selected.id + detail.mode} sale={selected} payments={data.payments} recorders={data.recorders} customers={data.customers} initial={detail.mode} onClose={() => setDetail(null)} onSaved={query.reload} />}
      </>;
    }}</Load>
  </>;
}
