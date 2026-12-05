import { useCallback } from 'react';
import { Banknote, Coins, ReceiptText, Wallet } from 'lucide-react';
import { getLocale, translate as t, useLanguage } from '../localization/language';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { eventBudget } from '../services/fundsService';
import { dateOnly } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import EmptyState from './EmptyState';
import StatCard from './StatCard';
import { Load } from './Ui';

export default function FundsTracker({ event }) {
  useLanguage();
  const id = event?.id;
  const load = useCallback(() => id ? eventBudget(id) : null,[id]);
  const query = useData(load,id ? 'events orders finance openings' : '');
  useFundsRefresh(query.reload,Boolean(id));
  if (!id) return <EmptyState title={t('Choose a bazaar to view its budget')} />;
  return <Load query={query}>{(budget) => {
    const allocated = Number(budget.starting ?? 0) + Number(budget.additional ?? 0);
    const usage = allocated > 0 ? Number(budget.spent) / allocated : null;
    const overspent = budget.remaining != null && Number(budget.remaining) < 0;
    return <>
      <section className="stat-grid bazaar-budget-cards" aria-label={t('Bazaar budget summary')}>
        <StatCard label="Starting Budget" value={budget.starting == null ? 'Not set' : money(budget.starting)} icon={Wallet}
          detail={budget.fixed ? 'Fixed budget per bazaar.' : undefined} />
        <StatCard label="Budget Spending" value={money(budget.spent)} icon={ReceiptText}
          detail={t('Actual product purchases {amount}',{amount:money(budget.product_costs)})} />
        <StatCard label="Remaining Budget" value={budget.remaining == null ? '—' : money(budget.remaining)} icon={Coins}
          tone={overspent ? 'red' : 'gold'} detail={budget.additional > 0 ? t('Additional budget {amount}',{amount:money(budget.additional)}) : undefined} />
        <StatCard label="Collected Sales Payments" value={money(budget.collected)} icon={Banknote} />
      </section>
      {usage != null && <div className="bazaar-budget-usage">
        <div><strong>{t('Budget used')}</strong> <span>{money(budget.spent)} {t('of')} {money(allocated)}</span>
          <span>{new Intl.NumberFormat(getLocale(),{style:'percent',maximumFractionDigits:2}).format(usage)}</span></div>
        <progress aria-label={t('Budget used')} max="1" value={Math.min(1,Math.max(0,usage))} />
        {overspent && <p className="notice error" role="status">{t('Spending exceeded the budget by {amount}.',{amount:money(-Number(budget.remaining))})}</p>}
        {budget.closed && budget.returned > 0 && <p className="muted">{t('Released back to general funds {amount}',{amount:money(budget.returned)})}</p>}
      </div>}
      {Boolean(budget.allocations?.length) && <details className="bazaar-budget-allocations">
        <summary>{t('Additional budget allocations')}</summary>
        <ul>{budget.allocations.map((allocation) => <li key={allocation.id}>
          <strong>{money(allocation.amount)}</strong> · {t('General funds')} ({t(allocation.method)}) · {dateOnly(allocation.date)} · {allocation.reason}
        </li>)}</ul>
      </details>}
    </>;
  }}</Load>;
}
