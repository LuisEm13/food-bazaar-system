export const maxBundleOptions = 12;
export const maxBundleQuantity = 1000;
export const maxBundlePrice = 999999999999.99;

export const reusableBundles = (product) => product?.configuration?.bundle_prices ?? [];
export const bundlePrices = (product) => product?.adjusted_bundle_prices ?? reusableBundles(product);

export function normalizeBundlePrices(rows) {
  if (rows.length > maxBundleOptions) throw new Error('Choose up to 12 bundle prices.');
  const quantities = new Set();
  return rows.map((row) => {
    const quantity = Number(row.quantity);
    const price = Number(row.price);
    if (!Number.isInteger(quantity) || quantity < 2 || quantity > maxBundleQuantity) {
      throw new Error('Bundle quantities must be whole numbers from 2 to 1,000.');
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(row.price)) || price <= 0 || price > maxBundlePrice) {
      throw new Error('Enter a positive bundle price with up to two decimal places.');
    }
    if (quantities.has(quantity)) throw new Error('Each bundle quantity must be unique.');
    quantities.add(quantity);
    return { quantity, price };
  }).sort((a,b) => a.quantity - b.quantity);
}

export function readBundlePrices(form, prefix = 'bundle') {
  if (!form.has(`${prefix}_enabled`)) return [];
  const prices = form.getAll(`${prefix}_price`);
  const quantities = form.getAll(`${prefix}_quantity`);
  if (!quantities.length) throw new Error('Add at least one bundle price or turn off bundle pricing.');
  return normalizeBundlePrices(quantities.map((quantity,index) => ({ quantity, price:prices[index] })));
}

export function productPricing(product) {
  return { regular:Number(product?.adjusted_price ?? product?.price ?? 0), bundles:bundlePrices(product) };
}

export function samePricing(a,b) {
  return a.regular === b.regular && a.bundles.length === b.bundles.length && a.bundles.every((rule,index) =>
    Number(rule.quantity) === Number(b.bundles[index].quantity) && Number(rule.price) === Number(b.bundles[index].price));
}

export function quotePricing(quantity, { regular, bundles }) {
  const regularCents = BigInt(Math.round(regular * 100));
  const rules = bundles.map((rule) => ({ ...rule, cents:BigInt(Math.round(rule.price * 100)) }))
    .filter((rule) => rule.quantity <= quantity && rule.cents < regularCents * BigInt(rule.quantity));
  const baseline = BigInt(quantity) * regularCents;
  const counts = rules.map(() => 0);
  let subtotal = baseline;
  let regularUnits = quantity;
  if (rules.length === 1) {
    counts[0] = Math.floor(quantity / rules[0].quantity);
    regularUnits %= rules[0].quantity;
    subtotal = BigInt(counts[0]) * rules[0].cents + BigInt(regularUnits) * regularCents;
  } else if (rules.length > 1) {
    const anchor = rules.reduce((best,rule,index) => rule.cents * BigInt(rules[best].quantity)
      < rules[best].cents * BigInt(rule.quantity) ? index : best,0);
    const period = rules[anchor].quantity;
    const dependency = rules.at(-1).quantity;
    const prices = [0n];
    const choices = [-1];
    let run = 0;
    let remaining = quantity;
    for (let units = 1; units <= quantity; units += 1) {
      let best = prices[units - 1] + regularCents;
      let chosen = -1;
      for (const [index,rule] of rules.entries()) {
        if (rule.quantity > units) break;
        const candidate = prices[units - rule.quantity] + rule.cents;
        if (candidate < best) { best = candidate; chosen = index; }
      }
      prices.push(best);
      choices.push(chosen);
      if (units >= period && best === prices[units - period] + rules[anchor].cents) run += 1;
      else run = 0;
      // Once every recurrence dependency repeats, the same price increment repeats indefinitely.
      if (run >= dependency && (quantity - units) % period === 0) {
        counts[anchor] = Math.floor((quantity - units) / period);
        remaining = quantity - counts[anchor] * period;
        break;
      }
    }
    subtotal = prices[remaining] + BigInt(counts[anchor]) * rules[anchor].cents;
    regularUnits = 0;
    while (remaining > 0) {
      const index = choices[remaining];
      if (index === -1) { regularUnits += 1; remaining -= 1; }
      else { counts[index] += 1; remaining -= rules[index].quantity; }
    }
  }
  return {
    regular_price:regular, regular_units:regularUnits, subtotal:Number(subtotal)/100, savings:Number(baseline-subtotal)/100,
    bundles:rules.flatMap(({ quantity:units,price },index) => counts[index] ? [{ quantity:units,price,count:counts[index] }] : []),
  };
}
