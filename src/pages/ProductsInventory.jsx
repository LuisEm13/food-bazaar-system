import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Archive, Box, ChartNoAxesColumnIncreasing, CircleAlert, Eye, Layers, Pencil, Plus, RotateCcw, Tag, Trash2, Utensils } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar, useBazaarScope } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { clearDraft, draftKeyFor, readDraft, useDraftKey, writeDraft } from '../hooks/useDraft';
import { useToast } from '../hooks/useToast';
import { batchReference, catalog, closingValues, deleteProduct, inventoryValues, listTemplates, productCosts, saveProductPicture, sellingPrice, storeProduct, storeProducedProduct, transferInventory } from '../services/productService';
import { previousLineup } from '../services/bazaarService';
import { adjustStock, listMovements, listPurchaseBatches, purchaseFrom, purchaseFundingFrom, withPersonalAdvance } from '../services/inventoryService';
import { listRecorders } from '../services/salesService';
import { Dialog } from '../components/ConfirmDialog';
import { BazaarSelect, DateRange, Details, EventSelect, Field, FormDialog, Header, Load, Panel, SearchField, Select, Status, Tabs } from '../components/Ui';
import { ImportProductsDialog, ProductMasterList } from '../components/ProductSetup';
import DataTable from '../components/DataTable';
import RowActions from '../components/RowActions';
import StatCard from '../components/StatCard';
import PurchaseFields from '../components/PurchaseFields';
import ProductionFields from '../components/ProductionFields';
import StockAdditionDialog from '../components/StockAdditionDialog';
import PurchaseFundingFields from '../components/PurchaseFundingFields';
import ProductPerformance from '../components/ProductPerformance';
import SellingPriceDialog from '../components/SellingPriceDialog';
import { BundlePriceList } from '../components/BundlePrices';
import { bundlePrices, readBundlePrices, reusableBundles } from '../utils/bundlePricing';
import { inventoryEstimates } from '../utils/inventoryEstimates';
import { maxServingStock, piecesPerServing, resizePieceServing, weightedServingCost } from '../utils/pieceServing';
import { dateTime, inRange } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { existingLineupProduct, groupBy, indexBy, matches, sum } from '../utils/calculations';

const kinds = [['addition','Add stock'],['correction','Stock addition (count correction)'],['deduction','Stock deduction'],['waste','Damaged / wasted'],['donation','Donation'],['carryover','Legacy carryover']];
const historyKinds = [['opening','Initial stock'],['addition','Stock addition'],...kinds.slice(2),['sale','Items sold'],['restore','Void restoration'],['purchase_void','Purchase reversal'],['transfer_in','Transfer received'],['transfer_out','Transfer sent'],['serving_resize','Serving resize']];

const productionCategories = ['food','dessert','desserts','drink','drinks'];
const drinkCategories = ['drink','drinks'];
const tusokCategory = 'tusok-tusok';
const isIngredientServing = (product) => product?.configuration?.unit === 'servings' && product.configuration.units_per_pack == null;
const costingStockMessage = 'Use up the remaining servings and loose pieces before changing the costing method.';

function EstimatedProfitCard({ label, value, detail }) {
  const tone = value > 0 ? 'positive' : value < 0 ? 'negative' : undefined;
  return <StatCard label={label} value={value == null ? 'Incomplete' : money(value)} icon={ChartNoAxesColumnIncreasing}
    valueTone={tone} detail={detail} />;
}

function ProductNameCell({ product }) {
  return <div className="table-product">
    {product.image ? <img src={product.image} alt="" loading="lazy" /> : <Utensils size={19} />}
    <strong>{product.product_name}</strong>
  </div>;
}

function RecordedProductFields({ production, drinks, batch, referenceBatch, price, product, readOnly, bundles, editServing }) {
  const unitCost = weightedServingCost(product);
  if (production) return <ProductionFields recorded drinks={drinks} previousBatch={batch} initialPrice={price} readOnly={readOnly}
    referenceBatch={referenceBatch} bundles={bundles} initialCost={unitCost} existingStock={product?.stock} />;
  return <PurchaseFields mode="recorded" previousBatch={batch} initialPrice={price} initialCost={unitCost} initialServing={product?.serving_size}
    readOnly={readOnly} bundles={bundles} existingStock={product?.stock} servingProduct={editServing ? product : undefined} />;
}

export default function ProductsInventory() {
  useLanguage();
  const admin = useAuth().profile.role === 'admin';
  const { eventsQuery, selected } = useBazaar();
  const [selectedId, setSelectedId] = useBazaarScope('shared');
  const [tab, setTab] = useState('Event Inventory');
  const selectedEvent = selectedId === 'shared' && tab !== 'Product Performance' ? undefined : selected;
  return <InventoryPage key={selectedId ?? 'unselected'} admin={admin} selectedEvent={selectedEvent}
    selectedId={selectedId} setSelectedId={setSelectedId} tab={tab} setTab={setTab} eventsQuery={eventsQuery} />;
}

function InventoryPage({ admin, selectedEvent, selectedId, setSelectedId, tab, setTab, eventsQuery }) {
  const { events, settings } = useBazaar();
  const userId = useAuth().user.id;
  const selectedDate = selectedEvent?.event_date;
  const isolated = Boolean(selectedEvent?.inventory_isolated);
  const closed = selectedEvent?.status === 'completed' || selectedEvent?.status === 'cancelled';
  const canAdjustPrice = admin && isolated && selectedEvent?.status === 'active';
  const stockEvents = events.filter((event) => ['upcoming','active'].includes(event.status) && (isolated ? event.id === selectedId : !event.inventory_isolated));
  const notify = useToast();
  const [showHistory,setShowHistory] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [filter, setFilter] = useState({ event:'', kind:'', product:'' });
  const [dialog, setDialog] = useState(null);
  const newProductDraft = useDraftKey('add-product','',selectedId);
  const editProductDraft = useDraftKey('edit-product',dialog?.id,selectedId);
  const productDraft = dialog?.id ? editProductDraft : newProductDraft;
  function openProduct(id, key) {
    setDialog({ ...readDraft(key,'product-options'),mode:'edit',id,
      requestId:readDraft(key,'$request') ?? crypto.randomUUID() });
  }
  function updateProductEditor(next) {
    const { source,sourceId,categoryId,hasIngredients,draftName,newProduction } = next;
    writeDraft(productDraft,'product-options',{ source,sourceId,categoryId,hasIngredients,draftName,newProduction },
      !source && !dialog?.id);
    setDialog(next);
  }
  const [kind, setKind] = useState('addition');
  const loader = useCallback(async (signal) => {
    if (tab !== 'Event Inventory' || selectedId == null) return null;
    const inventoryEvent = {id:selectedId,inventory_isolated:isolated};
    const scope = { signal, filter:(query) => selectedId === 'shared' ? query.is('event_id',null) : query.eq('event_id',selectedId) };
    // Open isolated inventories need the prior stock records for the transfer dialog.
    const transferSources = admin && isolated && !closed;
    const [menu, costs, movements, recorders, batches, stockValues, historicalValues, templates, prior] = await Promise.all([
      catalog({event:transferSources ? undefined : inventoryEvent,signal,pictures:(product) => isolated ? product.event_id === selectedId : product.event_id == null}),
      admin ? productCosts() : [], admin ? listMovements(scope) : [], admin ? listRecorders() : [],
      admin ? listPurchaseBatches({funding:true,event:selectedId === 'shared' ? null : selectedId,signal}) : [],
      admin ? inventoryValues() : [], admin && closed && isolated ? closingValues(selectedId) : [],
      admin && isolated && !closed ? listTemplates() : [], admin && isolated && !closed ? previousLineup(events,selectedDate) : null,
    ]);
    const costMap = indexBy(costs);
    const valueMap = indexBy(stockValues);
    const closingMap = indexBy(historicalValues);
    return { ...menu, recorders, movements, batches, templates, prior, products:menu.products.map((product) => ({
      ...product, cost_per_serving:costMap.get(product.id)?.cost_per_serving, stock_value:valueMap.get(product.id)?.stock_value,
      closing_value:closingMap.get(product.id)?.stock_value,
    })) };
  }, [admin,closed,isolated,selectedId,events,selectedDate,tab]);
  const query = useData(loader,tab !== 'Event Inventory' || selectedId == null ? '' : admin ? 'catalog inventory templates finance' : 'catalog',
    {abortable:true,scope:JSON.stringify([selectedId,tab,admin,closed,isolated])});
  function saved(message) { notify(message); setDialog(null); query.reload(); }
  function addStock(id) { setTab('Event Inventory'); setDialog({mode:'restock',id,requestId:crypto.randomUUID()}); }
  return <><Header title={t("Products & Inventory")} subtitle={t("Manage each bazaar lineup and its stock.")}>
    {admin && selectedId != null && !closed && tab === 'Event Inventory' && <button className="button primary" onClick={() => openProduct(undefined,newProductDraft)}><Plus size={17} />{t(" Add product")}</button>}
  </Header>
    <div className="toolbar card-toolbar"><BazaarSelect value={tab === 'Product Performance' ? selectedEvent?.id ?? null : selectedId}
      onChange={setSelectedId} modes={tab === 'Product Performance' ? [] : [[ 'shared','Shared inventory' ]]} /></div>
    {admin && <Tabs items={['Event Inventory','Product Master List','Product Performance']} value={tab} onChange={(value) => { setTab(value); setDialog(null); }} />}
    {tab === 'Product Performance' ? <Load query={eventsQuery}>{() => <ProductPerformance event={selectedEvent} />}</Load> :
      tab === 'Product Master List' ? <ProductMasterList event={selectedEvent} notify={notify} onImported={query.reload} onRestock={addStock} /> :
      selectedId == null ? <Load query={eventsQuery}>{() => <p className="muted">{t("Choose a bazaar to view its inventory.")}</p>}</Load> : <Load query={query}>{(data) => {
      const products = data.products.filter((product) => isolated ? product.event_id === selectedId : product.event_id == null).map((product) => ({
        ...product, stock:closed && isolated ? product.closing_stock ?? product.stock : product.stock,
        loose_pieces:closed && isolated ? product.closing_loose_pieces ?? 0 : product.loose_pieces,
        cost_per_serving:closed && isolated && product.closing_stock > 0 ? weightedServingCost({ ...product,
          stock:product.closing_stock,stock_value:product.closing_value,loose_pieces:product.closing_loose_pieces }) : product.cost_per_serving,
        stock_value:closed && isolated ? product.closing_value : product.stock_value,
      }));
      const eventMovements = data.movements.filter((row) => selectedEvent ? row.event_id === selectedId : row.event_id == null);
      const categories = data.categories.filter((item) => item.kind === 'product');
      const productMap = indexBy(products);
      const categoryName = (id) => categories.find((item) => item.id === id)?.name || 'Uncategorized';
      const visible = products.filter((product) => matches(search,product.product_name,product.description) && (!category || category === product.category_id)
        && (!status || (status === 'active' && product.is_active) || (status === 'archived' && !product.is_active) || (status === 'low' && product.is_active && product.stock > 0 && product.stock <= product.low_stock_threshold) || (status === 'out' && product.is_active && product.stock === 0)));
      const selected = productMap.get(dialog?.id);
      const sourceProduct = dialog?.source === 'previous' ? data.prior?.products.find((item) => item.id === dialog.sourceId)
        : dialog?.source === 'master' ? data.templates.find((item) => item.id === dialog.sourceId && !item.archived) : null;
      const templateId = sourceProduct?.template_id || (dialog?.source === 'master' ? sourceProduct?.id : null);
      const existing = dialog?.mode === 'edit' && !selected
        ? existingLineupProduct(products,templateId,dialog.draftName ?? sourceProduct?.product_name) : null;
      const productCategory = categories.find((item) => item.id === (dialog?.categoryId ?? selected?.category_id ?? sourceProduct?.category_id))?.name.trim().toLowerCase();
      const tusok = productCategory === tusokCategory;
      const savedIngredients = isIngredientServing(selected ?? sourceProduct);
      const hasIngredients = dialog?.hasIngredients ?? savedIngredients;
      const productionForm = productionCategories.includes(productCategory) || (tusok && hasIngredients);
      const changesCosting = Boolean(selected && tusok && hasIngredients !== savedIngredients);
      const blockedCostingChange = changesCosting && (selected.stock > 0 || selected.loose_pieces > 0);
      const produced = productionForm && (!selected || dialog?.newProduction || changesCosting);
      const packBatch = !productionForm && (!selected || changesCosting);
      const drinks = drinkCategories.includes(productCategory);
      const purchaseReference = batchReference(selected ?? sourceProduct);
      const purchaseProduct = productMap.get(dialog?.productId ?? dialog?.id);
      const movementMap = indexBy(data.movements);
      const currentBatches = data.batches.filter((batch) => !batch.reversal_movement_id);
      const previousBatch = currentBatches.find((batch) => movementMap.get(batch.movement_id)?.product_id === purchaseProduct?.id);
      const selectedProduction = selected && currentBatches.find((batch) => batch.ingredients && (batch.unit === 'cups') === drinks && movementMap.get(batch.movement_id)?.product_id === selected.id);
      const selectedPurchase = selected && currentBatches.find((batch) => !batch.ingredients && batch.prior_loose_pieces == null
        && movementMap.get(batch.movement_id)?.product_id === selected.id);
      const selectedPieceSize = piecesPerServing(selected);
      const recordedProduction = productionForm && (tusok || (selectedPieceSize == null && !selectedPurchase));
      const recordedBatch = recordedProduction ? selectedProduction : selectedPurchase;
      const packReference = tusok ? selectedPurchase ?? (purchaseReference?.unit === 'pieces' ? purchaseReference : undefined) : purchaseReference;
      const editServing = data.servingAdjustmentsAvailable && (selectedPieceSize != null
        || (selected?.configuration?.unit ?? recordedBatch?.unit ?? 'pieces') === 'pieces');
      const editBundles = data.bundlePricingAvailable ? reusableBundles(selected ?? sourceProduct) : undefined;
      const estimate = inventoryEstimates(products);
      const showBundleSales = admin || products.some((item) => item.is_active && bundlePrices(item).length);
      const selectedBatch = data.batches.find((batch) => batch.id === dialog?.batchId);
      const editProduct = (id) => openProduct(id,draftKeyFor(userId,selectedId,'edit-product',id));
      const low = products.filter((item) => item.is_active && item.stock > 0 && item.stock <= item.low_stock_threshold);
      const out = products.filter((item) => item.is_active && item.stock === 0);
      const byProduct = groupBy(eventMovements,'product_id');
      const stockSummary = products.map((product) => {
        const history = byProduct.get(product.id) || [];
        const totalFor = (...types) => sum(history.filter((row) => types.includes(row.kind)),'quantity');
        return { ...product, initial:totalFor('opening'), added:totalFor('addition'), deducted:totalFor('deduction'), sold:totalFor('sale') - totalFor('restore'), waste:totalFor('waste') };
      });
      const history = eventMovements.filter((row) => (!filter.kind || filter.kind === row.kind) && (!filter.product || filter.product === row.product_id) && inRange(row.created_at,filter.from,filter.to));
      const eventMovementIds = new Set(eventMovements.map((movement) => movement.id));
      const eventBatches = data.batches.filter((row) => eventMovementIds.has(row.movement_id));
      const validBatches = eventBatches.filter((row) => !row.reversal_movement_id);
      const fundingBatches = selected && dialog.mode === 'edit' && !produced && !packBatch && !closed
        ? validBatches.filter((batch) => movementMap.get(batch.movement_id)?.product_id === selected.id
          && batch.expense && !batch.expense.voided_at) : [];
      const stockById = indexBy(stockSummary);
      const incompleteValue = products.some((item) => item.stock > 0 && item.stock_value == null);
      const transferSources = isolated && !closed ? data.products.filter((item) => item.stock > 0 &&
        (item.event_id == null || events.some((event) => event.id === item.event_id && event.status === 'completed' && event.event_date < selectedEvent.event_date))) : [];
      const productOptions = products.map((item) => [item.id,item.product_name]);
      const close = () => setDialog(null);
      function valuesFor(product) {
        return { product_name:product.product_name, category_id:product.category_id, description:product.description, serving_size:product.serving_size, price:product.price, cost_per_serving:product.cost_per_serving ?? null, low_stock_threshold:product.low_stock_threshold, is_active:product.is_active };
      }
      return <>
        <Panel title={selectedEvent?.name ?? t("Shared inventory")}>
          {!isolated && <p className="muted">{closed ? t("Historical movements remain linked to this bazaar. Stock quantities shown are from the shared catalog.") : t("Shared stock can be explicitly transferred to a date-based bazaar.")}</p>}
          {canAdjustPrice && !data.priceAdjustmentsAvailable && <p className="notice">{t("Selling price adjustments will be available after the database update.")}</p>}
          {admin && isolated && !closed && <div className="actions wrap">
            <button className="button secondary" onClick={() => setDialog({ mode:'import' })}>{t("Import from Product Master List")}</button>
            <button className="button secondary" disabled={!data.prior} onClick={() => setDialog({ mode:'copy' })}>{t("Copy from Previous Bazaar")}</button>
            <button className="button secondary" disabled={!transferSources.length} onClick={() => setDialog({ mode:'transfer', requestId:crypto.randomUUID() })}>{t("Transfer inventory")}</button>
          </div>}
        </Panel>
        <div className="stat-grid">
          <StatCard label={t("Total products")} value={number(products.length)} icon={Utensils} />
          <StatCard label={t("Available inventory")} value={number(sum(products,'stock'))} icon={Layers} />
          {admin && <>
            <StatCard label={t("Total units sold")} value={number(sum(stockSummary,'sold'))} icon={Box} />
            <StatCard label={t("Total production cost")} value={money(sum(validBatches,'purchase_cost') + sum(validBatches,'production_cost'))} icon={Box} />
            <StatCard label={t("Remaining inventory value")} value={incompleteValue ? 'Incomplete' : money(sum(products,'stock_value'))} icon={Layers} />
          </>}
          <StatCard label={t("Low stock products")} value={number(low.length)} icon={CircleAlert} />
          <StatCard label={t("Out of stock products")} value={number(out.length)} icon={Box} tone="red" />
        </div>
        <section className="stat-grid inventory-estimates" aria-label={t('Inventory estimates')}>
          <StatCard label={showBundleSales ? 'Estimated revenue at regular prices' : 'Potential revenue'} value={money(estimate.regularSales)} icon={Box} />
          {admin && <EstimatedProfitCard label="Estimated profit at regular prices" value={estimate.regularProfit}
            detail="Potential profit if all remaining stock sells at regular prices." />}
          {showBundleSales && <StatCard label="Estimated revenue with bundles" value={money(estimate.bundleSales)} icon={Box} />}
          {admin && <EstimatedProfitCard label="Estimated profit with bundles" value={estimate.bundleProfit}
            detail="Potential profit if all remaining stock sells using bundle pricing." />}
        </section>
        <div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search products")} /><Select label={t("Category")} options={categories.map((item) => [item.id,item.name])} empty={t("All categories")} value={category} onChange={(event) => setCategory(event.target.value)} /><Select label="Status" empty={t("All products")} options={[[ 'active',t("Active") ],['archived',t("Archived")],['low',t("Low stock")],['out',t("Out of stock")]]} value={status} onChange={(event) => setStatus(event.target.value)} /></div>
        <DataTable rows={visible} empty={t("No matching products")} columns={[
          { key:'product_name', label:'Product', render:(item) => <ProductNameCell product={item} /> },
          { key:'category', label:'Category', render:(item) => categoryName(item.category_id) }, { key:'serving_size', label:'Serving' },
          { key:'price', label:'Selling price', render:(item) => <>{money(sellingPrice(item))}<BundlePriceList bundles={bundlePrices(item)} /></> },
          { key:'stock', label:'Stock', render:(item) => <>{item.stock}{item.loose_pieces > 0 && <small className="block muted">{t('{count} loose pieces',{count:number(item.loose_pieces)})}</small>}</> },
          { key:'status', label:'Status', render:(item) => <Status value={!item.is_active ? 'Archived' : !item.stock ? 'Out of stock' : item.stock <= item.low_stock_threshold ? 'Low stock' : 'Active'} /> },
          ...(admin ? [
            { key:'cost',label:'Cost per serving',render:(item) => item.cost_per_serving == null ? '—' : money(item.cost_per_serving) },
            { key:'sold',label:'Sold',render:(item) => stockById.get(item.id)?.sold ?? 0 },
            { key:'profit',label:'Potential profit per serving',render:(item) => item.cost_per_serving == null ? '—' : money(Number(sellingPrice(item)) - Number(item.cost_per_serving)) },
          ] : []),
          { key:'action', label:'Actions', render:(item) => <RowActions label={t('Actions for {product}',{product:item.product_name})} actions={[
            { label:'View',icon:Eye,onSelect:() => setDialog({ mode:'view', id:item.id }) },
            ...(admin && !closed ? [
              { label:'Edit',icon:Pencil,onSelect:() => editProduct(item.id) },
              { label:'Add stock',icon:Plus,onSelect:() => addStock(item.id) },
              ...(canAdjustPrice && data.priceAdjustmentsAvailable ? [
                { label:'Adjust Selling Price',icon:Tag,onSelect:() => setDialog({ mode:'price', id:item.id }) },
              ] : []),
              { label:item.is_active ? 'Deactivate product' : 'Restore product',icon:item.is_active ? Archive : RotateCcw,
                onSelect:() => setDialog({ mode:'archive', id:item.id }) },
              { label:'Delete',icon:Trash2,danger:true,onSelect:() => setDialog({ mode:'delete', id:item.id }) },
            ] : []),
          ]} /> },
        ]} />
        {admin && <div className="actions wrap"><button className="button secondary" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>{showHistory ? t("Hide stock history") : t("View stock history")}</button>{!closed && <button className="button secondary" disabled={!stockEvents.length || !products.length} onClick={() => { setKind('correction'); setDialog({ mode:'stock', requestId:crypto.randomUUID() }); }}>{t("Adjust stock")}</button>}</div>}
        {admin && showHistory && <>
          {(low.length > 0 || out.length > 0) && <Panel title={t("Stock alerts")}><div className="wrap actions">{[...out,...low].map((item) => <button className="button secondary" key={item.id} onClick={() => setDialog({ mode:'view', id:item.id })}>{item.product_name} · {item.stock}{t(" left")}</button>)}</div></Panel>}
          <Panel title={t("Stock overview")}><DataTable rows={stockSummary} columns={[
            { key:'product_name',label:'Product',render:(item) => <ProductNameCell product={item} /> },{ key:'initial',label:'Initial stock' },{ key:'added',label:'Added' },{ key:'deducted',label:'Manual deductions' },{ key:'sold',label:'Items sold' },{ key:'waste',label:'Damaged / wasted' },{ key:'stock',label:'Remaining stock' },
            { key:'actions',label:'Actions',render:(item) => <button className="text-button" onClick={() => setDialog({ mode:'view', id:item.id })}>{t("View")}</button> },
          ]} /></Panel>
          <Panel title={t("Purchase batches")}><DataTable rows={eventBatches} empty={t("No purchase batches recorded")} columns={[
            { key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },
            { key:'product',label:'Product',render:(row) => productMap.get(movementMap.get(row.movement_id)?.product_id)?.product_name || '—' },
            { key:'packs',label:'Packs',render:(row) => row.ingredients ? '—' : row.packs },
            { key:'units',label:'Units received',render:(row) => `${number(row.packs * row.units_per_pack)} ${row.unit}` },
            { key:'servings',label:'Servings' },
            { key:'purchase_cost',label:'Purchase cost',render:(row) => money(row.purchase_cost) },
            { key:'production_cost',label:'Additional costs',render:(row) => money(row.production_cost) },
            { key:'ingredients',label:'Ingredients',render:(row) => row.ingredients?.map((item) => `${item.name} (${money(item.cost)})`).join(', ') || '—' },
            { key:'unit_cost',label:'Batch cost per serving',render:(row) => {
              const servings = row.prior_loose_pieces == null ? row.servings : (row.packs * row.units_per_pack) / row.units_per_serving;
              return money((Number(row.purchase_cost) + Number(row.production_cost))/servings);
            } },
            { key:'status',label:'Status',render:(row) => <Status value={row.reversal_movement_id ? 'Voided' : 'Recorded'} /> },
            { key:'action',label:'Actions',render:(row) => <button className="text-button" onClick={() => setDialog({ mode:'batch', batchId:row.id })}>{t("View batch")}</button> },
          ]} /></Panel>
          <Panel title={t("Movement history")}><div className="toolbar"><Select label={t("Product")} options={productOptions} empty={t("All products")} value={filter.product} onChange={(event) => setFilter({ ...filter, product:event.target.value })} /><Select label={t("Movement")} translateOptions options={historyKinds} empty={t("All movements")} value={filter.kind} onChange={(event) => setFilter({ ...filter, kind:event.target.value })} /><DateRange filters={filter} setFilters={setFilter} /></div>
            <DataTable rows={history} columns={[
              { key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },{ key:'product',label:'Product',render:(row) => productMap.get(row.product_id)?.product_name },
              { key:'kind',label:'Movement',render:(row) => t(historyKinds.find(([id]) => id === row.kind)?.[1]) },{ key:'quantity',label:'Quantity' },{ key:'delta',label:'Stock change' },{ key:'stock_after',label:'Stock after' },{ key:'reason',label:'Reason' },
              { key:'event_id',label:'Bazaar',render:(row) => events.find((event) => event.id === row.event_id)?.name || 'Opening stock' },{ key:'from_event_id',label:'Carried from',render:(row) => events.find((event) => event.id === row.from_event_id)?.name || '—' },
              { key:'recorded_by',label:'Recorded by',render:(row) => data.recorders.find((person) => person.id === row.recorded_by)?.display_name || '—' },
            ]} /></Panel>
        </>}
        {dialog?.mode === 'batch' && selectedBatch && <Dialog title={t("Inventory Batch")} onClose={close}>
          <p className="muted">{dateTime(selectedBatch.created_at)}</p>
          {selectedBatch.prior_loose_pieces != null ? <Details entries={[
            ['Units received',`${number(selectedBatch.packs * selectedBatch.units_per_pack)} ${t(selectedBatch.unit)}`],
            ['Servings',number(selectedBatch.servings)],['Additional stock cost',money(Number(selectedBatch.purchase_cost)+Number(selectedBatch.production_cost))],
          ]} /> : <div className="form-grid"><RecordedProductFields production={Boolean(selectedBatch.ingredients)} drinks={selectedBatch.unit === 'cups'} batch={selectedBatch} price={selectedBatch.selling_price} readOnly /></div>}
        </Dialog>}
        {dialog?.mode === 'picture' && selected && <FormDialog title={selected.image ? t("Change Product Picture") : t("Upload Product Picture")} submit={t("Save picture")} onClose={close} onSubmit={async (form) => {
          const file = form.get('image');
          if (!file?.size) throw new Error('Choose a product picture.');
          await saveProductPicture(selected.id, file);
          saved('Product picture saved.');
        }}>
          <p className="full">{selected.product_name}</p>
          {selected.image && <div className="full"><img className="detail-image" src={selected.image} alt={selected.product_name} /></div>}
          <Field label={t("Product picture")} full><input type="file" name="image" accept="image/png,image/jpeg,image/webp" required /><small className="muted">{t("JPG, PNG, or WebP up to 5 MB.")}</small></Field>
        </FormDialog>}
        {dialog?.mode === 'view' && selected && <Dialog title={t("View Product")} onClose={close}>
          {selected.image && <img className="detail-image" src={selected.image} alt={selected.product_name} />}
          <div className="form-grid product-entry-form">
            <Field label={t("Product Name")}><input className="product-entry-main" readOnly value={selected.product_name} /></Field>
            <Field label={t("Category")}><input className="product-entry-main" readOnly value={categoryName(selected.category_id)} /></Field>
            <RecordedProductFields production={recordedProduction} drinks={drinks} batch={recordedBatch} referenceBatch={tusok ? purchaseReference : undefined} price={selected.price} product={selected} readOnly />
            {(selected.adjusted_price != null || bundlePrices(selected).length > 0) && <div className="full">
              <strong>{t('Current selling price')} {money(sellingPrice(selected))}</strong><BundlePriceList bundles={bundlePrices(selected)} />
            </div>}
            <div className="full"><Details entries={[[ 'Serving',selected.serving_size ],['Current stock',selected.stock],
              ...(selected.loose_pieces > 0 ? [['Loose pieces',selected.loose_pieces]] : []),['Low-stock threshold',selected.low_stock_threshold],['Status',selected.is_active ? 'Active' : 'Archived']]} /></div>
          </div>
          {admin && !closed && <div className="form-actions wrap">{stockEvents.length > 0 && <button className="button secondary" onClick={() => { setKind('correction'); setDialog({ mode:'stock', id:selected.id, requestId:crypto.randomUUID() }); }}>{t("Adjust stock")}</button>}<button className="button secondary" onClick={() => setDialog({ mode:'archive', id:selected.id })}>{selected.is_active ? t("Deactivate product") : t("Restore product")}</button><button className="button secondary" onClick={() => setDialog({ mode:'picture', id:selected.id })}>{selected.image ? t("Change picture") : t("Upload picture")}</button><button className="button primary" onClick={() => editProduct(selected.id)}>{t("Edit product")}</button></div>}
        </Dialog>}
        {dialog?.mode === 'edit' && dialog.id && !selected && <Dialog title={t('Unavailable product')} onClose={() => {
          clearDraft(editProductDraft);
          close();
        }}><p>{t('This product is no longer available.')}</p></Dialog>}
        {dialog?.mode === 'edit' && (!dialog.id || selected) && <FormDialog key={sourceProduct?.id ?? selected?.id ?? 'new'} draftKey={productDraft}
          revision={selected?.updated_at} protectRevision sessionFields={!selected && !dialog.source ? ['product_name','cup_size'] : []}
          title={selected ? dialog.newProduction ? t("Add Stock") : t("Edit Product") : t("Add Product")} formClassName="product-entry-form" onClose={close} onSubmit={async (form) => {
          if (dialog.source && !sourceProduct) throw new Error('Select a saved product first.');
          if (existing) { addStock(existing.id); return false; }
          if (blockedCostingChange) throw new Error(costingStockMessage);
          const configuration = editBundles ? { ...(selected ?? sourceProduct)?.configuration, bundle_prices:readBundlePrices(form) } : sourceProduct?.configuration;
          const requestedSize = Number(form.get('pieces_per_serving'));
          const previousSize = Number(form.get('previous_piece_serving')) || null;
          const servingChange = requestedSize > 0 && requestedSize !== previousSize
            ? { request:dialog.requestId,size:requestedSize,before:previousSize,stock:selected.stock,loose:selected.loose_pieces ?? 0 } : null;
          if (servingChange) {
            const next = resizePieceServing({stock:servingChange.stock,loose:servingChange.loose,current:previousSize,next:requestedSize});
            if (!next) throw new Error('Enter a positive whole number of pieces per serving.');
            if (next.stock > maxServingStock) throw new Error('The serving change would exceed the supported stock range.');
          }
          const values = {
            product_name:String(form.get('product_name')).trim(), category_id:form.get('category') || null, description:selected?.description ?? '',
            price:form.get('price'), low_stock_threshold:form.get('threshold') ?? settings?.default_threshold ?? 5, is_active:!selected || form.get('active') === 'true',
            event_id:isolated ? selectedId : null, template_id:templateId,
            configuration, confirm_bundle_below_cost:form.has('bundle_confirm_cost'), save_template:form.has('save_template'), update_template:form.has('update_template'),
            purchase_method:form.get('purchase_method') || 'Cash', purchase_date:form.get('purchase_date'),
          };
          writeDraft(productDraft,'$request',dialog.requestId);
          await withPersonalAdvance(form, (advance) => {
            const event = isolated ? selectedId : form.get('purchase_event') || selectedEvent?.id || null;
            const original = selected ?? (sourceProduct?.image_path ? { image_path:sourceProduct.image_path } : null);
            if (produced) return storeProducedProduct(values, dialog.requestId, event, form, original, advance);
            const batch = packBatch ? { ...purchaseFrom(form), unit:'pieces', event, advance } : null;
            const servingSize = batch ? `${batch.units_per_serving} ${batch.unit}` : String(form.get('serving') ?? selected?.serving_size ?? '').trim();
            const packValues = changesCosting || (tusok && batch && savedIngredients)
              ? { ...values, configuration:{ unit:'pieces', ...(configuration?.bundle_prices && { bundle_prices:configuration.bundle_prices }) } } : values;
            return storeProduct({ ...packValues, serving_size:servingSize, ...(servingChange ? { serving_change:servingChange } : {}) },
              original, dialog.requestId, batch, form.get('image'), purchaseFundingFrom(form,fundingBatches));
          });
          saved(selected ? produced ? 'Product updated and new production batch recorded.' : packBatch ? 'Inventory purchase recorded.' : 'Product updated.' : 'Product and opening purchase recorded.');
        }}>
          <p className="muted full">{selectedEvent?.name ?? t("Shared inventory")}</p>
          {!selected && isolated && <>
            <Select label={t("Product source")} value={dialog.source ?? ''} options={[[ '',t("Create New Product") ],['master',t("Select from Product Master List")],...(data.prior ? [['previous',t("Copy from Previous Bazaar")]] : [])]} onChange={(event) => { clearDraft(productDraft); updateProductEditor({ ...dialog, source:event.target.value, sourceId:'', categoryId:undefined, hasIngredients:undefined, draftName:undefined }); }} />
            {dialog.source && <Select label={t("Saved product")} required empty={t("Choose a product")} value={dialog.sourceId || ''} options={(dialog.source === 'master' ? data.templates.filter((item) => !item.archived) : data.prior?.products || []).map((item) => [item.id,item.product_name])} onChange={(event) => { clearDraft(productDraft); updateProductEditor({ ...dialog, sourceId:event.target.value, categoryId:undefined, hasIngredients:undefined, draftName:undefined }); }} />}
          </>}
          <Field label={t("Product Name")}><input className="product-entry-main" name="product_name" autoComplete="off" defaultValue={selected?.product_name ?? sourceProduct?.product_name} required maxLength={160}
            onChange={!selected ? (event) => updateProductEditor({ ...dialog, draftName:event.target.value }) : undefined} /></Field>
          {existing ? <p className="notice full">{t('This product already exists in this bazaar.')} <button type="button" className="text-button" onClick={() => addStock(existing.id)}>{t('Add stock')}</button></p> : <>
          <Select className="product-entry-main" name="category" label={t("Category")} value={dialog.categoryId ?? selected?.category_id ?? sourceProduct?.category_id ?? ''} onChange={(event) => updateProductEditor({ ...dialog, categoryId:event.target.value, hasIngredients:undefined })} empty={t("Uncategorized")} options={categories.filter((item) => item.active || item.id === selected?.category_id).map((item) => [item.id,item.name])} />
          {tusok && <label className="full configuration-choice">
            <input type="checkbox" checked={hasIngredients} onChange={(event) => updateProductEditor({ ...dialog, hasIngredients:event.target.checked })} />
            {t("Has Ingredients")}
          </label>}
          {blockedCostingChange && <p className="full notice">{t(costingStockMessage)}</p>}
          {produced ? <ProductionFields key={drinks ? 'cups' : 'servings'} drinks={drinks} previousBatch={selectedProduction ?? purchaseReference} initialPrice={selected?.price ?? sourceProduct?.price} events={stockEvents} eventId={selectedEvent?.id} lockedEvent={isolated} showEvent={Boolean(selected)} requiresEvent={Boolean(selected?.stock)}
            bundles={editBundles} existingStock={selected?.stock} existingValue={selected?.stock_value} initialCost={selected?.stock > 0 && selected.stock_value != null ? Number(selected.stock_value)/selected.stock : selected?.cost_per_serving} />
            : packBatch ? <PurchaseFields mode="opening" events={stockEvents} eventId={selectedEvent?.id} lockedEvent={isolated} previousBatch={packReference} initialPrice={selected?.price ?? sourceProduct?.price} bundles={editBundles} />
              : <RecordedProductFields key={productCategory || 'uncategorized'} production={recordedProduction} drinks={drinks} batch={recordedBatch} referenceBatch={tusok ? purchaseReference : undefined} price={selected.price} product={selected} bundles={editBundles} editServing={editServing} />}
          {fundingBatches.length > 0 && <PurchaseFundingFields batches={fundingBatches} />}
          {selected && productionForm && !changesCosting && <div className="actions wrap full">
            <button className="button secondary" type="button" aria-pressed={Boolean(dialog.newProduction)} onClick={() => updateProductEditor({ ...dialog, newProduction:!dialog.newProduction })}>{produced ? t("Cancel new batch") : t("Record new production batch")}</button>
            <span className="muted">{produced ? t("Saving adds the new yield and records its costs.") : t("Ingredient costs and yield come from the last recorded batch.")}</span>
          </div>}
          {selected && <>
            <Field label={t("Low-stock threshold")}><input name="threshold" type="number" min="0" step="1" defaultValue={selected.low_stock_threshold ?? settings?.default_threshold ?? 5} required /></Field>
            <Select name="active" label="Visibility" defaultValue={String(selected.is_active)} options={[[ 'true',t("Active") ],['false',t("Archived")]]} />
          </>}
          <Field label={t("Upload Product Picture (optional)")} full><input type="file" name="image" accept="image/png,image/jpeg,image/webp" /><small className="muted">{t("JPG, PNG, or WebP up to 5 MB.")}</small></Field>
          {!selected && !(sourceProduct?.template_id || dialog.source === 'master') && <label className="full configuration-choice"><input type="checkbox" name="save_template" />{t(" Save as reusable product template")}</label>}
          {selected?.template_id && <label className="full configuration-choice"><input type="checkbox" name="update_template" />{t(" Update Product Master Template")}</label>}
          </>}
        </FormDialog>}
        {dialog?.mode === 'restock' && selected && <StockAdditionDialog key={selected.id} product={selected} batch={previousBatch}
          requestId={dialog.requestId} event={selectedEvent} events={stockEvents} onClose={close} onSaved={() => saved('Inventory purchase recorded.')}
          onDetailed={productionForm ? () => setDialog({ mode:'edit', id:selected.id, newProduction:true, requestId:crypto.randomUUID() }) : undefined} />}
        {dialog?.mode === 'price' && selected && canAdjustPrice && data.priceAdjustmentsAvailable && <SellingPriceDialog key={selected.id} product={selected} bundlePricingAvailable={data.bundlePricingAvailable} onClose={close} onSaved={() => saved('Selling price updated.')} />}
        {dialog?.mode === 'delete' && selected && admin && !closed && <FormDialog title={t('Delete product?')} submit="Delete" pendingLabel="Deleting…" danger
          onClose={close} onSubmit={async () => { await deleteProduct(selected.id); saved('Product deleted.'); }}>
          <strong className="full">{selected.product_name}</strong>
          <p className="full">{t('This removes the product from the inventory list and ordering. Existing records are retained.')}</p>
        </FormDialog>}
        {dialog?.mode === 'archive' && selected && <FormDialog title={selected.is_active ? t("Archive product") : t("Restore product")} submit={t("Confirm")} onClose={close} onSubmit={async () => { await storeProduct({ ...valuesFor(selected), is_active:!selected.is_active }, selected); saved(selected.is_active ? 'Product archived.' : 'Product restored.'); }}><p className="full">{selected.product_name}{t(" will ")}{selected.is_active ? t("be hidden from the order menu. Stock and historical transactions will be retained.") : t("return to the order menu.")}</p></FormDialog>}
        {dialog?.mode === 'stock' && <FormDialog title={t("Adjust inventory")} onClose={close} onSubmit={async (form) => {
          if (kind === 'addition') {
            addStock(form.get('product'));
            return;
          }
          await adjustStock({ p_request:dialog.requestId, p_product:form.get('product'), p_event:isolated ? selectedId : form.get('event'), p_kind:kind === 'correction' ? 'addition' : kind, p_quantity:Number(form.get('quantity')), p_reason:form.get('reason'), p_from_event:form.get('source') || null });
          saved('Inventory movement recorded.');
        }}><p className="muted full">{selectedEvent?.name ?? t("Shared inventory")}</p><Select label={t("Product")} name="product" required empty={t("Choose a product")} options={productOptions} value={purchaseProduct?.id || ''} onChange={(event) => setDialog({ ...dialog, productId:event.target.value })} /><Select label={t("Adjustment type")} translateOptions options={isolated ? kinds.filter(([key]) => key !== 'carryover') : kinds} value={kind} onChange={(event) => setKind(event.target.value)} />
          {kind !== 'addition' && <>
          {!isolated && <EventSelect events={stockEvents} empty={t("Choose bazaar")} name="event" defaultValue={selectedEvent?.id || ''} required />}
          <Field label={t("Quantity (servings)")}><input type="number" min="1" step="1" name="quantity" required /></Field>
          {kind === 'carryover' && <Select label={t("Source bazaar")} empty={t("Choose a completed bazaar")} name="source" required options={events.filter((event) => event.status === 'completed').map((event) => [event.id,event.name])} />}
          <Field label={t("Reason")} full><textarea name="reason" required maxLength={500} /></Field>
          </>}
        </FormDialog>}
        {(dialog?.mode === 'import' || dialog?.mode === 'copy') && <ImportProductsDialog event={selectedEvent} events={events} fromPrevious={dialog.mode === 'copy'} onClose={close} onSaved={() => saved('Products imported with zero stock.')} />}
        {dialog?.mode === 'transfer' && <FormDialog title={t("Transfer inventory to ") + selectedEvent.name} submit={t("Transfer stock")} onClose={close} onSubmit={async (form) => {
          await transferInventory(dialog.requestId,form.get('product'),selectedEvent.id,Number(form.get('quantity')),form.get('reason'));
          saved('Inventory transferred.');
        }}>
          <Select label={t("Source product")} name="product" required empty={t("Choose available inventory")} options={transferSources.map((item) => [item.id,item.product_name + ' · ' + (events.find((event) => event.id === item.event_id)?.name ?? 'Shared stock') + ' · ' + item.stock + ' available'])} />
          <Field label={t("Quantity (servings)")}><input type="number" name="quantity" min="1" step="1" required /></Field>
          <Field label={t("Reason")} full><input name="reason" maxLength={500} defaultValue="Carry over usable stock" required /></Field>
          <p className="muted full">{t("The stock and its cost will move to this bazaar without a new expense.")}</p>
        </FormDialog>}
      </>;
    }}</Load>}
  </>;
}
