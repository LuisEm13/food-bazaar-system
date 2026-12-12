import { useCallback, useState } from 'react';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { translate as t, useLanguage } from '../localization/language';
import { adjustProfitShare, profitShareSummary } from '../services/reimbursementService';
import { amount, cents } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import { dateOnly } from '../utils/formatDate';
import { Details, Field, FormDialog, Load, Panel } from './Ui';

const cash = (value) => value == null ? t('Unavailable') : money(value);

function Adjustment({ share, onClose, onSaved }) {
  const [id] = useState(() => crypto.randomUUID());
  return <FormDialog draft="adjust-profit-share" record={share.expense_id} eventId={share.event_id} title={t('Adjust finalized profit share')} onClose={onClose} onSubmit={async (form) => {
    await adjustProfitShare({ p_id:id,p_expense:share.expense_id,p_reason:form.get('reason') });
    onSaved();
  }}>
    <p className="notice full">{t('Recalculate the share from the current sales and costs. The original finalized record and payment history are kept.')}</p>
    <Field label="Reason" full><textarea name="reason" maxLength={500} required /></Field>
  </FormDialog>;
}

export function ProfitShareDetails({ share, forecast = false }) {
  useLanguage();
  const total = forecast
    ? (share.contributor_share == null ? null : amount(cents(share.total_payable)+cents(share.contributor_share))) : share.total_payable;
  return <Details entries={[
    ['Contributor',share.contributor],['Original advance',cash(share.original_advance)],
    ...(share.advanced != null && cents(share.advanced) !== cents(share.original_advance) ? [['Advance after cost corrections',cash(share.advanced)]] : []),
    ['Actual sales revenue',cash(share.actual_sales)],['Cost of goods sold',cash(share.cogs)],['Actual gross profit',cash(share.gross_profit)],
    ['Direct costs and inventory losses',cash(share.gross_profit == null || share.distributable_profit == null ? null : amount(cents(share.gross_profit)-cents(share.distributable_profit)))],
    ['Distributable product profit',cash(share.distributable_profit)],['Contributor profit share (%)',number(share.percentage)+'%'],
    ['Contributor share',cash(share.contributor_share)],['Bazaar retained profit',cash(share.retained_profit)],
    ['Total contributor payable',cash(total)],['Already paid',cash(share.reimbursed)],
    ['Remaining payable',cash(total == null ? null : amount(cents(total)-cents(share.reimbursed)))],
    ...(share.last_adjustment_reason ? [['Last adjustment reason',share.last_adjustment_reason],['Adjustment date',dateOnly(share.last_reconciled)]] : []),
  ]} />;
}

export function ProfitShareReview({ shares }) {
  useLanguage();
  if (!shares.length) return null;
  return <section className="full purchase-summary" aria-label={t('Profit sharing')}>
    <h3>{t('Profit sharing')}</h3>
    <p>{t('Projected final shares include the waste and donations selected above.')}</p>
    <p>{t('Transferred stock keeps its recorded cost. Any future profit-sharing agreement must be recorded separately.')}</p>
    {shares.map((share) => <details key={share.expense_id} open={shares.length === 1 || undefined}>
      <summary>{share.product_name} · {share.contributor}</summary>
      <ProfitShareDetails share={share} forecast />
      {share.mixed_funding && <p className="notice">{t('This product has mixed funding or transferred stock.')}</p>}
    </details>)}
    <label className="configuration-choice"><input type="checkbox" name="confirm_profit_sharing" required />{t('I reviewed the agreements and confirm the share applies to the whole product, including any mixed funding or transferred stock.')}</label>
  </section>;
}

export default function ProfitSharing({ event, compact = false }) {
  useLanguage();
  const eventId = event?.id;
  const loader = useCallback(() => eventId ? profitShareSummary(eventId) : null,[eventId]);
  const query = useData(loader,eventId ? 'orders finance inventory events' : '');
  useFundsRefresh(query.reload,Boolean(eventId));
  return <ProfitSharingPanel event={event} compact={compact} query={query} />;
}

export function ProfitSharingPanel({ event, compact = false, query }) {
  useLanguage();
  const [adjustment,setAdjustment] = useState(null);
  if (!event || !query.error && !query.data?.rows.length) return null;
  const isFinal = event.status === 'completed';
  return <Panel title={t('Profit sharing')}><Load query={query}>{(summary) => {
    const retained = summary.product_earnings == null || summary.contributor_shares == null ? null
      : amount(cents(summary.product_earnings)-cents(summary.contributor_shares));
    const afterExpenses = retained == null ? null : amount(cents(retained)-cents(summary.general_expenses));
    const selected = summary.rows.find((row) => row.expense_id === adjustment);
    return <>
      <p className="muted">{t(isFinal ? 'Finalized profit shares are separate from collected payments.' : 'Estimated profit shares are not payable until the bazaar is completed.')}</p>
      <Details entries={[
        ['Total Product Gross Profit',cash(summary.product_gross)],['Direct costs and inventory losses',cash(summary.direct_costs_and_losses)],
        ['Total contributor shares',cash(summary.contributor_shares)],['Bazaar retained profit',cash(retained)],
        ['General expenses',cash(summary.general_expenses)],['Bazaar earnings after expenses and sharing',cash(afterExpenses)],
        ['Outstanding original advances',cash(summary.outstanding_advance)],['Outstanding profit shares',cash(summary.outstanding_share)],
        ['Outstanding contributor payables',cash(summary.outstanding_total)],
      ]} />
      {!compact && summary.rows.map((share) => <details className="customer-event" key={share.expense_id}>
        <summary>{share.product_name} · {share.contributor} · {t(share.finalized_at ? 'Finalized' : 'Estimated')}</summary>
        <div className="customer-event-body">
          <ProfitShareDetails share={share} />
          {share.mixed_funding && <p className="notice">{t('This product has mixed funding or transferred stock.')}</p>}
          {share.needs_adjustment && <><p className="notice">{t('Sales or costs changed after closing. Review the finalized share before paying it.')}</p>
            <button type="button" className="button secondary" onClick={() => setAdjustment(share.expense_id)}>{t('Adjust finalized profit share')}</button></>}
        </div>
      </details>)}
      {selected && <Adjustment share={selected} onClose={() => setAdjustment(null)} onSaved={() => { setAdjustment(null); query.reload(); }} />}
    </>;
  }}</Load></Panel>;
}
