import { useState } from 'react';
import { Field, Select } from './Ui';
import PurchaseFunding from './AdvanceFields';
import { cents } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';

const units = [['pieces','Pieces'],['cups','Cups'],['packs','Packs'],['servings','Servings']];
const maxQuantity = 2147483647;

export default function PurchaseFields({ events = [], eventId, initialPrice, initialCost, initialServing, previousBatch, mode = 'receive', readOnly = false, existingStock = 0, lockedEvent = false }) {
  const recorded = mode === 'recorded';
  const [unit, setUnit] = useState(previousBatch?.unit || 'pieces');
  const [inputs, setInputs] = useState({ packs:recorded ? previousBatch?.packs ?? '' : '', units_per_pack:previousBatch?.units_per_pack ?? '', units_per_serving:previousBatch?.units_per_serving ?? '', purchase_cost:recorded ? previousBatch?.purchase_cost ?? '' : '', production_cost:recorded ? previousBatch?.production_cost ?? '' : '', price:initialPrice ?? '' });
  const valueFor = (key) => ({
    name:key,
    value:inputs[key],
    readOnly:key === 'price' ? readOnly : recorded,
    onChange:(event) => setInputs((current) => ({ ...current, [key]:event.target.value })),
  });
  const pieces = Number(inputs.packs) * Number(inputs.units_per_pack);
  const servings = Math.floor(pieces / Number(inputs.units_per_serving));
  const validQuantity = [inputs.packs, inputs.units_per_pack, inputs.units_per_serving].every((value) => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= maxQuantity)
    && Number.isSafeInteger(pieces) && servings > 0 && servings <= maxQuantity;
  const validCost = inputs.purchase_cost !== '' && Number(inputs.purchase_cost) >= 0 && Number(inputs.production_cost) >= 0;
  const total = (cents(inputs.purchase_cost) + cents(inputs.production_cost)) / 100;
  const cost = validQuantity && validCost ? total / servings : null;
  const price = inputs.price === '' || Number(inputs.price) < 0 ? null : cents(inputs.price)/100;
  const sales = price !== null && validQuantity ? price * servings : null;
  const shown = (value) => value === null ? '—' : money(value);
  const unitLabel = units.find(([value]) => value === unit)[1];
  const unitSuffix = unit === 'pieces' ? 'pcs' : unit;
  const profit = price === null || cost === null ? null : price - cost;
  const grossProfit = sales === null || !validCost ? null : sales - total;
  const metrics = [
    [`Total ${unitLabel}`, pieces > 0 && Number.isSafeInteger(pieces) ? `${number(pieces)} ${unitSuffix}` : '—'],
    ['Available Servings', validQuantity ? number(servings) : '—'],
    ['Cost per Serving', shown(cost ?? initialCost ?? null)],
    ['Profit per Serving', shown(profit), profit],
    ['Potential Total Sales', shown(sales)],
    ['Potential Gross Profit', shown(grossProfit), grossProfit],
  ];
  const sellingPrice = <Field label="Selling Price (₱)"><input className="purchase-number" {...valueFor('price')} type="number" min="0" max="999999999999.99" step="0.01" required /></Field>;

  return <>
    <>
      <Field label="Number of Packs"><input className="purchase-number" {...valueFor('packs')} type="number" min="1" max={maxQuantity} step="1" required /></Field>
      <Field label={`${unitLabel} per Pack`}><input className="purchase-number" {...valueFor('units_per_pack')} type="number" min="1" max={maxQuantity} step="1" required /></Field>
      <Field label="Total Purchase Cost (₱)"><input className="purchase-number" {...valueFor('purchase_cost')} type="number" min="0" max="999999999999.99" step="0.01" required /></Field>
      <Field label={`${unitLabel} per Serving`}><input className="purchase-number" {...valueFor('units_per_serving')} type="number" min="1" max={maxQuantity} step="1" required /></Field>
      {sellingPrice}
      <section className="full purchase-summary" aria-label="Automatic Computation">
        <h3>Automatic Computation</h3>
        <dl className="purchase-metrics">
          {metrics.map(([label, value, net]) => <div key={label}>
            <dt>{label}</dt>
            <dd className={net > 0 ? 'purchase-profit' : net < 0 ? 'purchase-loss' : undefined}>{value}</dd>
          </div>)}
        </dl>
        {Number(inputs.production_cost) > 0 && <p className="purchase-total"><span>Total Production Cost</span><strong>{money(total)}</strong></p>}
        {!recorded && servings === 0 && <p className="muted">This batch must yield at least one whole serving.</p>}
        {!recorded && validQuantity && pieces % Number(inputs.units_per_serving) > 0 && <p className="muted">{number(pieces % Number(inputs.units_per_serving))} leftover {unitLabel.toLowerCase()} cannot make a full serving. Their cost is included in the sellable servings.</p>}
        {!recorded && previousBatch?.reference_purchase_cost != null && <p className="muted">Reference purchase cost: {money(previousBatch.reference_purchase_cost)}. Enter the actual cost above.</p>}
        {existingStock > 0 && <p className="muted">The batch cost is averaged with the cost of stock on hand for future sales.</p>}
      </section>
      {mode === 'receive' && <>
        <Select label="Product unit" name="purchase_unit" value={unit} options={units} onChange={(event) => setUnit(event.target.value)} />
        <Field label="Additional production costs (optional)"><input {...valueFor('production_cost')} type="number" min="0" max="999999999999.99" step="0.01" /></Field>
      </>}
      {!recorded && <PurchaseFunding total={validCost ? total : null} events={events} eventId={eventId} showEvent={mode === 'receive'} requiresEvent={mode === 'receive'} lockedEvent={lockedEvent} />}
      {recorded && !previousBatch && !readOnly && <Field label="Serving size"><input name="serving" defaultValue={initialServing} placeholder="e.g. 3 pieces" required maxLength={80} /></Field>}
    </>
  </>;
}
