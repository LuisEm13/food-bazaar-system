import { translate as t, translateError, useLanguage } from '../localization/language';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Plus, Minus, Printer, ShoppingBag, Trash2, Utensils } from 'lucide-react';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { clearDraft, hasDraft, readDraft, useDraftKey, useDraftState, writeDraft } from '../hooks/useDraft';
import { useDraftFields } from '../hooks/useDraftFields';
import { useToast } from '../hooks/useToast';
import { catalog, sellingPrice } from '../services/productService';
import { listOrderCustomers } from '../services/customerService';
import { createOrder, getSale } from '../services/salesService';
import { Header, Panel, Load, Field, Select, SearchField, ActiveNotice, BazaarSelect, Tabs } from '../components/Ui';
import { Dialog } from '../components/ConfirmDialog';
import CustomerName from '../components/CustomerName';
import EmptyState from '../components/EmptyState';
import Receipt from '../components/Receipt';
import { BundleBreakdown, BundlePriceList } from '../components/BundlePrices';
import { bundlePrices, productPricing, quotePricing, samePricing } from '../utils/bundlePricing';
import { amount, cents, indexBy, matches, methods, normalizedName, orderNumber } from '../utils/calculations';
import { money } from '../utils/formatCurrency';

const emptyMenu = { products:[],categories:[] };
const emptyCustomers = [];
const productQuote = (product) => ({ ...productPricing(product), servingSize:product?.serving_size ?? null });

export default function NewOrder() {
  useLanguage();
  const { active, selected, eventsQuery, settings } = useBazaar();
  const canOrder = Boolean(active && selected?.id === active.id);
  const activeId = canOrder ? active.id : null;
  const isolated = canOrder && active.inventory_isolated;
  const loadMenu = useCallback((signal) => activeId
    ? catalog({event:{id:activeId,inventory_isolated:isolated},signal}) : emptyMenu,[activeId,isolated]);
  const loadCustomers = useCallback((signal) => activeId ? listOrderCustomers(signal) : emptyCustomers,[activeId]);
  const menu = useData(loadMenu,'catalog',{abortable:true});
  const customers = useData(loadCustomers,'customers',{abortable:true});
  return <><Header title={t("New Order")} subtitle={t("Choose servings, review your cart, and record the payment.")} />
    <div className="toolbar card-toolbar"><BazaarSelect /></div>
    <Load query={eventsQuery}>{() => <><ActiveNotice event={active} />
      {canOrder ? <>
        <Load query={menu}>{() => null}</Load><Load query={customers}>{() => null}</Load>
        <OrderDesk key={activeId} active={active} settings={settings} data={menu.data ?? emptyMenu} customers={customers.data ?? emptyCustomers}
          reload={menu.reload} dataReady={Boolean(menu.data && customers.data && !eventsQuery.error && !menu.error && !customers.error)} />
      </> : selected && <EmptyState title={t("Orders are only available for the active bazaar.")} />}
    </>}</Load>
  </>;
}

function OrderDesk({ active, settings, data, customers, reload, dataReady }) {
  useLanguage();
  const { eventsQuery } = useBazaar();
  const notify = useToast();
  const lock = useRef(false);
  const key = useDraftKey('order','',active.id);
  const [restored,setRestored] = useState(() => hasDraft(key));
  const [request, setRequest] = useState(() => readDraft(key,'$request') ?? crypto.randomUUID());
  const fields = useDraftFields(key,[],request);
  const [search, setSearch] = useDraftState('$search','',{key});
  const [category, setCategory] = useDraftState('$category','',{key});
  const [cart, setCart] = useDraftState('cart',{},{key});
  const [rejectedCatalog, setRejectedCatalog] = useState(null);
  const [customerName, setCustomerName] = useDraftState('customer-name','',{key});
  const [customerId, setCustomerId] = useDraftState('customer-id',null,{key});
  const [paymentMode, setPaymentMode] = useDraftState('payment-mode','paid',{key});
  const [method, setMethod] = useDraftState('method','Cash',{key});
  const [paidInput, setPaidInput] = useDraftState('paid-input',null,{key});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [submittedId, setSubmittedId] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const catalogProducts = useMemo(() => data.products.filter((product) => active
    && (active.inventory_isolated ? product.event_id === active.id : product.event_id == null)),[active,data.products]);
  const productIndex = useMemo(() => indexBy(catalogProducts),[catalogProducts]);
  const categoryIndex = useMemo(() => indexBy(data.categories),[data.categories]);
  const products = useMemo(() => catalogProducts.filter((product) => product.is_active && product.stock > 0),[catalogProducts]);
  const lines = useMemo(() => Object.entries(cart).map(([id, { input, quoted }]) => {
    const quantity = Number(input);
    const product = productIndex.get(id);
    const pricing = busy || submittedId ? quoted : productQuote(product);
    const validCount = Number.isInteger(quantity) && quantity > 0 && quantity <= 999999999;
    const invalid = !validCount || !product?.is_active || quantity > product.stock;
    const changedSize = pricing.servingSize !== quoted.servingSize;
    const changedPrice = !samePricing(pricing,quoted);
    const breakdown = validCount ? quotePricing(quantity,pricing) : null;
    const previousTotal = validCount && changedPrice ? quotePricing(quantity,quoted).subtotal : null;
    return { id, input, quantity, product, pricing, changed:changedSize || changedPrice, changedSize, invalid, breakdown, previousTotal, subtotal:cents(breakdown?.subtotal) };
  }),[cart,productIndex,busy,submittedId]);
  const total = lines.reduce((value, line) => value + line.subtotal, 0);
  const amountReceived = paidInput ?? (paymentMode === 'paid' ? amount(total).toFixed(2) : '');
  const tendered = paymentMode === 'unpaid' ? 0 : cents(amountReceived);
  const applied = paymentMode === 'paid' ? total : tendered;
  const change = Math.max(0, tendered - applied);
  const invalidStock = lines.some((line) => line.invalid);
  const priceReviewRequired = lines.some((line) => line.product && line.changed) || Boolean(rejectedCatalog && lines.length);
  const invalidPayment = paymentMode === 'paid' ? tendered < total || (method === 'GCash' && tendered !== total) : paymentMode === 'partial' ? tendered <= 0 || tendered >= total : false;
  const frozen = busy || !!submittedId;
  const visible = products.filter((product) => (!category || category === product.category_id) && matches(search, product.product_name, product.description));
  function updateQuantity(id, update) {
    setCart((old) => {
      const next = update(old[id]?.input);
      const updated = { ...old };
      if (next === null) delete updated[id];
      else updated[id] = { input:next, quoted:old[id]?.quoted ?? productQuote(productIndex.get(id)) };
      return updated;
    });
  }
  function quantity(id, difference) {
    const stock = products.find((item) => item.id === id)?.stock || 0;
    updateQuantity(id, (current) => {
      const next = Math.min(stock, (Number(current) || 0) + difference);
      return next <= 0 ? null : next;
    });
  }
  function acceptPrices() {
    setCart(Object.fromEntries(lines.map(({ id,input,pricing }) => [id,{ input,quoted:pricing }])));
    setRejectedCatalog(null);
    setError('');
  }
  function clearCart() {
    setCart({}); setRejectedCatalog(null);
  }
  function reset() {
    clearCart(); setPaidInput(null); setPaymentMode('paid'); setMethod('Cash'); setRequest(crypto.randomUUID()); setReceipt(null); setSubmittedId(null); setCustomerName(''); setCustomerId(null); setError(''); reload();
    setRestored(false);
    clearDraft(key);
  }
  async function checkout(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    if (!submittedId && (!active || !dataReady || !lines.length || invalidPayment || invalidStock || priceReviewRequired)) return;
    const exact = customers.filter((customer) => normalizedName(customer.name) === normalizedName(customerName));
    if (!submittedId && (!customerName.trim() || (!customerId && exact.length > 1))) {
      setError(customerName.trim() ? 'Choose the correct customer from the suggestions.' : 'Enter the customer name.');
      return;
    }
    const existingCustomer = customerId ?? exact[0]?.id ?? null;
    if (!submittedId && customerId && !customers.some((customer) => customer.id === customerId)) {
      setError('Choose the correct customer from the suggestions.');
      return;
    }
    lock.current = true; setBusy(true); setError('');
    try {
      if (!submittedId) writeDraft(key,'$request',request);
      const id = submittedId || await createOrder({
        p_request: request, p_items: lines.map(({ id, quantity, pricing, breakdown }) => ({
          id, quantity, unit_price:pricing.regular,
          ...(pricing.servingSize != null ? { serving_size:pricing.servingSize } : {}),
          ...(pricing.bundles.length ? { bundle_prices:pricing.bundles,subtotal:breakdown.subtotal } : {}),
        })),
        p_event: active.id, p_customer: existingCustomer,
        p_customer_name: existingCustomer ? null : customerName.trim(), p_contact: null,
        p_notes: form.get('notes'), p_method: method, p_payment: amount(applied), p_tendered: amount(tendered), p_reference: form.get('reference'),
      });
      setSubmittedId(id);
      clearDraft(key);
      setRestored(false);
      setReceipt(await getSale(id));
      notify('Order saved.');
    } catch (problem) {
      if (problem.cause?.code === 'BZ001') { setRejectedCatalog(data); reload(); }
      if (problem.cause?.code === 'BZ002') reload();
      setError(problem.message);
    }
    finally { lock.current = false; setBusy(false); }
  }
  return <><div className="pos-grid">
    <section className="pos-menu"><div className="panel-head"><h2>{t("Product menu")}</h2>{settings?.menu && <button className="button secondary" onClick={() => setMenuOpen(true)}>{t("View menu poster")}</button>}</div><div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search products")} /><Select label={t("Category")} empty={t("All categories")} options={data.categories.filter((item) => item.kind === 'product' && item.active).map((item) => [item.id, item.name])} value={category} onChange={(event) => setCategory(event.target.value)} /></div>
      {visible.length ? <div className="product-cards">{visible.map((product) => <article className="product-card" key={product.id}><div className="product-image">{product.image ? <img src={product.image} loading="lazy" decoding="async" alt="" /> : <Utensils size={35} />}</div><div className="product-body"><small>{categoryIndex.get(product.category_id)?.name || t("Uncategorized")}</small><h3>{product.product_name}</h3><p>{product.serving_size || t('Serving')} · {t('{count} available',{count:product.stock})}</p><div><span><strong>{money(sellingPrice(product))}</strong><BundlePriceList bundles={bundlePrices(product)} /></span><button type="button" className="icon-button add-product" aria-label={t("Add ") + product.product_name} disabled={frozen || product.stock <= Number(cart[product.id]?.input || 0)} onClick={() => quantity(product.id, 1)}><Plus size={20} /></button></div></div></article>)}</div> : dataReady && <EmptyState title={t("No products match this view")} />}
    </section>
    <Panel className="cart-panel" title={t("Order cart")} action={<button type="button" className="text-button" onClick={clearCart} disabled={!lines.length || frozen}>{t("Clear cart")}</button>}>
      <form key={request} {...fields} onSubmit={checkout} autoComplete="off">
        {restored && <div className="notice" role="status">{t('Your unsaved draft has been restored.')}
          <button type="button" className="text-button" onClick={() => setRestored(false)}>{t('Continue Editing')}</button>
          <button type="button" className="text-button" onClick={reset}>{t('Discard Draft')}</button></div>}
        <fieldset disabled={frozen} className="pos-fieldset">
        {lines.length ? <ul className="cart-lines">{lines.map(({ id, input, quantity: qty, product, pricing, changedSize, breakdown, previousTotal, subtotal, invalid }) => {
          const name = product?.product_name || 'Unavailable product';
          return <li key={id}>
            <div><strong>{name}</strong><small>{money(pricing.regular)}{t(" per serving")}</small>
              {!frozen && changedSize && <small>{t('New serving size: {size}',{size:pricing.servingSize || '—'})}</small>}
              {!frozen && previousTotal != null && <small>{t("Previous subtotal")} {money(previousTotal)}</small>}</div>
            <div className="quantity">
              <button type="button" className="icon-button" aria-label={t("Decrease quantity for ") + name} onClick={() => quantity(id, -1)}><Minus size={14} /></button>
              <input type="text" inputMode="numeric" maxLength={10} value={input}
                aria-label={t("Quantity for ") + name} aria-invalid={invalid || undefined}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/^\d*$/.test(value)) updateQuantity(id, () => value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }} />
              <button type="button" className="icon-button" aria-label={t("Increase quantity for ") + name} disabled={qty >= (product?.stock || 0)} onClick={() => quantity(id, 1)}><Plus size={14} /></button>
            </div>
            <strong>{money(amount(subtotal))}</strong>
            <button type="button" className="icon-button remove" aria-label={t("Remove ") + name} onClick={() => updateQuantity(id, () => null)}><Trash2 size={16} /></button>
            {breakdown?.bundles.length > 0 && <div className="cart-bundle-breakdown"><BundleBreakdown pricing={breakdown} /></div>}
          </li>;
        })}</ul> : <EmptyState title={t("Your cart is empty")}>{t("Add a product to start an order.")}</EmptyState>}
        <div className="cart-total"><span>{t("Grand total")}</span><strong>{money(amount(total))}</strong></div>
        {!frozen && priceReviewRequired && <div className="notice wrap" role="status">
          <span>{t(lines.some((line) => line.changedSize) ? 'A serving size changed. Review the updated order before checkout.' : 'Product prices changed. Confirm the updated order total before checkout.')}</span>
          <button type="button" className="button secondary" onClick={acceptPrices} disabled={rejectedCatalog === data}>{t("Confirm updated total")}</button>
        </div>}
        <fieldset className="pos-fieldset"><legend>Customer</legend>
          <CustomerName customers={customers} value={customerName}
            onType={(name) => { setCustomerName(name); setCustomerId(null); }}
            onSelect={(customer) => { setCustomerName(customer.name); setCustomerId(customer.id); }} />
          <Field label={t("Order notes (optional)")}><input name="notes" maxLength={500} /></Field>
        </fieldset>
        <fieldset className="pos-fieldset"><legend>{t("Payment")}</legend>
          <Tabs items={[[ 'paid','Paid' ],['partial','Partially Paid'],['unpaid','Unpaid']]} value={paymentMode} onChange={(mode) => { setPaymentMode(mode); setPaidInput(null); }} />
          {paymentMode !== 'unpaid' && <div className="form-grid">
            <fieldset className="order-payment-method"><legend>{t("Method")}</legend><div className="order-payment-options">
              {methods.map((option) => <label key={option}><input type="radio" name="payment_method" value={option} checked={method === option} onChange={() => { setMethod(option); setPaidInput(null); }} />{option}</label>)}
            </div></fieldset>
            <Field label={t("Amount received (₱)")}><input type="number" min="0" step="0.01" value={amountReceived} placeholder="0.00" onChange={(event) => setPaidInput(event.target.value)} /></Field>
            {method === 'GCash' && <Field label="GCash reference (optional)" full><input name="reference" maxLength={160} /></Field>}
          </div>}
          <div className="payment-preview"><span>{t("Remaining balance ")}<strong>{money(amount(Math.max(0, total - applied)))}</strong></span>{method === 'Cash' && paymentMode === 'paid' && <span>{t("Change ")}<strong>{money(amount(change))}</strong></span>}</div>
        </fieldset>
        </fieldset>
        {invalidStock && !submittedId && <p className="notice error">{t("Enter a whole quantity from 1 up to the available stock, or remove unavailable items.")}</p>}
        {invalidPayment && lines.length > 0 && !submittedId && <p className="notice error">{paymentMode === 'partial' ? t("Enter a payment below the grand total and above ₱0.") : t("Enter enough cash or match the total for GCash.")}</p>}
        {error && <div className="notice error" role="alert">{translateError(error)}{!submittedId && <button type="button" className="text-button" onClick={() => { reload(); eventsQuery.reload(); }}>{t("Refresh menu")}</button>}</div>}
        <button className="button primary checkout" disabled={busy || Boolean(receipt) || (!submittedId && (!dataReady || !active || !lines.length || invalidStock || invalidPayment || priceReviewRequired))}><ShoppingBag size={18} /> {busy ? t("Saving…") : submittedId ? t("Open saved receipt") : t("Complete order")}</button>
      </form>
    </Panel>
  </div>{receipt && <Dialog title={t("Order saved · ") + orderNumber(receipt)} onClose={reset}><Receipt sale={receipt} /><div className="form-actions wrap"><button className="button secondary" onClick={() => window.print()}><Printer size={16} />{t(" Print receipt")}</button><button className="button primary" onClick={reset}>{t("Start another order")}</button></div></Dialog>}
  {menuOpen && <Dialog title={t("Menu poster")} onClose={() => setMenuOpen(false)} wide><img className="menu-poster" src={settings.menu} alt={t("KKC Food Bazaar menu poster")} /></Dialog>}</>;
}
