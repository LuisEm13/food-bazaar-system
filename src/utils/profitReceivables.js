import { amount, cents } from './calculations.js';

export function profitAfterReceivables(summary, scopedSales) {
  const { profit, unpaid, contributorShares, sharedProductIds } = summary;
  // Agreements apply to the whole bazaar and have no allocation to individual orders.
  const partialShareScope = sharedProductIds?.size > 0 && (scopedSales == null || scopedSales.some((sale) =>
    !sale.voided_at && sale.sale_items.some((item) => sharedProductIds.has(String(item.product_id)))));
  const retained = profit == null || contributorShares == null || partialShareScope ? null
    : amount(cents(profit) - cents(contributorShares));
  return {
    retained,
    adjusted:retained == null || unpaid == null ? null : amount(cents(retained) - cents(unpaid)),
    partialShareScope:partialShareScope && scopedSales != null,
  };
}
