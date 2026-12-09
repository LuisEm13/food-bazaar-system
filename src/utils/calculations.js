export const cents = (amount) => Math.round(Number(amount ?? 0) * 100);
export const amount = (value) => value / 100;
export const sumMoney = (list, field) => amount(list.reduce((total, item) => total + cents(typeof field === 'function' ? field(item) : item[field]), 0));
export const sum = (list, field) => list.reduce((total, item) => total + Number(item[field] ?? 0), 0);
export const indexBy = (list, key = 'id') => new Map(list.map((item) => [String(item[key]), item]));
export const groupBy = (list, key) => {
  const groups = new Map();
  for (const item of list) {
    const id = typeof key === 'function' ? key(item) : item[key];
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
};
export const humanize = (text) => String(text ?? '').replaceAll('_', ' ');
export const orderDigits = (sale) => String(sale.order_no).padStart(5, '0');
export const orderNumber = (sale) => sale ? 'KKC-' + orderDigits(sale) : '?';
export const productNames = (sale) => (sale.sale_items || []).map((item) => item.product_name + ' × ' + item.quantity).join(', ');
export function matches(term, ...values) {
  const prefix = term.trim().toLowerCase();
  return !prefix || values.some((value) => String(value ?? '').trimStart().toLowerCase().startsWith(prefix));
}
export const normalizedName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
export function existingLineupProduct(products, templateId, name) {
  return (templateId ? products.find((product) => product.template_id === templateId) : undefined)
    ?? (name?.trim() ? products.find((product) => normalizedName(product.product_name) === normalizedName(name)) : undefined);
}
export const validSales = (sales) => sales.filter((sale) => !sale.voided_at);
export const paymentLabels = [['paid','Paid'],['partial','Partially paid'],['unpaid','Unpaid'],['voided','Voided']];
export const labelFor = (status) => paymentLabels.find(([id]) => status === id)?.[1] || status;
export const methods = ['Cash', 'GCash'];
