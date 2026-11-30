import { Banknote, ChartNoAxesColumnIncreasing, Coins, CreditCard, Hourglass, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import StatCard from './StatCard';
import { money, number } from '../utils/formatCurrency';
const balanceValue = (value) => value == null ? 'Unavailable' : money(value);
export default function ReportMetrics({ summary, compact = false }) {
  const metrics = [
    ['Total sales',money(summary.sales),ShoppingBag],
    ['Collected payments',money(summary.collected),CreditCard],
    ['Unpaid balance',money(summary.unpaid),Hourglass,'red'],
    ['Total capital',money(summary.capital),Coins],
    ...(!compact ? [['Remaining capital',money(summary.remaining_capital),Coins]] : []),
    ['Total expenses',money(summary.expenses),ReceiptText,'red'],
    ['Net profit',summary.profit == null ? 'Unavailable' : money(summary.profit),ChartNoAxesColumnIncreasing,'red'],
    [compact ? 'Orders' : 'Available funds',compact ? number(summary.orders) : balanceValue(summary.available),Wallet],
    [compact ? 'Items sold' : 'Available cash',compact ? number(summary.items) : balanceValue(summary.cash),Banknote],
    ...(!compact ? [['Available GCash',balanceValue(summary.gcash),CreditCard]] : []),
    ...(summary.outstanding_reimbursements != null ? [['Outstanding Abono',money(summary.outstanding_reimbursements),Wallet]] : []),
    ...(!compact && summary.funds_after_obligations != null ? [['Funds after outstanding obligations',money(summary.funds_after_obligations),Wallet]] : []),
  ];
  return <div className="stat-grid">{metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}</div>;
}
