import { rows, rpc, save, signedImage, withImages } from './api';
const productFields = 'id:id::text,product_name,price,stock,created_at,category_id,description,image_path,serving_size,low_stock_threshold,is_active,updated_at,event_id,template_id,configuration,closing_stock';
export const sellingPrice = (product) => product?.adjusted_price ?? product?.price;
export const adjustSellingPrice = (values) => rpc('adjust_bazaar_selling_price',values);
export const adjustProductPricing = (values) => rpc('adjust_bazaar_product_pricing',values);
export const listCategories = () => rows('categories');
export async function readProductRows(fields, options) {
  try {
    return { products:await rows('products', fields + ',adjusted_price,adjusted_bundle_prices','created_at',options), priceAdjustmentsAvailable:true, bundlePricingAvailable:true };
  } catch (problem) {
    const { code, message } = problem.cause ?? {};
    if (code !== '42703' && code !== 'PGRST204') throw problem;
    if (message?.includes('adjusted_bundle_prices')) {
      return { products:await rows('products', fields + ',adjusted_price','created_at',options), priceAdjustmentsAvailable:true, bundlePricingAvailable:false };
    }
    if (!message?.includes('adjusted_price')) throw problem;
    return { products:await rows('products', fields,'created_at',options), priceAdjustmentsAvailable:false, bundlePricingAvailable:false };
  }
}

export async function catalog({ event, signal, pictures } = {}) {
  const filter = event ? (query) => event.inventory_isolated ? query.eq('event_id',event.id) : query.is('event_id',null) : undefined;
  const [{ products, priceAdjustmentsAvailable, bundlePricingAvailable }, categories] = await Promise.all([readProductRows(productFields,{ filter,signal }), listCategories()]);
  const lineup = await Promise.all(products.map(async (product) => ({
    ...product,
    image: !pictures || pictures(product) ? await signedImage('bazaar-product-images', product.image_path).catch(() => null) : null
  })));
  return { products:lineup, categories, priceAdjustmentsAvailable, bundlePricingAvailable };
}
export const productCosts = () => rpc('bazaar_product_costs');
export const inventoryValues = () => rpc('bazaar_inventory_values');
export const closingValues = (id) => rpc('bazaar_closing_values', { p_event:id });
export const listTemplates = () => rows('bazaar_product_templates', '*', 'product_name');
export const saveTemplate = (values, id, file) => withImages('bazaar-product-images', { image_path:file }, (images) =>
  save('bazaar_product_templates', { ...values, ...images }, id));
export const importProducts = (eventId, products) => rpc('import_bazaar_products', { p_event:eventId, p_products:products });
export const transferInventory = (request, productId, eventId, quantity, reason) =>
  rpc('transfer_bazaar_inventory', { p_request:request, p_product:productId, p_event:eventId, p_quantity:quantity, p_reason:reason });

export function templateValues(product, templateId = product.template_id) {
  return {
    product_name:product.product_name, category_id:product.category_id || null, image_path:product.image_path ?? null,
    serving_size:product.serving_size ?? null, price:product.price, configuration:product.configuration ?? {},
    template_id:templateId || null,
  };
}

export function batchReference(product) {
  const config = product?.configuration;
  if (!config || !Object.keys(config).length) return null;
  return { ...config, ingredients:config.ingredients?.map((item) => ({ name:item.name, cost:item.reference_cost })) };
}
export const saveProductPicture = (productId, file) =>
  withImages('bazaar-product-images', { image_path:file }, ({ image_path }) => rpc('set_bazaar_product_picture', {
    p_product:productId, p_path:image_path,
  }));

function withProductValues(values, product, file, save) {
  return withImages('bazaar-product-images', { image_path:file }, (images) =>
    save({ ...values, image_path:product?.image_path || null, ...images }));
}

export const storeProduct = (values, product, requestId = null, batch = null, file = null) =>
  withProductValues(values, product, file, (productValues) => rpc('save_bazaar_catalog_product', {
    p_values:productValues, p_product:product?.id || null, p_id:requestId, p_batch:batch,
  }));

export function storeProducedProduct(values, requestId, eventId, form, product = null, advance = null) {
  const costs = form.getAll('ingredient_cost');
  return withProductValues(values, product, form.get('image'), (productValues) => rpc('save_bazaar_produced_product', {
    p_values:productValues, p_id:requestId, p_event:eventId || null, p_product:product?.id ?? null,
    p_ingredients:form.getAll('ingredient_name').map((name, index) => ({ name, cost:costs[index] })),
    p_quantity:Number(form.get('production_quantity')),
    p_cup_size:form.get('cup_size') || null,
    p_additional_cost:form.get('production_cost') || '0',
    p_advance:advance,
  }));
}
