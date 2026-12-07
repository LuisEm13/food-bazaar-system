import assert from 'node:assert/strict';
import { inventoryEstimates } from '../src/utils/inventoryEstimates.js';

const event = 'bazaar-fixture';
const bundled = { event_id:event, is_active:true, stock:7, price:100, adjusted_price:110, stock_value:'368.00',
  configuration:{bundle_prices:[{quantity:2,price:190}]}, adjusted_bundle_prices:[{quantity:2,price:185}] };
const regular = { event_id:event, is_active:true, stock:10, price:314, stock_value:'800.00' };
const archived = { ...regular, is_active:false, stock:5, stock_value:'500.00' };
assert.deepEqual(inventoryEstimates([bundled,regular,archived]),{
  regularSales:3910,bundleSales:3805,regularProfit:2742,bundleProfit:2637,
});

const repacked = { event_id:event, is_active:true, stock:3, price:25, stock_value:'80.00',
  serving_size:'5 pieces',loose_pieces:1,configuration:{bundle_prices:[{quantity:2,price:40}]} };
assert.deepEqual(inventoryEstimates([repacked]),{regularSales:75,bundleSales:65,regularProfit:0,bundleProfit:-10});
assert.deepEqual(inventoryEstimates([{ ...repacked,event_id:null,stock_value:'75.00' }]),inventoryEstimates([repacked]));
assert.deepEqual(inventoryEstimates([{ ...regular,stock_value:null }]),{
  regularSales:3140,bundleSales:3140,regularProfit:null,bundleProfit:null,
});
assert.deepEqual(inventoryEstimates([{ ...repacked,stock:0,stock_value:'5.00' }]),{
  regularSales:0,bundleSales:0,regularProfit:0,bundleProfit:0,
});
assert.equal(inventoryEstimates([{ ...repacked,stock:1,serving_size:'3 pieces',stock_value:'0.02' }]).regularProfit,24.98);
console.log('Passed: inventory estimates, adjusted prices, bundle leftovers, sellable cost rounding, losses, and missing costs.');
