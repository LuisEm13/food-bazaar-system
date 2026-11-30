import { useRef, useState } from 'react';
import { Plus, Minus, Printer, ShoppingBag, Trash2, Utensils } from 'lucide-react';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { catalog } from '../services/productService';
import { listCustomers } from '../services/customerService';
import { createOrder, getSale } from '../services/salesService';
import { Header, Panel, Load, Field, Select, SearchField, ActiveNotice, Tabs } from '../components/Ui';
import { Dialog } from '../components/ConfirmDialog';
import EmptyState from '../components/EmptyState';
import Receipt from '../components/Receipt';
import { amount, cents, matches, methods, orderNumber } from '../utils/calculations';
import { money } from '../utils/formatCurrency';

async function loadOrderData() {
  const [menu, customers] = await Promise.all([catalog(), listCustomers()]);
  return { ...menu, customers };
}

export default function NewOrder() {
  const query = useData(loadOrderData);
  return <><Header title="New Order" subtitle="Choose servings, review your cart, and record the payment." /><Load query={query}>{(data) => <OrderDesk data={data} reload={query.reload} />}</Load></>;
}

function OrderDesk({ data, reload }) {
  const { active, eventsQuery, settings } = useBazaar();
  const notify = useToast();
  const lock = useRef(false);
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [cart, setCart] = useState({});
  const [customerMode, setCustomerMode] = useState('walkin');
  const [paymentMode, setPaymentMode] = useState('paid');
  const [method, setMethod] = useState('Cash');
  const [paidInput, setPaidInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [submittedId, setSubmittedId] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const products = data.products.filter((product) => product.is_active);
  const lines = Object.entries(cart).map(([id, quantity]) => ({ id, quantity, product: products.find((item) => item.id === id) }));
  const total = lines.reduce((value, line) => value + cents(line.product?.price) * line.quantity, 0);
  const tendered = paymentMode === 'unpaid' ? 0 : paidInput === '' && paymentMode === 'paid' ? total : cents(paidInput);
  const applied = paymentMode === 'paid' ? total : tendered;
  const change = Math.max(0, tendered - applied);
  const invalidStock = lines.some((line) => !line.product || line.product.stock < line.quantity);
  const invalidPayment = paymentMode === 'paid' ? tendered < total || (method === 'GCash' && tendered !== total) : paymentMode === 'partial' ? tendered <= 0 || tendered >= total : false;
  const frozen = busy || !!submittedId;
  const visible = products.filter((product) => (!category || category === product.category_id) && matches(search, product.product_name, product.description));
  function quantity(id, difference) {
    setCart((old) => {
      const stock = products.find((item) => item.id === id)?.stock || 0;
      const next = Math.min(stock, (old[id] || 0) + difference);
      const updated = { ...old };
      if (next <= 0) delete updated[id];
      else updated[id] = next;
      return updated;
    });
  }
  function reset() {
    setCart({}); setPaidInput(''); setPaymentMode('paid'); setMethod('Cash'); setRequest(crypto.randomUUID()); setReceipt(null); setSubmittedId(null); setCustomerMode('walkin'); setError(''); reload(); eventsQuery.reload();
  }
  async function checkout(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    if (!submittedId && (!active || !lines.length || invalidPayment || invalidStock)) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const id = submittedId || await createOrder({
        p_request: request, p_items: lines.map(({ id, quantity, product }) => ({ id, quantity, unit_price: product.price })),
        p_event: active.id, p_customer: customerMode === 'existing' ? form.get('customer') : null,
        p_customer_name: customerMode === 'new' ? form.get('name') : null, p_contact: form.get('contact'),
        p_notes: form.get('notes'), p_method: method, p_payment: amount(applied), p_tendered: amount(tendered), p_reference: form.get('reference'),
      });
      setSubmittedId(id);
      setReceipt(await getSale(id));
      notify('Order saved.');
    } catch (problem) { setError(problem.message); }
    finally { lock.current = false; setBusy(false); }
  }
  return <><ActiveNotice event={active} /><div className="pos-grid">
    <section className="pos-menu"><div className="panel-head"><h2>Product menu</h2>{settings?.menu && <button className="button secondary" onClick={() => setMenuOpen(true)}>View menu poster</button>}</div><div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder="Search products" /><Select label="Category" empty="All categories" options={data.categories.filter((item) => item.kind === 'product' && item.active).map((item) => [item.id, item.name])} value={category} onChange={(event) => setCategory(event.target.value)} /></div>
      {visible.length ? <div className="product-cards">{visible.map((product) => <article className="product-card" key={product.id}><div className="product-image">{product.image ? <img src={product.image} alt="" /> : <Utensils size={35} />}</div><div className="product-body"><small>{data.categories.find((item) => item.id === product.category_id)?.name || 'Uncategorized'}</small><h3>{product.product_name}</h3><p>{product.serving_size || 'Serving'} · {product.stock} available</p><div><strong>{money(product.price)}</strong><button type="button" className="icon-button add-product" aria-label={'Add ' + product.product_name} disabled={frozen || product.stock <= (cart[product.id] || 0)} onClick={() => quantity(product.id, 1)}><Plus size={20} /></button></div></div></article>)}</div> : <EmptyState title="No products match this view" />}
    </section>
    <Panel className="cart-panel" title="Order cart" action={<button type="button" className="text-button" onClick={() => setCart({})} disabled={!lines.length || frozen}>Clear cart</button>}>
      <form key={request} onSubmit={checkout} autoComplete="off">
        <fieldset disabled={frozen} className="pos-fieldset">
        {lines.length ? <ul className="cart-lines">{lines.map(({ id, quantity: qty, product }) => <li key={id}><div><strong>{product?.product_name || 'Unavailable product'}</strong><small>{money(product?.price || 0)} per serving</small></div><div className="quantity"><button type="button" className="icon-button" aria-label="Decrease quantity" onClick={() => quantity(id, -1)}><Minus size={14} /></button><span>{qty}</span><button type="button" className="icon-button" aria-label="Increase quantity" disabled={qty >= (product?.stock || 0)} onClick={() => quantity(id, 1)}><Plus size={14} /></button></div><strong>{money(amount(cents(product?.price) * qty))}</strong><button type="button" className="icon-button remove" aria-label="Remove item" onClick={() => quantity(id, -qty)}><Trash2 size={16} /></button></li>)}</ul> : <EmptyState title="Your cart is empty">Add a product to start an order.</EmptyState>}
        <div className="cart-total"><span>Grand total</span><strong>{money(amount(total))}</strong></div>
        <fieldset className="pos-fieldset"><legend>Customer</legend>
          <Tabs items={[[ 'walkin','Walk-in' ],['existing','Existing'],['new','New customer']]} value={customerMode} onChange={setCustomerMode} />
          {customerMode === 'existing' && <Select name="customer" required label="Select customer" empty="Choose customer" options={data.customers.filter((item) => !item.archived).map((item) => [item.id,item.name + (item.contact ? ' · ' + item.contact : '')])} />}
          {customerMode === 'new' && <div className="form-grid"><Field label="Customer name"><input name="name" required maxLength={160} /></Field><Field label="Contact number"><input name="contact" type="tel" maxLength={60} /></Field></div>}
          <Field label="Order notes (optional)"><textarea name="notes" rows="2" maxLength={500} /></Field>
        </fieldset>
        <fieldset className="pos-fieldset"><legend>Payment</legend>
          <Tabs items={[[ 'paid','Paid' ],['partial','Partially Paid'],['unpaid','Unpaid']]} value={paymentMode} onChange={(mode) => { setPaymentMode(mode); setPaidInput(''); }} />
          {paymentMode !== 'unpaid' && <div className="form-grid"><Select label="Method" options={methods} value={method} onChange={(event) => { setMethod(event.target.value); setPaidInput(''); }} /><Field label="Amount received (₱)"><input type="number" min="0" step="0.01" value={paidInput} placeholder={paymentMode === 'paid' ? amount(total).toFixed(2) : '0.00'} onChange={(event) => setPaidInput(event.target.value)} /></Field>{method === 'GCash' && <Field label="GCash reference (optional)" full><input name="reference" maxLength={160} /></Field>}</div>}
          <div className="payment-preview"><span>Remaining balance <strong>{money(amount(Math.max(0, total - applied)))}</strong></span>{method === 'Cash' && paymentMode === 'paid' && <span>Change <strong>{money(amount(change))}</strong></span>}</div>
        </fieldset>
        </fieldset>
        {invalidStock && !submittedId && <p className="notice error">Update the quantities to match the available stock.</p>}
        {invalidPayment && lines.length > 0 && !submittedId && <p className="notice error">{paymentMode === 'partial' ? 'Enter a payment below the grand total and above ₱0.' : 'Enter enough cash or match the total for GCash.'}</p>}
        {error && <div className="notice error" role="alert">{error}{!submittedId && <button type="button" className="text-button" onClick={() => { reload(); eventsQuery.reload(); }}>Refresh menu</button>}</div>}
        <button className="button primary checkout" disabled={busy || Boolean(receipt) || (!submittedId && (!active || !lines.length || invalidStock || invalidPayment))}><ShoppingBag size={18} /> {busy ? 'Saving…' : submittedId ? 'Open saved receipt' : 'Complete order'}</button>
      </form>
    </Panel>
  </div>{receipt && <Dialog title={'Order saved · ' + orderNumber(receipt)} onClose={reset}><Receipt sale={receipt} /><div className="form-actions wrap"><button className="button secondary" onClick={() => window.print()}><Printer size={16} /> Print receipt</button><button className="button primary" onClick={reset}>Start another order</button></div></Dialog>}
  {menuOpen && <Dialog title="Menu poster" onClose={() => setMenuOpen(false)} wide><img className="menu-poster" src={settings.menu} alt="KKC Food Bazaar menu poster" /></Dialog>}</>;
}
