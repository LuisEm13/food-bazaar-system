export const maxServingStock = 2147483647;

export function piecesPerServing(product) {
  const label = product?.serving_size?.trim();
  const recorded = label?.match(/^(\d+)\s+(?:pieces?|pcs?\.?)$/i)?.[1];
  const quantity = Number(recorded ?? (!label && product?.configuration?.unit === 'pieces' ? product.configuration.units_per_serving : null));
  return Number.isInteger(quantity) && quantity > 0 && quantity <= maxServingStock ? quantity : null;
}

export function resizePieceServing({ stock, loose = 0, current, next }) {
  if (!Number.isInteger(next) || next < 1 || next > maxServingStock || (stock > 0 && current == null)) return null;
  const pieces = BigInt(stock) * BigInt(current ?? 0) + BigInt(loose);
  const servings = pieces / BigInt(next);
  return { stock:Number(servings), loose:Number(pieces % BigInt(next)) };
}

export function weightedServingCost(product) {
  const size = piecesPerServing(product) ?? 1;
  const servings = Number(product?.stock) + Number(product?.loose_pieces ?? 0) / size;
  return servings > 0 && product.stock_value != null ? Number(product.stock_value) / servings : product?.cost_per_serving;
}
