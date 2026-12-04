import { translate as t, useLanguage } from '../localization/language';
import DataTable from './DataTable';
import OrderProducts from './OrderProducts';
import RowActions from './RowActions';
import { Status } from './Ui';
import { dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { labelFor, orderNumber, sum } from '../utils/calculations';

function orderColumns({ events, paymentsByOrder, recorders, onView, onPay, compact, source, actionMenu }) {
  const columns = [
    { key: 'order_no', label: 'Order', render: (row) => <strong className="order-number">{orderNumber(row)}</strong> },
    { key: 'customer_name', label: 'Customer' },
    ...(source ? [{ key:'source', label:'Source', render:source }] : []),
    { key:'products', label:'Products', render:(row) => <OrderProducts items={row.sale_items} /> },
    { key: 'quantity', label: 'Qty', render: (row) => sum(row.sale_items, 'quantity') },
    { key: 'total', label: 'Total', render: (row) => money(row.total) },
    { key: 'amount_paid', label: 'Paid', render: (row) => money(row.amount_paid) },
    { key: 'balance', label: 'Balance', render: (row) => row.voided_at ? '—' : money(row.balance) },
    { key: 'method', label: 'Method', render: (row) => [...new Set((paymentsByOrder?.get(row.id) || []).filter((item) => item.amount > 0).map((item) => item.method))].join(' / ') || '—' },
    { key: 'status', label: 'Status', render: (row) => <Status value={labelFor(row.status)} /> },
    { key: 'created_at', label: 'Order date', render: (row) => dateTime(row.created_at) },
    { key: 'event_id', label: 'Bazaar', render: (row) => events?.find((event) => event.id === row.event_id)?.name || '—' },
    { key: 'recorded_by', label: 'Recorded by', render: (row) => recorders?.find((item) => item.id === row.recorded_by)?.display_name || '—' },
  ];
  const actions = onView || onPay ? [{ key:'actions', label:'Actions', render:(row) => {
    const options = [];
    if (onView) options.push({ label:'View', onSelect:() => onView(row) });
    if (onPay && !row.voided_at && Number(row.balance) > 0) options.push({ label:'Record payment', onSelect:() => onPay(row) });
    if (actionMenu && options.length) return <RowActions label={t("Actions for ") + orderNumber(row)} actions={options} />;
    return <div className="table-actions">{options.map(({ label,onSelect }) =>
      <button key={label} className="text-button" onClick={onSelect}>{t(label)}</button>)}</div>;
  } }] : [];
  return [...(compact ? columns.filter((column) => !['quantity','method','recorded_by'].includes(column.key)) : columns), ...actions];
}
export default function SalesTable({ orders, empty, ...options }) {
  useLanguage();
  return <DataTable rows={orders} columns={orderColumns(options)} empty={empty || t("No transactions found")} />;
}
