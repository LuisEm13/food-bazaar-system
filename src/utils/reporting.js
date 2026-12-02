import { amount, cents, groupBy, sum, sumMoney, validSales } from './calculations';
import { day, inRange } from './formatDate';

export function scopeData(data, filters) {
  const { event, from, to, collection } = filters;
  const scoped = (key, dateKey) => data[key].filter((row) => (!event || row.event_id === event) && inRange(row[dateKey],from,to));
  const orders = scoped('sales','created_at');
  const capitalInRange = data.capital.filter((row) => !row.voided_at && inRange(row.record_date,from,to));
  const contributions = capitalInRange.filter((row) => ['initial','additional'].includes(row.kind) && (!event || row.event_id === event));
  const transfersIn = capitalInRange.filter((row) => row.kind === 'transfer' && (event ? row.event_id === event : row.source_previous_id));
  const transfersOut = event ? capitalInRange.filter((row) => row.kind === 'transfer' && row.source_event_id === event) : [];
  const returns = capitalInRange.filter((row) => row.kind === 'return' && (!event || row.event_id === event));
  const expensesById = new Map(data.expenses.map((row) => [row.id,row]));
  const reimbursements = (data.reimbursements || []).filter((row) => (!event || expensesById.get(row.expense_id)?.event_id === event) && inRange(row.payment_date,from,to));
  return {
    orders,
    sales:validSales(orders),
    payments:data.payments.filter((row) => (!event || (collection ? row.collection_event_id : row.event_id) === event) && inRange(row.paid_at,from,to)),
    previousBalances:(data.previousBalances ?? []).filter((row) => !row.voided_at && (!event || row.event_id === event) && inRange(row.bazaar_date,from,to)),
    previousCollections:(data.previousCollections ?? []).filter((row) => (!event || (collection ? row.collection_event_id : row.event_id) === event) && inRange(row.paid_at,from,to)),
    capital:[...contributions,...transfersIn],
    capitalRecords:capitalInRange.filter((row) => !event || row.event_id === event || row.source_event_id === event),
    contributions, transfersIn, transfersOut, returns,
    reimbursements,
    expenses:scoped('expenses','record_date').filter((row) => !row.voided_at),
    movements:scoped('movements','created_at'),
  };
}

export function remainingOpeningCash(opening, scoped, summary) {
  const cash = (rows) => cents(sumMoney(rows.filter((row) => row.method === 'Cash'),'amount'));
  const capitalTransfers = scoped.transfersOut.filter((row) => row.source_funding === 'capital');
  const capitalExpenses = scoped.expenses.filter((row) => row.funding_source === 'capital');
  const cashCapital = cash(scoped.capital) - cash(scoped.returns) - cash(capitalTransfers) - cash(capitalExpenses);
  const unused = cents(opening.cash) + cents(opening.gcash) - cents(summary.expenses)
    - cents(summary.capital_returns) - cents(summary.capital_transfers_out);
  // Completion returns Cash first, capped by the opening allocation and available capital in that account.
  return amount(Math.max(0,Math.min(unused,cents(summary.available),cents(opening.cash),cents(summary.cash),cashCapital)));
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
      if (!timeline.has(time)) timeline.set(time,{ id:time, label:time, sales:0, expenses:0, cash_expenses:0, reimbursements:0, collected:0, historical_collections:0, capital:0, capital_out:0, orders:0 });
      const point = timeline.get(time);
      point[key] += valueKey ? cents(row[valueKey]) : 1;
    }
  }
  add(data.sales,'created_at','sales','total'); add(data.sales,'created_at','orders');
  add(data.expenses,'record_date','expenses','amount'); add(data.payments,'paid_at','collected','amount'); add(data.capital,'record_date','capital','amount');
  add(data.previousCollections ?? [],'paid_at','historical_collections','amount');
  add(data.expenses.filter((row) => row.funding_source !== 'personal'),'record_date','cash_expenses','amount');
  add(data.reimbursements,'payment_date','reimbursements','amount');
  add([...data.transfersOut,...data.returns],'record_date','capital_out','amount');
  return [...timeline.values()].sort((a,b) => a.id.localeCompare(b.id)).map((row) => ({ ...row, sales:amount(row.sales), expenses:amount(row.expenses), cash_expenses:amount(row.cash_expenses), reimbursements:amount(row.reimbursements), collected:amount(row.collected), historical_collections:amount(row.historical_collections), capital:amount(row.capital), capital_out:amount(row.capital_out) }));
}
