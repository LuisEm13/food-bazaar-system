import { rows, rpc, withImages } from './api';
export const purchaseFundingSources = [['capital','Capital / Puhunan'],['sales','Collected sales'],['personal','Personal Advance / Abono']];
const fundingLabels = Object.fromEntries(purchaseFundingSources);
export const purchaseFundingLabel = (batch) => batch.expense ? fundingLabels[batch.expense.funding_source] ?? 'Bazaar Funds' : '—';

export const listMovements = (options) => rows('inventory_movements', 'id,event_id,from_event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by,created_at,allocated_cost,related_movement_id,product_id:product_id::text','created_at',options);
export const adjustStock = (values) => rpc('adjust_bazaar_stock_once', values);
export const listMovementProducts = () => rows('inventory_movements','id,product_id:product_id::text');
const batchCosts = 'id,movement_id,expense_id,purchase_cost,production_cost,ingredients';
export function listPurchaseBatches({ funding = false, event, signal } = {}) {
  const fields = funding ? batchCosts + ',created_at,unit,packs,units_per_pack,units_per_serving,servings,selling_price,cup_size_oz,prior_loose_pieces,reversal_movement_id,expense:expenses(funding_source,method,event_id,voided_at,advance_contributor,advance_notes)' : batchCosts;
  const scoped = event !== undefined;
  return rows('inventory_purchase_batches',scoped ? fields+',movement:inventory_movements!inventory_purchase_batches_movement_id_fkey!inner(event_id)' : fields,'created_at',{
    signal,filter:scoped ? (query) => event === null ? query.is('movement.event_id',null) : query.eq('movement.event_id',event) : undefined,
  });
}
export const receivePurchase = (requestId, productId, batch) => rpc('receive_bazaar_purchase', {
  p_id:requestId, p_product:productId, p_batch:batch,
});

export function purchaseFundingFrom(form, batches) {
  const batch = batches.find((item) => item.id === form.get('funding_batch'));
  const source = form.get('recorded_funding_source');
  if (!batch || !source) return null;
  const contributor = source === 'personal' ? form.get('advance_contributor').trim() : null;
  const notes = source === 'personal' ? form.get('advance_notes').trim() || null : null;
  const expense = batch.expense;
  if (source === expense.funding_source && contributor === (expense.advance_contributor?.trim() || null)
    && notes === (expense.advance_notes?.trim() || null)) return null;
  return { batch:batch.id, source, contributor, notes };
}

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
