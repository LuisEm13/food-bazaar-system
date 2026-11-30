import { rows, rpc, withImages } from './api';
export const listMovements = () => rows('inventory_movements', 'id,event_id,from_event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by,created_at,product_id:product_id::text');
export const adjustStock = (values) => rpc('adjust_bazaar_stock', values);
export const listPurchaseBatches = () => rows('inventory_purchase_batches');
export const receivePurchase = (requestId, productId, batch) => rpc('receive_bazaar_purchase', {
  p_id:requestId, p_product:productId, p_batch:batch,
});
export function withPersonalAdvance(form, save) {
  if (form.get('purchase_funding') !== 'personal') return save(null);
  return withImages('bazaar-receipts', { receipt:form.get('advance_receipt') }, (images) => save({
    contributor:String(form.get('advance_contributor')).trim(), date:form.get('advance_date'),
    description:String(form.get('advance_description')).trim(), notes:String(form.get('advance_notes')).trim(),
    ...images,
  }));
}
export function purchaseFrom(form) {
  return {
    event:form.get('purchase_event'), method:form.get('purchase_method'), unit:form.get('purchase_unit'),
    packs:form.get('packs'), units_per_pack:form.get('units_per_pack'), units_per_serving:form.get('units_per_serving'),
    purchase_cost:form.get('purchase_cost'), production_cost:form.get('production_cost') || '0',
    selling_price:form.get('price'),
  };
}
