import { useCallback, useState } from 'react';
import { Box, CircleAlert, Layers, Plus, Utensils } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { catalog, productCosts, saveProductPicture, storeProduct, storeProducedProduct } from '../services/productService';
import { adjustStock, listMovements, listPurchaseBatches, purchaseFrom, receivePurchase, withPersonalAdvance } from '../services/inventoryService';
import { listRecorders } from '../services/salesService';
import { Dialog } from '../components/ConfirmDialog';
import { ActiveNotice, DateRange, Details, EventSelect, Field, FormDialog, Header, Load, Panel, SearchField, Select, Status, Tabs } from '../components/Ui';
import CategoryManager from '../components/CategoryManager';
import DataTable from '../components/DataTable';
import StatCard from '../components/StatCard';
import PurchaseFields from '../components/PurchaseFields';
import ProductionFields from '../components/ProductionFields';
import { dateTime, inRange } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, indexBy, matches, sum } from '../utils/calculations';

const kinds = [['addition','Receive purchase batch'],['correction','Stock addition (count correction)'],['deduction','Stock deduction'],['waste','Damaged / wasted'],['carryover','Carryover from a closed bazaar']];
const historyKinds = [['opening','Initial stock'],['addition','Stock addition'],...kinds.slice(2),['sale','Items sold'],['restore','Void restoration'],['purchase_void','Purchase reversal']];

const productionCategories = ['food','dessert','desserts','drink','drinks'];
const drinkCategories = ['drink','drinks'];

function ProductNameCell({ product }) {
  return <div className="table-product">
    {product.image ? <img src={product.image} alt="" loading="lazy" /> : <Utensils size={19} />}
    <strong>{product.product_name}</strong>
  </div>;
}

function RecordedProductFields({ production, drinks, batch, price, product, readOnly }) {
  if (production) return <ProductionFields recorded drinks={drinks} previousBatch={batch} initialPrice={price} readOnly={readOnly} />;
  return <PurchaseFields mode="recorded" previousBatch={batch} initialPrice={price} initialCost={product?.cost_per_serving} initialServing={product?.serving_size} readOnly={readOnly} />;
}

export default function ProductsInventory() {
  const admin = useAuth().profile.role === 'admin';
  const { events, settings, active } = useBazaar();
  const stockEvents = events.filter((event) => ['upcoming','active'].includes(event.status));
  const notify = useToast();
  const [tab, setTab] = useState('Products');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [filter, setFilter] = useState({ event:'', kind:'', product:'' });
  const [dialog, setDialog] = useState(null);
  const [kind, setKind] = useState('addition');
  const loader = useCallback(async () => {
    const [menu, costs, movements, recorders, batches] = await Promise.all([catalog(), admin ? productCosts() : [], admin ? listMovements() : [], admin ? listRecorders() : [], admin ? listPurchaseBatches() : []]);
    const costMap = indexBy(costs);
    return { ...menu, recorders, movements, batches, products:menu.products.map((product) => ({ ...product, cost_per_serving:costMap.get(product.id)?.cost_per_serving })) };
  }, [admin]);
  const query = useData(loader);
  function saved(message) { notify(message); setDialog(null); query.reload(); }
  return <><Header title="Products & Inventory" subtitle="Manage the menu, serving prices, and stock movements.">{admin && (tab === 'Products' ? <button className="button primary" onClick={() => setDialog({ mode:'edit', requestId:crypto.randomUUID() })}><Plus size={17} /> Add product</button> : tab === 'Inventory' && <button className="button primary" disabled={!stockEvents.length} onClick={() => { setKind('addition'); setDialog({ mode:'stock', requestId:crypto.randomUUID() }); }}><Plus size={17} /> Adjust stock</button>)}</Header>
    {admin && <Tabs items={['Products','Inventory','Categories']} value={tab} onChange={setTab} />}
    {tab === 'Categories' ? <CategoryManager kind="product" onChanged={query.reload} /> : <Load query={query}>{(data) => {
      const products = data.products;
      const categories = data.categories.filter((item) => item.kind === 'product');
      const productMap = indexBy(products);
      const categoryName = (id) => categories.find((item) => item.id === id)?.name || 'Uncategorized';
      const visible = products.filter((product) => matches(search,product.product_name,product.description) && (!category || category === product.category_id)
        && (!status || (status === 'active' && product.is_active) || (status === 'archived' && !product.is_active) || (status === 'low' && product.is_active && product.stock > 0 && product.stock <= product.low_stock_threshold) || (status === 'out' && product.is_active && product.stock === 0)));
      const selected = productMap.get(dialog?.id);
      const productCategory = categories.find((item) => item.id === (dialog?.categoryId ?? selected?.category_id))?.name.trim().toLowerCase();
      const productionCategory = productionCategories.includes(productCategory);
      const produced = productionCategory && (!selected || dialog?.newProduction);
      const drinks = drinkCategories.includes(productCategory);
      const purchaseProduct = productMap.get(dialog?.productId ?? dialog?.id);
      const movementMap = indexBy(data.movements);
      const currentBatches = data.batches.filter((batch) => !batch.reversal_movement_id);
      const previousBatch = currentBatches.find((batch) => movementMap.get(batch.movement_id)?.product_id === purchaseProduct?.id);
      const selectedProduction = selected && currentBatches.find((batch) => batch.ingredients && (batch.unit === 'cups') === drinks && movementMap.get(batch.movement_id)?.product_id === selected.id);
      const selectedPurchase = selected && currentBatches.find((batch) => !batch.ingredients && movementMap.get(batch.movement_id)?.product_id === selected.id);
      const recordedBatch = productionCategory ? selectedProduction : selectedPurchase;
      const selectedBatch = data.batches.find((batch) => batch.id === dialog?.batchId);
      const editProduct = (id) => setDialog({ mode:'edit', id, requestId:crypto.randomUUID() });
      const low = products.filter((item) => item.is_active && item.stock > 0 && item.stock <= item.low_stock_threshold);
      const out = products.filter((item) => item.is_active && item.stock === 0);
      const byProduct = groupBy(data.movements,'product_id');
      const stockSummary = products.map((product) => {
        const history = byProduct.get(product.id) || [];
        const totalFor = (...types) => sum(history.filter((row) => types.includes(row.kind)),'quantity');
        return { ...product, initial:totalFor('opening'), added:totalFor('addition'), deducted:totalFor('deduction'), sold:totalFor('sale') - totalFor('restore'), waste:totalFor('waste') };
      });
      const history = data.movements.filter((row) => (!filter.event || filter.event === row.event_id) && (!filter.kind || filter.kind === row.kind) && (!filter.product || filter.product === row.product_id) && inRange(row.created_at,filter.from,filter.to));
      const productOptions = products.map((item) => [item.id,item.product_name]);
      const close = () => setDialog(null);
      function valuesFor(product) {
        return { product_name:product.product_name, category_id:product.category_id, description:product.description, serving_size:product.serving_size, price:product.price, cost_per_serving:product.cost_per_serving ?? null, low_stock_threshold:product.low_stock_threshold, is_active:product.is_active };
      }
      return <>
        {tab === 'Products' ? <><div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder="Search products" /><Select label="Category" options={categories.map((item) => [item.id,item.name])} empty="All categories" value={category} onChange={(event) => setCategory(event.target.value)} /><Select label="Status" empty="All products" options={[[ 'active','Active' ],['archived','Archived'],['low','Low stock'],['out','Out of stock']]} value={status} onChange={(event) => setStatus(event.target.value)} /></div>
        <DataTable rows={visible} empty="No matching products" columns={[
          { key:'product_name', label:'Product', render:(item) => <ProductNameCell product={item} /> },
          { key:'category', label:'Category', render:(item) => categoryName(item.category_id) }, { key:'serving_size', label:'Serving' },
          { key:'price', label:'Price', render:(item) => money(item.price) }, { key:'stock', label:'Stock', render:(item) => item.stock },
          { key:'status', label:'Status', render:(item) => <Status value={!item.is_active ? 'Archived' : !item.stock ? 'Out of stock' : item.stock <= item.low_stock_threshold ? 'Low stock' : 'Active'} /> },
          { key:'action', label:'Actions', render:(item) => <div className="table-actions"><button className="text-button" onClick={() => setDialog({ mode:'view', id:item.id })}>View</button>{admin && <button className="text-button" onClick={() => editProduct(item.id)}>Edit</button>}</div> },
        ]} /></> : <>
          <ActiveNotice event={active} /><div className="stat-grid"><StatCard label="Servings in stock" value={number(sum(products,'stock'))} icon={Layers} /><StatCard label="Low stock products" value={number(low.length)} icon={CircleAlert} /><StatCard label="Out of stock products" value={number(out.length)} icon={Box} tone="red" /></div>
          {(low.length > 0 || out.length > 0) && <Panel title="Stock alerts"><div className="wrap actions">{[...out,...low].map((item) => <button className="button secondary" key={item.id} onClick={() => setDialog({ mode:'view', id:item.id })}>{item.product_name} · {item.stock} left</button>)}</div></Panel>}
          <Panel title="Stock overview"><DataTable rows={stockSummary} columns={[
            { key:'product_name',label:'Product',render:(item) => <ProductNameCell product={item} /> },{ key:'initial',label:'Initial stock' },{ key:'added',label:'Added' },{ key:'deducted',label:'Manual deductions' },{ key:'sold',label:'Items sold' },{ key:'waste',label:'Damaged / wasted' },{ key:'stock',label:'Remaining stock' },
            { key:'actions',label:'Actions',render:(item) => <div className="table-actions"><button className="text-button" onClick={() => setDialog({ mode:'view', id:item.id })}>View</button><button className="text-button" onClick={() => editProduct(item.id)}>Edit</button><button className="text-button" onClick={() => setDialog({ mode:'picture', id:item.id })}>{item.image ? 'Change picture' : 'Upload picture'}</button></div> },
          ]} /></Panel>
          <Panel title="Purchase batches"><DataTable rows={data.batches} empty="No purchase batches recorded" columns={[
            { key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },
            { key:'product',label:'Product',render:(row) => productMap.get(movementMap.get(row.movement_id)?.product_id)?.product_name || '—' },
            { key:'packs',label:'Packs',render:(row) => row.ingredients ? '—' : row.packs },
            { key:'units',label:'Units received',render:(row) => `${number(row.packs * row.units_per_pack)} ${row.unit}` },
            { key:'servings',label:'Servings' },
            { key:'purchase_cost',label:'Purchase cost',render:(row) => money(row.purchase_cost) },
            { key:'production_cost',label:'Additional costs',render:(row) => money(row.production_cost) },
            { key:'ingredients',label:'Ingredients',render:(row) => row.ingredients?.map((item) => `${item.name} (${money(item.cost)})`).join(', ') || '—' },
            { key:'unit_cost',label:'Batch cost per serving',render:(row) => money((Number(row.purchase_cost) + Number(row.production_cost))/row.servings) },
            { key:'status',label:'Status',render:(row) => <Status value={row.reversal_movement_id ? 'Voided' : 'Recorded'} /> },
            { key:'action',label:'Actions',render:(row) => <button className="text-button" onClick={() => setDialog({ mode:'batch', batchId:row.id })}>View batch</button> },
          ]} /></Panel>
          <Panel title="Movement history"><div className="toolbar"><Select label="Product" options={productOptions} empty="All products" value={filter.product} onChange={(event) => setFilter({ ...filter, product:event.target.value })} /><EventSelect events={events} value={filter.event} onChange={(event) => setFilter({ ...filter, event:event.target.value })} /><Select label="Movement" options={historyKinds} empty="All movements" value={filter.kind} onChange={(event) => setFilter({ ...filter, kind:event.target.value })} /><DateRange filters={filter} setFilters={setFilter} /></div>
            <DataTable rows={history} columns={[
              { key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },{ key:'product',label:'Product',render:(row) => productMap.get(row.product_id)?.product_name },
              { key:'kind',label:'Movement',render:(row) => historyKinds.find(([id]) => id === row.kind)?.[1] },{ key:'quantity',label:'Quantity' },{ key:'delta',label:'Stock change' },{ key:'stock_after',label:'Stock after' },{ key:'reason',label:'Reason' },
              { key:'event_id',label:'Bazaar',render:(row) => events.find((event) => event.id === row.event_id)?.name || 'Opening stock' },{ key:'from_event_id',label:'Carried from',render:(row) => events.find((event) => event.id === row.from_event_id)?.name || '—' },
              { key:'recorded_by',label:'Recorded by',render:(row) => data.recorders.find((person) => person.id === row.recorded_by)?.display_name || '—' },
            ]} /></Panel>
        </>}
        {dialog?.mode === 'batch' && selectedBatch && <Dialog title="Inventory Batch" onClose={close}>
          <p className="muted">{dateTime(selectedBatch.created_at)}</p>
          <div className="form-grid"><RecordedProductFields production={Boolean(selectedBatch.ingredients)} drinks={selectedBatch.unit === 'cups'} batch={selectedBatch} price={selectedBatch.selling_price} readOnly /></div>
        </Dialog>}
        {dialog?.mode === 'picture' && selected && <FormDialog title={selected.image ? 'Change Product Picture' : 'Upload Product Picture'} submit="Save picture" onClose={close} onSubmit={async (form) => {
          const file = form.get('image');
          if (!file?.size) throw new Error('Choose a product picture.');
          await saveProductPicture(selected.id, file);
          saved('Product picture saved.');
        }}>
          <p className="full">{selected.product_name}</p>
          {selected.image && <div className="full"><img className="detail-image" src={selected.image} alt={selected.product_name} /></div>}
          <Field label="Product picture" full><input type="file" name="image" accept="image/png,image/jpeg,image/webp" required /><small className="muted">JPG, PNG, or WebP up to 5 MB.</small></Field>
        </FormDialog>}
        {dialog?.mode === 'view' && selected && <Dialog title="View Product" onClose={close}>
          {selected.image && <img className="detail-image" src={selected.image} alt={selected.product_name} />}
          <div className="form-grid product-entry-form">
            <Field label="Product Name"><input className="product-entry-main" readOnly value={selected.product_name} /></Field>
            <Field label="Category"><input className="product-entry-main" readOnly value={categoryName(selected.category_id)} /></Field>
            <RecordedProductFields production={productionCategory} drinks={drinks} batch={recordedBatch} price={selected.price} product={selected} readOnly />
            <div className="full"><Details entries={[[ 'Serving',selected.serving_size ],['Current stock',selected.stock],['Low-stock threshold',selected.low_stock_threshold],['Status',selected.is_active ? 'Active' : 'Archived']]} /></div>
          </div>
          {admin && <div className="form-actions wrap">{stockEvents.length > 0 && <button className="button secondary" onClick={() => { setKind('addition'); setDialog({ mode:'stock', id:selected.id, requestId:crypto.randomUUID() }); }}>Adjust stock</button>}<button className="button secondary" onClick={() => setDialog({ mode:'archive', id:selected.id })}>{selected.is_active ? 'Archive product' : 'Restore product'}</button><button className="button secondary" onClick={() => setDialog({ mode:'picture', id:selected.id })}>{selected.image ? 'Change picture' : 'Upload picture'}</button><button className="button primary" onClick={() => editProduct(selected.id)}>Edit product</button></div>}
        </Dialog>}
        {dialog?.mode === 'edit' && <FormDialog title={selected ? 'Edit Product' : 'Add Product'} formClassName="product-entry-form" onClose={close} onSubmit={async (form) => {
          const values = { product_name:String(form.get('product_name')).trim(), category_id:form.get('category') || null, description:selected?.description ?? '', price:form.get('price'), low_stock_threshold:form.get('threshold') ?? settings?.default_threshold ?? 5, is_active:!selected || form.get('active') === 'true' };
          await withPersonalAdvance(form, (advance) => {
            const event = form.has('purchase_event') ? form.get('purchase_event') || null : active?.id ?? null;
            if (produced) return storeProducedProduct(values, dialog.requestId, event, form, selected, advance);
            const batch = selected ? null : { ...purchaseFrom(form), unit:'pieces', method:'Cash', event, advance };
            const servingSize = batch ? `${batch.units_per_serving} ${batch.unit}` : String(form.get('serving') ?? selected?.serving_size ?? '').trim();
            return storeProduct({ ...values, serving_size:servingSize }, selected, dialog.requestId, batch, form.get('image'));
          });
          saved(selected ? produced ? 'Product updated and new production batch recorded.' : 'Product updated.' : 'Product and opening purchase recorded.');
        }}><Field label="Product Name"><input className="product-entry-main" name="product_name" autoComplete="off" defaultValue={selected?.product_name} required maxLength={160} /></Field>
          <Select className="product-entry-main" name="category" label="Category" value={dialog.categoryId ?? selected?.category_id ?? ''} onChange={(event) => setDialog({ ...dialog, categoryId:event.target.value })} empty="Uncategorized" options={categories.filter((item) => item.active || item.id === selected?.category_id).map((item) => [item.id,item.name])} />
          {produced ? <ProductionFields key={drinks ? 'cups' : 'servings'} drinks={drinks} previousBatch={selectedProduction} initialPrice={selected?.price} events={stockEvents} eventId={active?.id} showEvent={Boolean(selected)} requiresEvent={Boolean(selected?.stock)} />
            : selected ? <RecordedProductFields key={productCategory || 'uncategorized'} production={productionCategory} drinks={drinks} batch={recordedBatch} price={selected.price} product={selected} />
              : <PurchaseFields mode="opening" events={stockEvents} eventId={active?.id} />}
          {selected && productionCategory && <div className="actions wrap full">
            <button className="button secondary" type="button" aria-pressed={Boolean(dialog.newProduction)} onClick={() => setDialog({ ...dialog, newProduction:!dialog.newProduction })}>{produced ? 'Cancel new batch' : 'Record new production batch'}</button>
            <span className="muted">{produced ? 'Saving adds the new yield and records its costs.' : 'Ingredient costs and yield come from the last recorded batch.'}</span>
          </div>}
          {selected && <>
            <Field label="Low-stock threshold"><input name="threshold" type="number" min="0" step="1" defaultValue={selected.low_stock_threshold ?? settings?.default_threshold ?? 5} required /></Field>
            <Select name="active" label="Visibility" defaultValue={String(selected.is_active)} options={[[ 'true','Active' ],['false','Archived']]} />
          </>}
          {!selected && <Field label="Upload Product Picture (optional)" full><input type="file" name="image" accept="image/png,image/jpeg,image/webp" /><small className="muted">JPG, PNG, or WebP up to 5 MB.</small></Field>}
        </FormDialog>}
        {dialog?.mode === 'archive' && selected && <FormDialog title={selected.is_active ? 'Archive product' : 'Restore product'} submit="Confirm" onClose={close} onSubmit={async () => { await storeProduct({ ...valuesFor(selected), is_active:!selected.is_active }, selected); saved(selected.is_active ? 'Product archived.' : 'Product restored.'); }}><p className="full">{selected.product_name} will {selected.is_active ? 'be hidden from the order menu. Stock and historical transactions will be retained.' : 'return to the order menu.'}</p></FormDialog>}
        {dialog?.mode === 'stock' && <FormDialog title="Adjust inventory" onClose={close} onSubmit={async (form) => {
          if (kind === 'addition') {
            await withPersonalAdvance(form, (advance) => receivePurchase(dialog.requestId, form.get('product'), { ...purchaseFrom(form), advance }));
            saved('Inventory purchase recorded.');
            return;
          }
          await adjustStock({ p_product:form.get('product'), p_event:form.get('event'), p_kind:kind === 'correction' ? 'addition' : kind, p_quantity:Number(form.get('quantity')), p_reason:form.get('reason'), p_from_event:form.get('source') || null });
          saved('Inventory movement recorded.');
        }}><Select label="Product" name="product" required empty="Choose a product" options={productOptions} value={purchaseProduct?.id || ''} onChange={(event) => setDialog({ ...dialog, productId:event.target.value })} /><Select label="Adjustment type" options={kinds} value={kind} onChange={(event) => setKind(event.target.value)} />
          {kind === 'addition' ? <PurchaseFields key={purchaseProduct?.id || 'empty'} events={stockEvents} eventId={active?.id} initialPrice={purchaseProduct?.price} existingStock={purchaseProduct?.stock} previousBatch={previousBatch} /> : <>
          <EventSelect events={stockEvents} empty="Choose bazaar" name="event" defaultValue={active?.id || ''} required />
          <Field label="Quantity (servings)"><input type="number" min="1" step="1" name="quantity" required /></Field>
          {kind === 'carryover' && <Select label="Source bazaar" empty="Choose a completed bazaar" name="source" required options={events.filter((event) => event.status === 'completed').map((event) => [event.id,event.name])} />}
          <Field label="Reason" full><textarea name="reason" required maxLength={500} /></Field>
          </>}
        </FormDialog>}
      </>;
    }}</Load>}
  </>;
}
