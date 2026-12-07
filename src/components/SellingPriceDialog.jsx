import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { adjustProductPricing, adjustSellingPrice, sellingPrice } from '../services/productService';
import { bundlePrices, readBundlePrices } from '../utils/bundlePricing';
import { money, number } from '../utils/formatCurrency';
import { BundlePricingFields } from './BundlePricing';
import { Details, Field, FormDialog } from './Ui';

export default function SellingPriceDialog({ product, bundlePricingAvailable, onClose, onSaved }) {
  useLanguage();
  const current = sellingPrice(product);
  const [expected] = useState(current);
  const [expectedBundles] = useState(() => bundlePrices(product));
  const [input, setInput] = useState(() => bundlePricingAvailable ? String(current) : '');
  const [confirmed, setConfirmed] = useState(false);
  const stock = Number(product.stock);
  const poolCost = stock > 0 && product.stock_value != null ? Number(product.stock_value) : null;
  const unitCost = poolCost != null ? poolCost / stock : product.cost_per_serving;
  const price = Number(input);
  const valid = input !== '' && Number.isFinite(price) && price >= 0 && price <= 999999999999.99;
  const belowCost = valid && price !== Number(expected) && unitCost != null && (poolCost != null
    ? Math.round(price * 100) * stock < Math.round(poolCost * 100) : price < unitCost);
  return <FormDialog title={t("Adjust Selling Price")} onClose={onClose} submit={t("Update Price")} onSubmit={async (form) => {
    if (belowCost && !confirmed) throw new Error('Confirm the below-cost selling price before updating it.');
    const values = { p_event:product.event_id,p_product:product.id,p_expected_price:expected,
      p_new_price:input,p_confirm_below_cost:confirmed };
    if (bundlePricingAvailable) await adjustProductPricing({ ...values,p_expected_bundles:expectedBundles,
      p_new_bundles:readBundlePrices(form),p_confirm_bundle_below_cost:form.has('bundle_confirm_cost') });
    else await adjustSellingPrice(values);
    onSaved();
  }}>
    <div className="full"><h3>{product.product_name}</h3>{product.image && <img className="detail-image" src={product.image} alt="" />}
      <Details entries={[
        ['Remaining inventory',number(stock)],['Original selling price',money(product.price)],
        ['Current selling price',money(current)],['Cost per serving or cup',unitCost == null ? 'Unavailable' : money(unitCost)],
      ]} />
    </div>
    <Field label={t("New Selling Price")} full><input type="number" required min="0" max="999999999999.99" step="0.01" value={input}
      onChange={(event) => { setInput(event.target.value); setConfirmed(false); }} /></Field>
    {bundlePricingAvailable && <BundlePricingFields rules={expectedBundles} regular={input} unitCost={unitCost} stock={stock} />}
    {valid && <div className="full"><Details entries={[
      ['Profit or loss per serving',unitCost == null ? 'Unavailable' : money(price-unitCost)],
      ['Potential revenue from remaining inventory',money(price*stock)],
      ['Potential profit or loss from remaining inventory',stock === 0 ? money(0) : unitCost == null ? 'Unavailable' : money(price*stock-(poolCost ?? unitCost*stock))],
    ]} /></div>}
    {belowCost && <div className="full"><p className="notice error">{t("The new selling price is below the current cost.")}</p>
      <label className="configuration-choice"><input type="checkbox" checked={confirmed} required onChange={(event) => setConfirmed(event.target.checked)} />{t(" Confirm below-cost price")}</label>
    </div>}
  </FormDialog>;
}
