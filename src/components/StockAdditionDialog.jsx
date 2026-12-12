import { useState } from 'react';
import { readDraft, useDraftKey, useDraftState, writeDraft } from '../hooks/useDraft';
import { getLocale, translate as t, useLanguage } from '../localization/language';
import { receivePurchase, withPersonalAdvance } from '../services/inventoryService';
import { cents } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';
import { maxServingStock, piecesPerServing, weightedServingCost } from '../utils/pieceServing';
import PurchaseFunding from './AdvanceFields';
import { Details, Field, FormDialog, Select } from './Ui';

const costLimit = 999999999999.99;
const labels = {pack:'Pack',pieces:'Pieces',servings:'Servings',cups:'Cups'};
const questions = {pack:'Packs to add',pieces:'Pieces to add',servings:'Servings to add',cups:'Cups to add'};
const additionalLabels = {pieces:'Additional pieces',servings:'Additional servings',cups:'Additional cups'};

export default function StockAdditionDialog({ product, batch, requestId, event, events, onDetailed, onClose, onSaved }) {
  useLanguage();
  const size = piecesPerServing(product);
  const configuration = product.configuration ?? {};
  const pack = size && Number(configuration.units_per_pack) > 0 ? Number(configuration.units_per_pack) : null;
  const cupServing = (configuration.unit === 'cups' && Number(configuration.units_per_serving ?? 1) === 1)
    || /^(?:1 cups?|\d+(?:\.\d+)? oz cup)$/i.test(product.serving_size?.trim() ?? '');
  const unit = size ? 'pieces' : cupServing ? 'cups' : 'servings';
  const types = pack ? ['pack','pieces'] : [unit];
  const key = useDraftKey('restock',product.id,event?.id ?? 'shared');
  const [savedType,setType] = useDraftState('type',types[0],{key});
  const type = types.includes(savedType) ? savedType : types[0];
  const [count,setCount] = useDraftState('count','',{key});
  const [actual,setActual] = useDraftState('actual-cost','',{key});
  const [confirmedCost,setConfirmedCost] = useState(null);
  const quantity = Number(count);
  const validQuantity = Number.isInteger(quantity) && quantity > 0 && quantity <= maxServingStock && types.includes(type);
  const current = BigInt(product.stock) * BigInt(size ?? 1) + BigInt(product.loose_pieces ?? 0);
  const added = validQuantity ? BigInt(quantity) * BigInt(type === 'pack' ? pack : 1) : 0n;
  const updated = current + added;
  const divisor = BigInt(size ?? 1);
  const latestUnits = batch?.unit === unit
    ? (size || unit === 'cups' ? BigInt(batch.packs) * BigInt(batch.units_per_pack) : BigInt(batch.servings)) : 0n;
  const currentCost = weightedServingCost(product);
  const hasStockValue = current > 0n && product.stock_value != null;
  const rawCost = latestUnits > 0n ? BigInt(cents(batch.purchase_cost) + cents(batch.production_cost))
    : hasStockValue ? BigInt(cents(product.stock_value))
      : currentCost != null ? BigInt(Math.round(Number(currentCost) * 100)) : null;
  const costUnits = latestUnits || (hasStockValue ? current : divisor);
  const estimate = validQuantity && rawCost != null ? Number((rawCost * added * 2n + costUnits) / (2n * costUnits)) / 100 : null;
  const suggestion = estimate != null && estimate <= costLimit ? estimate : null;
  const knownCost = rawCost != null && (estimate == null || suggestion != null);
  const total = actual === '' ? suggestion : Number(actual);
  const priorFunding = batch?.expense?.funding_source === 'personal' && event ? 'personal' : 'bazaar';
  const production = unit !== 'pieces' && (Boolean(batch?.ingredients) || configuration.unit === unit && configuration.units_per_pack == null);
  const actualCost = <Field label={t('Actual additional cost (₱)')} full>
    <input type="number" min="0" max={costLimit} step="0.01" inputMode="decimal" value={actual}
      required={!knownCost} placeholder={suggestion?.toFixed(2)} onChange={(e) => setActual(e.target.value)} />
  </Field>;

  return <FormDialog draftKey={key} revision={product.updated_at} title={t('Add stock')} submit={t('Record stock')} onClose={onClose} onSubmit={async (form) => {
    if (!validQuantity || updated / divisor > BigInt(maxServingStock)) throw new Error('Enter a positive whole quantity within the stock limit.');
    if (total == null || !Number.isFinite(total) || total < 0 || total > costLimit || (actual === '' && suggestion !== confirmedCost)) {
      throw new Error('Confirm the suggested cost or enter the actual cost.');
    }
    const operation = readDraft(key,'$request') ?? requestId;
    writeDraft(key,'$request',operation);
    await withPersonalAdvance(form,(advance) => receivePurchase(operation,product.id,{
      event:event?.id ?? null, method:form.get('purchase_method') || 'Cash', purchase_date:form.get('purchase_date'),
      purchase_cost:production ? 0 : total, production_cost:production ? total : 0, advance,
      funding_source:form.get('bazaar_funding'),
      restock:{type,quantity,serving_size:product.serving_size ?? null,pieces_per_pack:pack,pieces_per_serving:size},
    }));
    onSaved();
  }}>
    <p className="full"><strong>{product.product_name}</strong>{event && <small className="block muted">{event.name}</small>}</p>
    {types.length > 1 && <Select label={t('Quantity type')} data-draft-managed name="stock_quantity_type" translateOptions options={types.map((key) => [key,labels[key]])}
      value={type} onChange={(e) => {setType(e.target.value);setConfirmedCost(null);setActual('');}} />}
    <Field label={t(questions[type])}><input type="number" min="1" max={maxServingStock} step="1" value={count} inputMode="numeric"
      required onChange={(e) => {setCount(e.target.value);setConfirmedCost(null);setActual('');}} /></Field>
    <div className="full purchase-summary">
      <Details entries={[
        ['Current stock',`${current.toLocaleString(getLocale())} ${t(labels[unit])}`],
        [additionalLabels[unit],validQuantity ? added.toLocaleString(getLocale()) : null],
        ['New total stock',validQuantity ? `${updated.toLocaleString(getLocale())} ${t(labels[unit])}` : null],
        ...(size ? [['Available servings',validQuantity ? number(Number(updated / divisor)) : null],['Loose pieces',validQuantity ? number(Number(updated % divisor)) : null]] : []),
        [actual === '' && suggestion != null ? 'Suggested additional stock cost' : 'Additional stock cost',total == null ? null : money(total)],
      ]} />
      {validQuantity && actual === '' && suggestion != null && <label className="configuration-choice">
        <input type="checkbox" checked={confirmedCost === suggestion} onChange={(e) => setConfirmedCost(e.target.checked ? suggestion : null)} />
        {t('This is the actual cost I paid.')}
      </label>}
    </div>
    {!knownCost && actualCost}
    <details className="full" open={priorFunding === 'personal' || undefined} onInvalidCapture={(e) => {e.currentTarget.open=true;}}>
      <summary>{t('Cost and funding options')}</summary>
      <div className="form-grid">
        {knownCost && actualCost}
        <PurchaseFunding total={total} events={events} eventId={event?.id} lockedEvent
          initialFunding={priorFunding} initialMethod={batch?.expense?.method}
          initialBazaarFunding={batch?.expense?.funding_source === 'sales' ? 'sales' : 'capital'} />
      </div>
    </details>
    {onDetailed && <div className="full"><button className="text-button" type="button" onClick={onDetailed}>{t('Record a detailed production batch')}</button></div>}
  </FormDialog>;
}
