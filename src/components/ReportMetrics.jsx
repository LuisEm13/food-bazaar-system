import { Banknote, ChartNoAxesColumnIncreasing, CreditCard, Hourglass, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import StatCard from './StatCard';
import { money, number } from '../utils/formatCurrency';
const balanceValue = (value) => value == null ? 'Unavailable' : money(value);
export default function ReportMetrics({ summary, expenseCapital = summary.expenses, profitValue = balanceValue(summary.profit), compact = false, children }) {
  const metrics = [
    ['Total sales',money(summary.sales),ShoppingBag],
    [summary.historical_collections == null ? 'Collected payments' : 'Order collections',money(summary.collected),CreditCard],
    ...(summary.historical_collections == null ? [] : [['Historical balance collections',money(summary.historical_collections),CreditCard]]),
    [summary.receivables == null ? 'Unpaid balance' : 'Outstanding customer receivables',money(summary.receivables ?? summary.unpaid),Hourglass,'red'],
    ['Expense/Capital',money(expenseCapital),ReceiptText,'red'],
    ['Net profit',profitValue,ChartNoAxesColumnIncreasing,'red'],
    ...(compact ? [
      ['Orders',number(summary.orders),Wallet],
      ['Items sold',number(summary.items),Banknote],
    ] : [
      ['Capital received',balanceValue(summary.capital),Wallet],
      ['Cash order payments',money(summary.cash_collections),Banknote],
      ['GCash order payments',money(summary.gcash_collections),CreditCard],
    ]),
    ...(summary.outstanding_reimbursements != null ? [['Outstanding Abono',money(summary.outstanding_reimbursements),Wallet]] : []),
  ];
  return <div className="stat-grid">{metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}{children}</div>;
}
