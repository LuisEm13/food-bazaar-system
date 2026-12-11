import { translate as t, useLanguage } from '../localization/language';
import { amount, cents } from '../utils/calculations';
import { money } from '../utils/formatCurrency';
import { dateOnly } from '../utils/formatDate';
import { profitShareMoney, profitSharePercent } from '../utils/reimbursementProfit';
import { Details } from './Ui';

function ProfitSplit({ share }) {
  const contributor = profitSharePercent(share.percentage);
  const bazaar = profitSharePercent(amount(10000-cents(share.percentage)));
  return <div className="reimbursement-profit-split">
    <div className="reimbursement-profit-bar" aria-hidden="true" style={{gridTemplateColumns:`${bazaar} ${contributor}`}}><span /><span /></div>
    <div className="reimbursement-profit-legend">
      <div><span>{t('Bazaar share')} · {bazaar}</span><strong className={share.retained_profit < 0 ? 'red-text' : undefined}>{profitShareMoney(share.retained_profit)}</strong></div>
      <div><span>{t('Contributor share')} · {contributor}</span><strong>{profitShareMoney(share.contributor_share)}</strong></div>
    </div>
  </div>;
}

export default function ReimbursementProfitBreakdown({ payable, share, event }) {
  useLanguage();
  const hasAgreement = !share?.noAgreement;
  const estimate = hasAgreement ? share && !share.finalized_at : event && event.status !== 'completed';
  const original = payable.original_advance ?? payable.advanced;
  const corrected = cents(original) !== cents(payable.advanced);
  const finalized = Number(payable.profit_share ?? 0);
  const percentageLabel = payable.share_percentage == null ? t('Finalized profit share')
    : `${t('Finalized profit share')} (${profitSharePercent(payable.share_percentage)})`;
  const direct = share?.gross_profit == null || share.distributable_profit == null ? null
    : amount(cents(share.gross_profit)-cents(share.distributable_profit));
  return <section className="reimbursement-profit" aria-label={t('Profit share breakdown')}>
    <header>
      <h3>{t('Profit share breakdown')}</h3>
      {share && <span className={'status ' + (estimate ? 'status-upcoming' : 'status-completed')}>
        {t(share.finalized_at ? 'Finalized' : estimate ? 'Estimated' : 'No profit-share agreement')}
      </span>}
    </header>
    <Details entries={[
      ['Contributor',payable.contributor],['Product',share?.product_name ?? payable.product_name ?? payable.name],
      ['Bazaar date',event ? dateOnly(event.event_date) : '—'],['Actual product sales',profitShareMoney(share?.actual_sales)],
      ['Cost of goods sold',profitShareMoney(share?.cogs)],['Direct costs and inventory losses',profitShareMoney(direct)],
      ['Total distributable product profit',<strong className={share?.distributable_profit < 0 ? 'red-text' : undefined}>{profitShareMoney(share?.distributable_profit)}</strong>],
    ]} />
    {share?.percentage != null && <ProfitSplit share={share} />}
    {share?.noAgreement && <p className="muted">{t('No profit-share agreement is recorded for this product.')}</p>}
    {share && !share.noAgreement && share.expense_id !== payable.id && <p className="muted">
      {t('The product profit-share agreement belongs to {contributor}. This advance has no profit share.',{contributor:share.contributor})}
    </p>}
    {estimate && payable.share_percentage != null && <p className="muted">{t('Estimated profit shares are not payable until the bazaar is completed.')}</p>}
    {share?.needs_adjustment && <p className="notice">{t('Sales or costs changed after closing. Review the finalized share before paying it.')}</p>}
    {share?.last_adjustment_reason && <Details entries={[
      ['Last adjustment reason',share.last_adjustment_reason],['Adjustment date',dateOnly(share.last_reconciled)],
    ]} />}
    <h4>{t('Reimbursement breakdown')}</h4>
    <Details entries={[
      ['Original advance',profitShareMoney(original)],
      ...(corrected ? [['Advance after cost corrections',profitShareMoney(payable.advanced)]] : []),
      [percentageLabel,`${finalized > 0 ? '+ ' : ''}${money(finalized)}`],
      ['Total contributor payable',profitShareMoney(payable.total_payable ?? payable.advanced)],
      ['Already paid',profitShareMoney(payable.reimbursed)],['Remaining payable',profitShareMoney(payable.remaining)],
    ]} />
  </section>;
}
