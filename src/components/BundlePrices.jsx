import { translate as t } from '../localization/language';
import { money } from '../utils/formatCurrency';

export function BundlePriceList({ bundles }) {
  if (!bundles.length) return null;
  return <span className="bundle-price-list bundle-price-options">{bundles.map(({ quantity,price }) => <small key={quantity}>
    {t('{price} / {quantity} servings',{ price:money(price), quantity })}
  </small>)}</span>;
}

export function BundleBreakdown({ pricing }) {
  if (!pricing?.bundles?.length) return null;
  return <span className="bundle-price-list">
    {pricing.bundles.map(({ quantity,price,count }) => <small key={quantity}>
      {t('{count} × bundle of {quantity} at {price}',{ count, quantity, price:money(price) })}
    </small>)}
    {pricing.regular_units > 0 && <small>{t('{count} regular × {price}',{ count:pricing.regular_units, price:money(pricing.regular_price) })}</small>}
    {pricing.savings > 0 && <small>{t('Customer savings')} {money(pricing.savings)}</small>}
  </span>;
}
