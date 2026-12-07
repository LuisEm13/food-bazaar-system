import { translate as t, useLanguage } from '../localization/language';
import { useCallback } from 'react';
import { Utensils } from 'lucide-react';
import { useData } from '../hooks/useData';
import { productPerformance } from '../services/reportService';
import { amount, cents, sumMoney } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import DataTable from './DataTable';
import ProfitSharing from './ProfitSharing';
import { Details, Load, Panel } from './Ui';

const cash = (value) => value == null ? t('Unavailable') : money(value);
const units = (value) => value == null ? t('Unavailable') : number(value);
const profitTone = (value) => value > 0 ? 'text-green-800' : value < 0 ? 'red-text' : '';
const profit = (value) => <strong className={profitTone(value)}>{cash(value)}</strong>;

const inventoryLosses = [
  ['Wasted','waste_units','waste_cost'],['Donated','donated_units','donated_cost'],['Deducted','deducted_units','deducted_cost'],
];

function Results({ data, completed }) {
  useLanguage();
  const { rows } = data;
  const summaryComplete = !data.incomplete_orders && rows.every((row) => row.cogs != null);
  const profitable = rows.filter((row) => row.gross_profit > 0).sort((a,b) => b.gross_profit - a.gross_profit)[0];
  const bestSelling = rows.filter((row) => row.units_sold > 0).sort((a,b) => b.units_sold - a.units_sold)[0];
  const lossCount = rows.filter((row) => row.gross_profit < 0).length;
  const showLosses = rows.some((row) => inventoryLosses.some(([,key]) => row[key] > 0));
  const showTransfers = rows.some((row) => row.carried_in_value !== 0 || row.carried_out_value !== 0);
  const showDirectExpenses = rows.some((row) => row.direct_expenses !== 0 || row.purchase_corrections !== 0);
  return <>
    <p className="muted">{t("Sales use the amounts recorded at checkout, less refunds. Order-level refunds are shared across products in proportion to their recorded sales.")}</p>
    {(data.incomplete_orders > 0 || !summaryComplete || data.shared_inventory || rows.some((row) => row.remaining == null || showLosses && row.profit_after_direct == null)) &&
      <p className="notice">{t("Some historical line items, costs, or event stock records are missing. Figures with missing records are marked unavailable. The sales shown cover recorded product lines.")}</p>}
    <Details entries={[
      ['Total Product Sales',cash(sumMoney(rows,'sales_revenue'))],
      ['Total Cost of Goods Sold',cash(summaryComplete ? sumMoney(rows,'cogs') : null)],
      ['Total Product Gross Profit',profit(summaryComplete ? sumMoney(rows,'gross_profit') : null)],
      ['Most Profitable Product',summaryComplete ? profitable?.product_name ?? 'None' : 'Unavailable'],
      ['Best-Selling Product',data.incomplete_orders ? 'Unavailable' : bestSelling?.product_name ?? 'None'],
      ['Products with Gross Losses',summaryComplete ? number(lossCount) : 'Unavailable'],
    ]} />
    <DataTable rows={rows} empty={t("No product activity was recorded for this bazaar")} columns={[
      { key:'product_name',label:'Product',render:(row) => <><div className="table-product">{row.image ? <img src={row.image} alt="" loading="lazy" /> : <Utensils size={18} />}<strong>{row.product_name}</strong></div>
        {row.price_breakdown?.length > 0 && <details className="pricing-history"><summary>{t('Recorded selling prices')}</summary>
          <p>{t('Regular units sold')} <strong>{units(row.regular_units_sold)}</strong> · {t('Units sold in bundles')} <strong>{units(row.bundle_units_sold)}</strong></p>
          <ul>{row.price_breakdown.map(({ quantity,price,count }) => <li key={`${quantity}-${price}`}>
            {quantity === 1 ? t('{count} regular × {price}',{ count,price:money(price) }) : t('{count} × bundle of {quantity} at {price}',{ count,quantity,price:money(price) })}
            {' = '}{cash(amount(cents(price)*count))}
          </li>)}</ul>
          <small className="muted">{t('Checkout prices before refunds')}</small>
        </details>}
      </> },
      { key:'prepared',label:'Prepared / received',render:(row) => units(row.prepared) },
      { key:'units_sold',label:'Units sold',render:(row) => units(row.units_sold) },
      { key:'remaining',label:completed ? 'Remaining at close' : 'Remaining inventory',render:(row) => <>{units(row.remaining)}{row.remaining_value != null && <small className="block">{money(row.remaining_value)}</small>}</> },
      { key:'purchase_cost',label:'Purchase / production cost',render:(row) => cash(row.purchase_cost) },
      { key:'sales_revenue',label:'Actual sales revenue',render:(row) => cash(row.sales_revenue) },
      { key:'cogs',label:'Cost of goods sold',render:(row) => cash(row.cogs) },
      { key:'gross_profit',label:'Actual gross profit',render:(row) => profit(row.gross_profit) },
      { key:'margin',label:'Profit margin',render:(row) => row.margin == null ? '—' : `${number(row.margin)}%` },
      ...(showLosses ? [{ key:'losses',label:'Inventory losses',render:(row) => inventoryLosses.filter(([,key]) => row[key] > 0)
        .map(([label,key,value]) => <div key={key}>{t(label)} {units(row[key])} · {cash(row[value])}</div>) }] : []),
      ...(showTransfers ? [{ key:'transfers',label:'Carried-over inventory value',render:(row) => <><div>{t("In ")}{cash(row.carried_in_value)}</div><div>{t("Out ")}{cash(row.carried_out_value)}</div></> }] : []),
      ...(showDirectExpenses ? [{ key:'direct',label:'Direct expenses / cost corrections',render:(row) => cash(amount(cents(row.direct_expenses) + cents(row.purchase_corrections))) }] : []),
      ...(showDirectExpenses || showLosses ? [{ key:'profit_after_direct',label:'Profit after direct expenses and inventory losses',render:(row) => profit(row.profit_after_direct) }] : []),
    ]} />
    {data.unattributed_operating_expenses && <p className="muted">{t("Operating expenses without a recorded product are included in the bazaar financial reports.")}</p>}
  </>;
}

export default function ProductPerformance({ event }) {
  useLanguage();
  const eventId = event?.id;
  const loader = useCallback(() => eventId ? productPerformance(eventId) : null,[eventId]);
  const query = useData(loader,event ? 'orders inventory catalog finance events' : '');
  return <><Panel title={t("Product Performance")}>{event ? <Load query={query}>{(data) => <Results data={data} completed={event.status === 'completed'} />}</Load>
    : <p className="muted">{t("Choose a bazaar date to view actual product earnings.")}</p>}</Panel>
    {event && <ProfitSharing event={event} />}</>;
}
