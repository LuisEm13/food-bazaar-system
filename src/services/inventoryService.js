import { rows, rpc, withImages } from './api';
export const listMovements = (options) => rows('inventory_movements', 'id,event_id,from_event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by,created_at,allocated_cost,related_movement_id,product_id:product_id::text','created_at',options);
export const adjustStock = (values) => rpc('adjust_bazaar_stock_once', values);
export const listPurchaseBatches = ({ funding = false } = {}) => rows('inventory_purchase_batches',
  funding ? '*,expense:expenses(funding_source,method)' : '*');
export const receivePurchase = (requestId, productId, batch) => rpc('receive_bazaar_purchase', {
  p_id:requestId, p_product:productId, p_batch:batch,
});
export async function withPersonalAdvance(form, save) {
  if (form.get('purchase_funding') !== 'personal') return save(null);
  const percentage = form.get('profit_share_percentage') || '0';
  if (Number(percentage) > 0) {
    try {
      await rpc('bazaar_product_share_summary', { p_event:null });
    } catch (error) {
      if (error.cause?.code === 'PGRST202') throw new Error('Profit sharing will be available after the database update.', { cause:error });
      throw error;
    }
  }
  return withImages('bazaar-receipts', { receipt:form.get('advance_receipt') }, (images) => save({
    contributor:String(form.get('advance_contributor')).trim(), date:form.get('advance_date'),
    description:String(form.get('advance_description')).trim(), notes:String(form.get('advance_notes')).trim(),
    profit_share_percentage:percentage, confirm_product_share:form.has('confirm_product_share'),
    ...images,
  }));
}
export function purchaseFrom(form) {
  return {
    event:form.get('purchase_event'), method:form.get('purchase_method') || 'Cash', unit:form.get('purchase_unit'),
    purchase_date:form.get('purchase_date'),
    packs:form.get('packs'), units_per_pack:form.get('units_per_pack'), units_per_serving:form.get('units_per_serving'),
    purchase_cost:form.get('purchase_cost'), production_cost:form.get('production_cost') || '0',
    selling_price:form.get('price'),
  };
}
