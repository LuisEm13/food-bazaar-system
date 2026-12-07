import { productPricing, quotePricing } from './bundlePricing.js';
import { amount, cents } from './calculations.js';
import { piecesPerServing } from './pieceServing.js';

function sellableCost(product) {
  const { stock, stock_value: value, event_id: event, loose_pieces: loose } = product;
  if (value == null) return null;
  // Shared stock already uses stock × cost per serving. Event stock values include loose pieces.
  if (!event || !loose) return cents(value);
  const sellablePieces = BigInt(stock) * BigInt(piecesPerServing(product) ?? 1);
  const totalPieces = sellablePieces + BigInt(loose);
  // Match PostgreSQL's rounding when all whole servings are sold together.
  return Number((BigInt(cents(value)) * sellablePieces * 2n + totalPieces) / (totalPieces * 2n));
}

export function inventoryEstimates(products) {
  let regularSales = 0;
  let bundleSales = 0;
  let cost = 0;
  for (const product of products) {
    if (!product.is_active || product.stock <= 0) continue;
    const pricing = productPricing(product);
    const regular = cents(pricing.regular) * product.stock;
    regularSales += regular;
    bundleSales += pricing.bundles.length ? cents(quotePricing(product.stock,pricing).subtotal) : regular;
    const value = sellableCost(product);
    cost = cost == null || value == null ? null : cost + value;
  }
  return {
    regularSales:amount(regularSales), bundleSales:amount(bundleSales),
    regularProfit:cost == null ? null : amount(regularSales-cost),
    bundleProfit:cost == null ? null : amount(bundleSales-cost),
  };
}
