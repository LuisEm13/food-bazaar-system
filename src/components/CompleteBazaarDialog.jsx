import { useCallback, useState } from 'react';
import { completeEvent } from '../services/bazaarService';
import { inventoryValues } from '../services/productService';
import { financialSummary, reportProducts } from '../services/reportService';
import { useData } from '../hooks/useData';
import { indexBy, sum } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import { Dialog } from './ConfirmDialog';
import { Details, Field, FormDialog, Load, Select } from './Ui';

const choices = [['keep','Keep for future use'],['transfer','Carry over to another bazaar'],['waste','Record as waste'],['donation','Record as donation']];

export default function CompleteBazaarDialog({ event, events, onClose, onSaved }) {
  const load = useCallback(async () => {
    const [summary, products, values] = await Promise.all([financialSummary({ event:event.id }),reportProducts(),inventoryValues()]);
    const byId = indexBy(values);
    return { summary, remaining:products.filter((item) => item.event_id === event.id && item.stock > 0).map((item) => ({ ...item, value:byId.get(item.id)?.stock_value })) };
  },[event.id]);
  const query = useData(load);
  if (!query.data || query.error) return <Dialog title="Complete Bazaar" wide onClose={onClose}><Load query={query}>{() => null}</Load></Dialog>;
  return <CompletionReview event={event} events={events} data={query.data} onClose={onClose} onSaved={onSaved} />;
}

function CompletionReview({ event, events, data, onClose, onSaved }) {
  const [actions,setActions] = useState({});
  const { summary, remaining } = data;
  const destinations = events.filter((item) => item.inventory_isolated && item.status === 'upcoming' && item.event_date > event.event_date);
  const metrics = [
    ['Bazaar date',event.name],['Total orders',number(summary.orders)],['Total units sold',number(summary.items)],
    ['Total sales',money(summary.sales)],['Collected payments',money(summary.collected)],['Unpaid orders',number(summary.unpaid_orders)],
    ['Actual product purchases',money(summary.purchases)],['Operating expenses',money(summary.operating)],
    ['Cost of goods sold',summary.complete_cost ? money(summary.cost) : 'Incomplete'],
    ['Remaining inventory',event.inventory_isolated ? number(sum(remaining,'stock')) : 'Legacy shared inventory'],
    ['Remaining inventory value',event.inventory_isolated ? money(sum(remaining,'value')) : 'Unavailable for this event'],
    ['Outstanding reimbursements',money(summary.outstanding_reimbursements)],['Net profit or loss',summary.profit == null ? 'Incomplete' : money(summary.profit)],
  ];
  return <FormDialog title="Complete Bazaar" submit="Complete Bazaar" wide onClose={onClose} onSubmit={async (form) => {
    const review = Object.fromEntries(remaining.map((item) => [item.id,{
      expected:item.stock, action:actions[item.id] || 'keep', quantity:form.get('quantity-' + item.id),
      reason:form.get('reason-' + item.id), destination:form.get('destination-' + item.id),
    }]));
    await completeEvent(event.id,review);
    onSaved();
  }}>
    <div className="full"><Details entries={metrics} /></div>
    {remaining.length > 0 && <p className="notice full">Review unsold stock below. Stock kept for future use stays available for transfer from the next bazaar’s inventory page.</p>}
    {!event.inventory_isolated && <p className="notice full">This legacy bazaar uses shared stock. Completing it retains the recorded inventory history.</p>}
    {Number(summary.unpaid_orders) > 0 && <p className="notice full">Unpaid orders can still be settled after completion.</p>}
    {Number(summary.outstanding_reimbursements) > 0 && <p className="notice full">Outstanding reimbursements can still be paid after completion.</p>}
    {!summary.complete_cost && <p className="notice full">Some inventory costs are missing. Profit is marked incomplete.</p>}
    {remaining.map((item) => {
      const action = actions[item.id] || 'keep';
      return <fieldset className="full" key={item.id}>
        <legend>{item.product_name} · {item.stock} left · {money(item.value)}</legend>
        <div className="form-grid">
          <Select label="Remaining stock" value={action} options={choices.filter(([value]) => value !== 'transfer' || destinations.length)} onChange={(change) => setActions({ ...actions,[item.id]:change.target.value })} />
          {action !== 'keep' && <Field label="Quantity"><input name={'quantity-' + item.id} defaultValue={item.stock} type="number" min="1" max={item.stock} step="1" required /></Field>}
          {action === 'transfer' && <Select label="Destination bazaar" name={'destination-' + item.id} empty="Choose a later bazaar" options={destinations.map((item) => [item.id,item.name])} required />}
          {['waste','donation'].includes(action) && <Field label="Reason" full><input name={'reason-' + item.id} maxLength={500} required /></Field>}
        </div>
      </fieldset>;
    })}
    <label className="full configuration-choice"><input type="checkbox" name="reviewed" required /> I reviewed the remaining stock and financial summary.</label>
  </FormDialog>;
}
