import { amount, cents, groupBy, sum, sumMoney, validSales } from './calculations';
import { day, inRange } from './formatDate';

export function scopeData(data, filters) {
  const { event, from, to, collection } = filters;
  const scoped = (key, dateKey) => data[key].filter((row) => (!event || row.event_id === event) && inRange(row[dateKey],from,to));
  const orders = scoped('sales','created_at');
  return {
    orders,
    sales:validSales(orders),
    payments:data.payments.filter((row) => (!event || (collection ? row.collection_event_id : row.event_id) === event) && inRange(row.paid_at,from,to)),
    capital:scoped('capital','record_date').filter((row) => !row.voided_at),
    expenses:scoped('expenses','record_date').filter((row) => !row.voided_at),
    movements:scoped('movements','created_at'),
  };
}
export function productSales(sales) {
  const groups = groupBy(sales.flatMap((order) => order.sale_items),'product_id');
  return [...groups].map(([id,items]) => ({ id, name:items[0].product_name, quantity:sum(items,'quantity'), sales:sumMoney(items,'subtotal') })).sort((a,b) => b.quantity - a.quantity || b.sales - a.sales);
}
export function expenseBreakdown(expenses,categories) {
  return [...groupBy(expenses,'category_id')].map(([id,rows]) => ({ name:categories.find((item) => item.id === id)?.name || 'Uncategorized', value:sumMoney(rows,'amount') })).sort((a,b) => b.value - a.value);
}
export function timeBucket(value, mode) {
  const iso = day(value);
  if (mode === 'monthly') return iso.slice(0,7);
  if (mode === 'weekly') {
    const monday = new Date(iso + 'T12:00:00+08:00');
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    return day(monday);
  }
  return iso;
}
export function trends(data, mode = 'daily') {
  const timeline = new Map();
  function add(rows, dateKey, key, valueKey) {
    for (const row of rows) {
      const time = timeBucket(row[dateKey],mode);
      if (!timeline.has(time)) timeline.set(time,{ id:time, label:time, sales:0, expenses:0, collected:0, capital:0, orders:0 });
      const point = timeline.get(time);
      point[key] += valueKey ? cents(row[valueKey]) : 1;
    }
  }
  add(data.sales,'created_at','sales','total'); add(data.sales,'created_at','orders');
  add(data.expenses,'record_date','expenses','amount'); add(data.payments,'paid_at','collected','amount'); add(data.capital,'record_date','capital','amount');
  return [...timeline.values()].sort((a,b) => a.id.localeCompare(b.id)).map((row) => ({ ...row, sales:amount(row.sales), expenses:amount(row.expenses), collected:amount(row.collected), capital:amount(row.capital) }));
}
