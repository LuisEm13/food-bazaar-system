import { useState } from 'react';
import { useDraftState } from '../hooks/useDraft';
import { Plus, Trash2 } from 'lucide-react';
import { translate as t } from '../localization/language';
import { money } from '../utils/formatCurrency';
import { maxBundleOptions, maxBundlePrice, maxBundleQuantity, normalizeBundlePrices, quotePricing, samePricing } from '../utils/bundlePricing';
import { Field } from './Ui';

const newBundle = (values = {}) => ({ id:crypto.randomUUID(), quantity:'', price:'', ...values });

export function BundlePricingFields({ rules = [], regular, unitCost, stock, priorUnitCost, confirmUnchanged = false, prefix = 'bundle', configurationOnly = false }) {
  const [enabled, setEnabled] = useDraftState(prefix+'-enabled',Boolean(rules.length));
  const [items, setItems] = useDraftState(prefix+'-items',() => rules.length ? rules.map(newBundle) : [newBundle()]);
  const [confirmed, setConfirmed] = useState(false);
  const numericPrice = Number(regular);
  const regularPrice = regular == null || regular === '' || !Number.isFinite(numericPrice) || numericPrice < 0 || numericPrice > maxBundlePrice ? null : numericPrice;
  let normalized = null;
  try { if (enabled) normalized = normalizeBundlePrices(items); } catch { /* Required fields and submit validation handle incomplete rows. */ }
  const changed = normalized && !samePricing({ regular:0, bundles:rules }, { regular:0, bundles:normalized });
  const warnCost = normalized?.some(({ price,quantity }) => [unitCost,priorUnitCost].some((cost) =>
    cost != null && price < cost * quantity - 1e-8));
  const estimate = normalized && stock > 0 && Number.isInteger(stock) && regularPrice != null
    ? quotePricing(stock,{ regular:regularPrice, bundles:normalized }) : null;
  const duplicates = enabled && items.some((item,index) => item.quantity !== '' && items.slice(0,index)
    .some((other) => Number(other.quantity) === Number(item.quantity)));
  function edit(id, key, value) {
    setItems((rows) => rows.map((row) => row.id === id ? { ...row, [key]:value } : row));
    setConfirmed(false);
  }
  return <fieldset className={enabled ? 'full bundle-editor' : 'full bundle-editor bundle-editor-closed'}>
    <label className="configuration-choice"><input type="checkbox" data-draft-managed name={`${prefix}_enabled`} checked={enabled} onChange={(event) => {
      setEnabled(event.target.checked); setConfirmed(false);
    }} />{t('Enable bundle pricing')}</label>
    {enabled && <>
      <p className="muted">{t('Bundle quantities use the same sellable serving or cup as the regular price.')}</p>
      {items.map((item,index) => {
        const quantity = Number(item.quantity);
        const price = Number(item.price);
        const ready = quantity > 1 && price > 0;
        const bundleCost = unitCost == null ? null : unitCost * quantity;
        const savings = regularPrice == null ? null : regularPrice * quantity - price;
        return <div className="bundle-editor-row" key={item.id}>
          <Field label={t('Quantity per bundle')}><input type="number" data-draft-managed name={`${prefix}_quantity`} min="2" max={maxBundleQuantity} step="1" required
            value={item.quantity} onChange={(event) => edit(item.id,'quantity',event.target.value)} /></Field>
          <Field label={t('Bundle price (₱)')}><input type="number" data-draft-managed name={`${prefix}_price`} min="0.01" max={maxBundlePrice} step="0.01" required
            value={item.price} onChange={(event) => edit(item.id,'price',event.target.value)} /></Field>
          <button className="icon-button bundle-remove" type="button" aria-label={t('Remove bundle {number}',{ number:index+1 })} onClick={() => {
            if (items.length === 1) { setEnabled(false); setItems([newBundle()]); }
            else setItems((rows) => rows.filter((row) => row.id !== item.id));
            setConfirmed(false);
          }}><Trash2 size={17} /></button>
          {ready && <div className="bundle-metrics muted">
            {savings != null && <span>{t('Customer savings')} <strong>{money(Math.max(0,savings))}</strong></span>}
            {bundleCost != null && <><span>{t('Cost per bundle')} <strong>{money(bundleCost)}</strong></span><span>{t('Profit per bundle')} <strong>{money(price-bundleCost)}</strong></span></>}
          </div>}
          {ready && savings < -0.00001 && <p className="bundle-metrics notice">{t('This bundle costs more than the same quantity at the regular price.')}</p>}
        </div>;
      })}
      {duplicates && <p className="notice error" role="status">{t('Each bundle quantity must be unique.')}</p>}
      <button type="button" className="button secondary" disabled={items.length >= maxBundleOptions} onClick={() => setItems((rows) => [...rows,newBundle()])}>
        <Plus size={16} />{t('Add bundle')}
      </button>
      {warnCost && <p className="notice error">{t('A bundle price is below its inventory cost.')}</p>}
      {warnCost && (changed || confirmUnchanged) && !configurationOnly && <label className="configuration-choice">
        <input type="checkbox" name={`${prefix}_confirm_cost`} checked={confirmed} required onChange={(event) => setConfirmed(event.target.checked)} />
        {t('Confirm below-cost bundle pricing')}
      </label>}
      {estimate && <div className="bundle-estimates">
        <p><strong>{t('Estimated at regular prices')}</strong><span>{t('Sales')} {money(regularPrice*stock)}</span>
          {unitCost != null && <span>{t('Gross profit')} {money((regularPrice-unitCost)*stock)}</span>}</p>
        <p><strong>{t('Estimated with bundle pricing')}</strong><span>{t('Sales')} {money(estimate.subtotal)}</span>
          {unitCost != null && <span>{t('Gross profit')} {money(estimate.subtotal-unitCost*stock)}</span>}</p>
      </div>}
    </>}
  </fieldset>;
}
