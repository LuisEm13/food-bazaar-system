import { translate as t, useLanguage } from '../localization/language';
import { useDraftState } from '../hooks/useDraft';
import { Plus, Trash2 } from 'lucide-react';
import { Field } from './Ui';
import PurchaseFunding from './AdvanceFields';
import { BundlePricingFields } from './BundlePricing';
import { cents } from '../utils/calculations';
import { money, number } from '../utils/formatCurrency';

const newIngredient = () => ({ id:crypto.randomUUID(), name:'', cost:'' });
const amountLimit = '999999999999.99';

export default function ProductionFields({ drinks, previousBatch, referenceBatch, initialPrice, recorded = false, readOnly = false, events = [], eventId, showEvent, requiresEvent, lockedEvent = false, bundles, existingStock = 0, existingValue, initialCost }) {
  useLanguage();
  const savedIngredients = (previousBatch ?? referenceBatch)?.ingredients;
  const [ingredients, setIngredients] = useDraftState('ingredients',() => savedIngredients?.length
    ? savedIngredients.map(({ name, cost }) => ({ ...newIngredient(), name, cost:recorded && previousBatch ? cost ?? '' : '', reference:cost }))
    : [newIngredient()]);
  const [quantity, setQuantity] = useDraftState('yield',recorded ? previousBatch?.servings ?? '' : '');
  const [price, setPrice] = useDraftState('production-price',initialPrice ?? '');
  const [additional, setAdditional] = useDraftState('production-extra',recorded ? previousBatch?.production_cost ?? '' : '0');
  const produced = Number(quantity);
  const hasYield = Number.isInteger(produced) && produced > 0;
  const ingredientTotal = ingredients.reduce((sum, item) => sum + cents(item.cost), 0);
  const total = (ingredientTotal + cents(additional)) / 100;
  const sales = hasYield && price !== '' ? cents(price) * produced / 100 : null;
  const cost = hasYield ? total / produced : null;
  const available = existingStock + (recorded || !hasYield ? 0 : produced);
  const inventoryCost = existingValue ?? (initialCost == null ? null : existingStock * initialCost);
  const weightedCost = recorded ? initialCost : cost == null ? initialCost
    : available > 0 ? ((inventoryCost ?? 0) + total) / available : null;
  const profit = sales === null ? null : sales - total;
  const display = (value) => value === null ? '—' : money(value);
  const results = [
    ['Total Ingredient Cost', display(recorded && !previousBatch ? null : ingredientTotal / 100)],
    ['Total Production Cost', display(recorded && !previousBatch ? null : total)],
    [drinks ? 'Cost per Cup' : 'Cost per Serving', display(cost)],
    [drinks ? 'Profit per Cup' : 'Profit per Serving', display(profit === null ? null : profit / produced), profit],
    ['Potential Total Sales', display(sales)],
    ['Potential Gross Profit', display(profit), profit],
  ];

  function changeIngredient(id, key, value) {
    setIngredients((rows) => rows.map((item) => item.id === id ? { ...item, [key]:value } : item));
  }

  return <>
    <fieldset className="production-ingredients full">
      <legend>{t("Ingredients & Expenses")}</legend>
      <div className="production-ingredient-row production-ingredient-head" aria-hidden="true"><span>{t("Ingredient name")}</span><span>{t("Cost (₱)")}</span></div>
      {ingredients.map((item, index) => <div className="production-ingredient-row" key={item.id}>
        <input className="purchase-number" aria-label={t('Ingredient {number} name',{ number:index + 1 })} data-draft-managed name="ingredient_name" value={item.name} maxLength={120} readOnly={recorded} required={!recorded} onChange={(event) => changeIngredient(item.id, 'name', event.target.value)} />
        <input className="purchase-number" aria-label={t('Ingredient {number} cost',{ number:index + 1 })} data-draft-managed name="ingredient_cost" type="number" min="0" max={amountLimit} step="0.01" value={item.cost} placeholder={(!recorded || !previousBatch) && item.reference != null ? 'Ref. ' + money(item.reference) : undefined} readOnly={recorded} required={!recorded} onChange={(event) => changeIngredient(item.id, 'cost', event.target.value)} />
        {!recorded && <button className="icon-button production-remove" type="button" aria-label={t('Remove ingredient {number}',{ number:index + 1 })} disabled={ingredients.length === 1} onClick={() => setIngredients((rows) => rows.filter((row) => row.id !== item.id))}><Trash2 size={17} /></button>}
      </div>)}
      {!recorded && <button className="button secondary production-add" type="button" disabled={ingredients.length >= 100} onClick={() => setIngredients((rows) => [...rows, newIngredient()])}><Plus size={17} />{t(" Add Ingredient")}</button>}
    </fieldset>
    <Field label={drinks ? t("Total cups produced") : t("Total servings produced")}><input className="purchase-number" data-draft-managed name="production_quantity" type="number" min="1" max="2147483647" step="1" value={quantity} readOnly={recorded} required={!recorded} onChange={(event) => setQuantity(event.target.value)} /></Field>
    {drinks && <Field label={t("Cup size (oz)")}><input className="purchase-number" name="cup_size" type="number" min="0.01" max="999.99" step="0.01" defaultValue={previousBatch?.cup_size_oz ?? ''} readOnly={recorded} required={!recorded} /></Field>}
    <Field label={bundles ? t('Regular price (₱)') : drinks ? t("Selling price per cup (₱)") : t("Selling price per serving (₱)")}><input className="purchase-number" data-draft-managed name="price" type="number" min="0" max={amountLimit} step="0.01" value={price} readOnly={readOnly} required={!readOnly} onChange={(event) => setPrice(event.target.value)} /></Field>
    {bundles && !readOnly && <BundlePricingFields rules={bundles} regular={price} stock={available} unitCost={weightedCost}
      priorUnitCost={initialCost} confirmUnchanged={!recorded && !existingStock} />}
    <Field label={t("Additional costs (₱)")}><input className="purchase-number" data-draft-managed name="production_cost" type="number" min="0" max={amountLimit} step="0.01" value={additional} readOnly={recorded} onChange={(event) => setAdditional(event.target.value)} /></Field>
    <section className="full purchase-summary" aria-label={t("Automatic Computation")}>
      <h3>{t("Automatic Computation")}</h3>
      <dl className="purchase-metrics">
        <div><dt>{drinks ? t("Cups Produced") : t("Servings Produced")}</dt><dd>{hasYield ? number(produced) : '—'}</dd></div>
        {results.map(([label, value, net]) => <div key={label}>
          <dt>{t(label)}</dt><dd className={net > 0 ? 'purchase-profit' : net < 0 ? 'purchase-loss' : undefined}>{value}</dd>
        </div>)}
      </dl>
    </section>
    {!recorded && <PurchaseFunding total={total} events={events} eventId={eventId} showEvent={showEvent} requiresEvent={requiresEvent} lockedEvent={lockedEvent} />}
  </>;
}
