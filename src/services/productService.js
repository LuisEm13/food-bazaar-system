import { rows, rpc, signedImage, withImages } from './api';
const productFields = 'id:id::text,product_name,price,stock,created_at,category_id,description,image_path,serving_size,low_stock_threshold,is_active,updated_at';
export const listCategories = () => rows('categories');
export async function listProducts() {
  const products = await rows('products', productFields);
  return Promise.all(products.map(async (product) => ({
    ...product,
    image: await signedImage('bazaar-product-images', product.image_path).catch(() => null)
  })));
}
export async function catalog() {
  const [products, categories] = await Promise.all([listProducts(), listCategories()]);
  return { products, categories };
}
export const productCosts = () => rpc('bazaar_product_costs');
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
