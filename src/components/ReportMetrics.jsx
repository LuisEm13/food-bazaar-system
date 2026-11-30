import { Banknote, ChartNoAxesColumnIncreasing, Coins, CreditCard, Hourglass, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import StatCard from './StatCard';
import { money, number } from '../utils/formatCurrency';
export default function ReportMetrics({ summary, compact = false }) {
  const metrics = [
    ['Total sales',money(summary.sales),ShoppingBag],
    ['Collected payments',money(summary.collected),CreditCard],
    ['Unpaid balance',money(summary.unpaid),Hourglass,'red'],
    ['Total capital',money(summary.capital),Coins],
    ['Total expenses',money(summary.expenses),ReceiptText,'red'],
    ['Net profit',summary.profit == null ? 'Unavailable' : money(summary.profit),ChartNoAxesColumnIncreasing,'red'],
    [compact ? 'Orders' : 'Available funds',compact ? number(summary.orders) : money(summary.available),Wallet],
    [compact ? 'Items sold' : 'Available cash',compact ? number(summary.items) : money(summary.cash),Banknote],
    ...(!compact ? [['Available GCash',money(summary.gcash),CreditCard]] : []),
  ];
  return <div className="stat-grid">{metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}</div>;
}
