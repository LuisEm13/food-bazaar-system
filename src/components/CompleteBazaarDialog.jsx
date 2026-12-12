import { translate as t, useLanguage } from '../localization/language';
import { useCallback } from 'react';
import { completeEvent } from '../services/bazaarService';
import { eventBudget } from '../services/fundsService';
import { inventoryValues } from '../services/productService';
import { financialSummary, reportProducts } from '../services/reportService';
import { useData } from '../hooks/useData';
import { useDraftKey, useDraftState } from '../hooks/useDraft';
import { amount, cents, indexBy, sum } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import { Dialog } from './ConfirmDialog';
import { ProfitShareReview } from './ProfitSharing';
import { profitShareSummary } from '../services/reimbursementService';
import { Details, Field, FormDialog, Load, Select } from './Ui';

const choices = [['keep','Keep for future use'],['transfer','Carry over to another bazaar'],['waste','Record as waste'],['donation','Record as donation']];

export default function CompleteBazaarDialog({ event, events, onClose, onSaved }) {
  useLanguage();
  const load = useCallback(async () => {
    const [summary, products, values, sharing, budget] = await Promise.all([
      financialSummary({ event:event.id }),reportProducts(),inventoryValues(),profitShareSummary(event.id),eventBudget(event.id),
    ]);
    const byId = indexBy(values);
    return { summary, budget, shares:sharing.rows, remaining:products.filter((item) => item.event_id === event.id && item.stock > 0).map((item) => ({ ...item, value:byId.get(item.id)?.stock_value })) };
  },[event.id]);
  const query = useData(load,'orders finance inventory catalog');
  if (!query.data) return <Dialog title={t("Complete Bazaar")} wide onClose={onClose}><Load query={query}>{() => null}</Load></Dialog>;
  return <CompletionReview event={event} events={events} data={query.data} refreshError={query.error} onClose={onClose} onSaved={onSaved} />;
}

function CompletionReview({ event, events, data, refreshError, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey('complete-bazaar','',event.id);
  const [actions,setActions] = useDraftState('actions',{},{key});
  const [quantities,setQuantities] = useDraftState('quantities',{},{key});
  const { summary, budget, remaining } = data;
  const destinations = events.filter((item) => item.inventory_isolated && item.status === 'upcoming' && item.event_date > event.event_date);
  const remainingByProduct = indexBy(remaining);
  const shares = data.shares.map((share) => {
    const item = remainingByProduct.get(share.product_id);
    if (!item || !['waste','donation'].includes(actions[item.id]) || share.contributor_share == null) return share;
    const quantity = Number(quantities[item.id] ?? item.stock);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > item.stock || item.value == null) {
      return { ...share,distributable_profit:null,contributor_share:null,retained_profit:null };
    }
    const distributable = cents(share.distributable_profit) - Math.round(cents(item.value)*quantity/item.stock);
    const contributor = Math.round(Math.max(distributable,0)*cents(share.percentage)/10000);
    return { ...share,distributable_profit:amount(distributable),contributor_share:amount(contributor),retained_profit:amount(distributable-contributor) };
  });
  const metrics = [
    ['Bazaar date',event.name],['Total orders',number(summary.orders)],['Total units sold',number(summary.items)],
    ...(budget?.remaining == null ? [] : [
      ['Starting Budget',money(budget.starting ?? 0)],['Additional budget allocations',money(budget.additional)],
      ['Budget Spending',money(budget.spent)],['Remaining Budget',money(budget.remaining)],
    ]),
    ['Total sales',money(summary.sales)],['Collected payments',money(summary.collected)],['Unpaid orders',number(summary.unpaid_orders)],
    ['Actual product purchases',money(summary.purchases)],['Operating expenses',money(summary.operating)],
    ['Cost of goods sold',summary.complete_cost ? money(summary.cost) : t('Incomplete')],
    ['Remaining inventory',event.inventory_isolated ? number(sum(remaining,'stock')) : t('Legacy shared inventory')],
    ['Remaining inventory value',event.inventory_isolated ? money(sum(remaining,'value')) : t('Unavailable for this event')],
    ['Outstanding reimbursements',money(summary.outstanding_reimbursements)],['Net profit or loss',summary.profit == null ? t('Incomplete') : money(summary.profit)],
  ];
  return <FormDialog draftKey={key} title={t("Complete Bazaar")} submit={t("Complete Bazaar")} wide onClose={onClose} onSubmit={async (form) => {
    if (refreshError) throw new Error(refreshError);
    const review = Object.fromEntries(remaining.map((item) => [item.id,{
      expected:item.stock, action:actions[item.id] || 'keep', quantity:form.get('quantity-' + item.id),
      reason:form.get('reason-' + item.id), destination:form.get('destination-' + item.id),
    }]));
    if (shares.length) {
      review.confirm_profit_sharing = form.has('confirm_profit_sharing');
      review.reviewed_profit_shares = Object.fromEntries(shares.map((share) => [share.product_id,{
        expense:share.expense_id,percentage:share.percentage,mixed:Boolean(share.mixed_funding),
        profit:share.distributable_profit,paid:share.reimbursed,payable:share.total_payable,
      }]));
    }
    await completeEvent(event.id,review);
    onSaved();
  }}>
    <div className="full"><Details entries={metrics} /></div>
    {remaining.length > 0 && <p className="notice full">{t("Review unsold stock below. Stock kept for future use stays available for transfer from the next bazaar’s inventory page.")}</p>}
    {!event.inventory_isolated && <p className="notice full">{t("This legacy bazaar uses shared stock. Completing it retains the recorded inventory history.")}</p>}
    {Number(summary.unpaid_orders) > 0 && <p className="notice full">{t("Unpaid orders can still be settled after completion.")}</p>}
    {Number(summary.outstanding_reimbursements) > 0 && <p className="notice full">{t("Outstanding reimbursements can still be paid after completion.")}</p>}
    {!summary.complete_cost && <p className="notice full">{t("Some inventory costs are missing. Profit is marked incomplete.")}</p>}
    {remaining.map((item) => {
      const action = actions[item.id] || 'keep';
      return <fieldset className="full" key={item.id}>
        <legend>{item.product_name} · {item.stock}{t(" left · ")}{money(item.value)}</legend>
        <div className="form-grid">
          <Select label={t("Remaining stock")} value={action} translateOptions options={choices.filter(([value]) => value !== 'transfer' || destinations.length)} onChange={(change) => setActions({ ...actions,[item.id]:change.target.value })} />
          {action !== 'keep' && <Field label={t("Quantity")}><input name={'quantity-' + item.id} value={quantities[item.id] ?? item.stock} onChange={(change) => setQuantities({ ...quantities,[item.id]:change.target.value })} type="number" min="1" max={item.stock} step="1" required /></Field>}
          {action === 'transfer' && <Select label={t("Destination bazaar")} name={'destination-' + item.id} empty={t("Choose a later bazaar")} options={destinations.map((item) => [item.id,item.name])} required />}
          {['waste','donation'].includes(action) && <Field label={t("Reason")} full><input name={'reason-' + item.id} maxLength={500} required /></Field>}
        </div>
      </fieldset>;
    })}
    <ProfitShareReview shares={shares} />
    <label className="full configuration-choice"><input type="checkbox" name="reviewed" required />{t(" I reviewed the remaining stock and financial summary.")}</label>
  </FormDialog>;
}
