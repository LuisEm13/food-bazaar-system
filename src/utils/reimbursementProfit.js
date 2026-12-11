import { translate as t } from '../localization/language';
import { money, number } from './formatCurrency';

export const profitShareMoney = (value) => value == null ? t('Unavailable') : money(value);
export const profitSharePercent = (value) => value == null ? '—' : number(value)+'%';
export const eventProductKey = ({event_id,product_id}) => `${event_id}:${product_id}`;

export function reimbursementProfitFor(payable, data) {
  const agreement = data?.byExpense.get(payable.id);
  if (agreement || payable.share_percentage != null) return agreement;
  if (payable.product_id == null) return undefined;

  const key = eventProductKey(payable);
  const productAgreement = data?.byProduct.get(key);
  if (productAgreement) return productAgreement;
  const product = data?.performance.get(key);
  return {
    noAgreement:true,percentage:0,contributor_share:0,product_name:product?.product_name,
    actual_sales:product?.sales_revenue,cogs:product?.cogs,gross_profit:product?.gross_profit,
    distributable_profit:product?.profit_after_direct,retained_profit:product?.profit_after_direct,
  };
}
