import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { useDraftState } from '../hooks/useDraft';
import { Field, Select } from './Ui';
import PurchaseFunding from './AdvanceFields';
import { BundlePricingFields } from './BundlePricing';
import { cents } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import { maxServingStock, piecesPerServing, resizePieceServing } from '../utils/pieceServing';

const units = [['pieces','Pieces'],['cups','Cups'],['packs','Packs'],['servings','Servings']];
const maxQuantity = maxServingStock;

export default function PurchaseFields({ events = [], eventId, initialPrice, initialCost, initialServing, previousBatch, mode = 'receive', readOnly = false, existingStock = 0, lockedEvent = false, bundles, servingProduct }) {
  useLanguage();
  const recorded = mode === 'recorded';
  const [unit, setUnit] = useDraftState('purchase-unit',previousBatch?.unit || 'pieces');
  const [priorSize] = useState(() => piecesPerServing(servingProduct));
  const [pieceInput,setPieceInput] = useDraftState('serving-size',priorSize ?? '');
  const [inputs, setInputs] = useDraftState('purchase-inputs',{ packs:recorded ? previousBatch?.packs ?? '' : '', units_per_pack:previousBatch?.units_per_pack ?? '', units_per_serving:previousBatch?.units_per_serving ?? '', purchase_cost:recorded ? previousBatch?.purchase_cost ?? '' : '', production_cost:recorded ? previousBatch?.production_cost ?? '' : '', price:initialPrice ?? '' });
  const valueFor = (key) => ({
    name:key,
    'data-draft-managed':true,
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
  const canResize = servingProduct && (priorSize != null || (!servingProduct.stock && !servingProduct.loose_pieces));
  const newSize = Number(pieceInput);
  const repacked = canResize && newSize > 0 && newSize !== priorSize ? resizePieceServing({ stock:servingProduct.stock,
    loose:servingProduct.loose_pieces, current:priorSize, next:newSize }) : null;
  const newCost = repacked?.stock > 0 && initialCost != null && priorSize != null ? initialCost * newSize / priorSize : null;
  const validRepack = repacked && repacked.stock <= maxQuantity;
  let quoteStock = validQuantity ? servings : null;
  if (recorded) quoteStock = existingStock;
  if (repacked) quoteStock = validRepack ? repacked.stock : null;
  const metrics = [
    [t('Total {unit}',{ unit:t(unitLabel) }), pieces > 0 && Number.isSafeInteger(pieces) ? `${number(pieces)} ${unitSuffix}` : '—'],
    ['Available Servings', validQuantity ? number(servings) : '—'],
    ['Cost per Serving', shown(cost ?? initialCost ?? null)],
    ['Profit per Serving', shown(profit), profit],
    ['Potential Total Sales', shown(sales)],
    ['Potential Gross Profit', shown(grossProfit), grossProfit],
  ];
  const sellingPrice = <Field label={t(bundles ? 'Regular price (₱)' : 'Selling Price (₱)')}><input className="purchase-number" {...valueFor('price')} type="number" min="0" max="999999999999.99" step="0.01" required /></Field>;

  return <>
    <>
      <Field label={t("Number of Packs")}><input className="purchase-number" {...valueFor('packs')} type="number" min="1" max={maxQuantity} step="1" required /></Field>
      <Field label={t(unitLabel + ' per Pack')}><input className="purchase-number" {...valueFor('units_per_pack')} type="number" min="1" max={maxQuantity} step="1" required /></Field>
      <Field label={t("Total Purchase Cost (₱)")}><input className="purchase-number" {...valueFor('purchase_cost')} type="number" min="0" max="999999999999.99" step="0.01" required /></Field>
      {canResize ? <Field label={t('Pieces per serving')}>
        <input className="purchase-number" data-draft-managed name="pieces_per_serving" type="number" min="1" max={maxQuantity} step="1" required={priorSize != null}
          value={pieceInput} onChange={(event) => setPieceInput(event.target.value)} />
        <input type="hidden" name="previous_piece_serving" value={priorSize ?? ''} />
      </Field> : <Field label={t(unitLabel + ' per Serving')}><input className="purchase-number" {...valueFor('units_per_serving')} type="number" min="1" max={maxQuantity} step="1" required /></Field>}
      {sellingPrice}
      {servingProduct && !canResize && <p className="full notice">{t('A recorded piece count is required to resize stocked servings.')}</p>}
      {repacked && <div className="full notice" role="status">
        {!validRepack ? t('The serving change would exceed the supported stock range.') : <>
          <p>{t('After saving: {stock} whole servings and {loose} loose pieces.',{ stock:number(repacked.stock),loose:number(repacked.loose) })}</p>
          {newCost != null && <p>{t('New cost per serving')} {money(newCost)}</p>}
        </>}
      </div>}
      {bundles && !readOnly && <BundlePricingFields rules={bundles} regular={price}
        unitCost={repacked ? newCost : recorded ? initialCost : cost} stock={quoteStock}
        confirmUnchanged={!recorded} />}
      <section className="full purchase-summary" aria-label={t("Automatic Computation")}>
        <h3>{t("Automatic Computation")}</h3>
        <dl className="purchase-metrics">
          {metrics.map(([label, value, net]) => <div key={label}>
            <dt>{t(label)}</dt>
            <dd className={net > 0 ? 'purchase-profit' : net < 0 ? 'purchase-loss' : undefined}>{value}</dd>
          </div>)}
        </dl>
        {Number(inputs.production_cost) > 0 && <p className="purchase-total"><span>{t("Total Production Cost")}</span><strong>{money(total)}</strong></p>}
        {!recorded && servings === 0 && <p className="muted">{t("This batch must yield at least one whole serving.")}</p>}
        {!recorded && validQuantity && pieces % Number(inputs.units_per_serving) > 0 && <p className="muted">{number(pieces % Number(inputs.units_per_serving))}{t(" leftover ")}{t(unitLabel.toLowerCase())}{t(" cannot make a full serving. Their cost is included in the sellable servings.")}</p>}
        {!recorded && previousBatch?.reference_purchase_cost != null && <p className="muted">{t("Reference purchase cost: ")}{money(previousBatch.reference_purchase_cost)}{t(". Enter the actual cost above.")}</p>}
        {existingStock > 0 && <p className="muted">{t("The batch cost is averaged with the cost of stock on hand for future sales.")}</p>}
      </section>
      {mode === 'receive' && <>
        <Select label={t("Product unit")} data-draft-managed name="purchase_unit" value={unit} translateOptions options={units} onChange={(event) => setUnit(event.target.value)} />
        <Field label={t("Additional production costs (optional)")}><input {...valueFor('production_cost')} type="number" min="0" max="999999999999.99" step="0.01" /></Field>
      </>}
      {!recorded && <PurchaseFunding total={validCost ? total : null} events={events} eventId={eventId} showEvent={mode === 'receive'} requiresEvent={mode === 'receive'} lockedEvent={lockedEvent} />}
      {recorded && !previousBatch && !readOnly && !servingProduct && <Field label={t("Serving size")}><input name="serving" defaultValue={initialServing} placeholder={t("e.g. 3 pieces")} required maxLength={80} /></Field>}
    </>
  </>;
}
