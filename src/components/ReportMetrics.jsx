import { Banknote, ChartNoAxesColumnIncreasing, CreditCard, Hourglass, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import StatCard from './StatCard';
import { money, number } from '../utils/formatCurrency';
import { amount, cents } from '../utils/calculations';
const balanceValue = (value) => value == null ? 'Unavailable' : money(value);
export default function ReportMetrics({ summary, compact = false }) {
  const metrics = [
    ['Total sales',money(summary.sales),ShoppingBag],
    [summary.historical_collections == null ? 'Collected payments' : 'Order collections',money(summary.collected),CreditCard],
    ...(summary.historical_collections == null ? [] : [['Historical balance collections',money(summary.historical_collections),CreditCard]]),
    [summary.receivables == null ? 'Unpaid balance' : 'Outstanding customer receivables',money(summary.receivables ?? summary.unpaid),Hourglass,'red'],
    ['Expense/Capital',
      money(compact ? amount(cents(summary.capital) + cents(summary.expenses)) : summary.expenses),ReceiptText,'red'],
    ['Net profit',summary.profit == null ? 'Unavailable' : money(summary.profit),ChartNoAxesColumnIncreasing,'red'],
    [compact ? 'Orders' : 'Available funds',compact ? number(summary.orders) : balanceValue(summary.available),Wallet],
    [compact ? 'Items sold' : 'Available cash',compact ? number(summary.items) : balanceValue(summary.cash),Banknote],
    ...(!compact ? [['Available GCash',balanceValue(summary.gcash),CreditCard]] : []),
    ...(summary.outstanding_reimbursements != null ? [['Outstanding Abono',money(summary.outstanding_reimbursements),Wallet]] : []),
  ];
  return <div className="stat-grid">{metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}</div>;
}
