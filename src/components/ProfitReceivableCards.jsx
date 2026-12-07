import { ChartNoAxesColumnIncreasing, Hourglass, Wallet } from 'lucide-react';
import { translate as t, useLanguage } from '../localization/language';
import { money } from '../utils/formatCurrency';
import { profitAfterReceivables } from '../utils/profitReceivables';
import StatCard from './StatCard';

const display = (value, unavailable = 'Unavailable') => value == null ? unavailable : money(value);

export default function ProfitReceivableCards({ summary, sales, unavailable, adjustedProfitLabel = 'Profit Less Outstanding Receivables' }) {
  useLanguage();
  const { retained, adjusted, partialShareScope } = profitAfterReceivables(summary,sales);
  return <>
    <StatCard label="Net profit" value={display(summary.profit,unavailable)} icon={ChartNoAxesColumnIncreasing} tone="red"
      detail={retained != null && Number(summary.contributorShares) !== 0
        ? t('Retained after contributor shares: {amount}',{ amount:money(retained) }) : undefined} />
    <StatCard label="Outstanding Customer Balance" value={display(summary.unpaid)} icon={Hourglass} tone="red" />
    <StatCard label={adjustedProfitLabel} value={display(adjusted)} icon={Wallet} tone={adjusted < 0 ? 'red' : 'gold'}
      detail={partialShareScope ? 'Use the full bazaar to include its contributor shares.' : 'Net profit less customer payments still outstanding.'}
      help="This figure uses the profit the bazaar retains after contributor shares. Use Cash and GCash balances for available funds and Net Profit for accounting profit." />
  </>;
}
