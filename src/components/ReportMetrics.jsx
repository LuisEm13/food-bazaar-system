import { Banknote, CreditCard, Hourglass, ReceiptText, ShoppingBag, Wallet } from 'lucide-react';
import ProfitReceivableCards from './ProfitReceivableCards';
import StatCard from './StatCard';
import { money, number } from '../utils/formatCurrency';
const balanceValue = (value) => value == null ? 'Unavailable' : money(value);
export default function ReportMetrics({ summary, sales, expenseCapital = summary.expenses, compact = false, children, adjustedProfitLabel }) {
  const metrics = [
    ['Total sales',money(summary.sales),ShoppingBag],
    [summary.historical_collections == null ? 'Collected payments' : 'Order collections',money(summary.collected),CreditCard],
    ...(summary.historical_collections == null ? [] : [['Historical balance collections',money(summary.historical_collections),CreditCard]]),
    ...(summary.receivables != null && Number(summary.receivables) !== Number(summary.unpaid)
      ? [['Receivables including imported balances',money(summary.receivables),Hourglass,'red']] : []),
    ['Expense/Capital',money(expenseCapital),ReceiptText,'red'],
    ...(compact ? [
      ['Orders',number(summary.orders),Wallet],
      ['Items sold',number(summary.items),Banknote],
    ] : [
      ['Capital received',balanceValue(summary.capitalReceived ?? summary.capital),Wallet],
      ['Cash order payments',money(summary.cash_collections),Banknote],
      ['GCash order payments',money(summary.gcash_collections),CreditCard],
    ]),
    ...(summary.outstanding_reimbursements != null ? [['Outstanding Abono',money(summary.outstanding_reimbursements),Wallet]] : []),
  ];
  return <div className="stat-grid"><ProfitReceivableCards summary={summary} sales={sales} adjustedProfitLabel={adjustedProfitLabel} />
    {metrics.map(([label,value,icon,tone]) => <StatCard key={label} label={label} value={value} icon={icon} tone={tone} />)}{children}</div>;
}
