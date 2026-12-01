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

const normalizedName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

function CustomerName({ customers, value, onType, onSelect }) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const term = normalizedName(value);
  const hits = term ? customers.filter((customer) => normalizedName(customer.name).includes(term)) : [];
  const options = [...hits.filter((customer) => normalizedName(customer.name) === term),
    ...hits.filter((customer) => normalizedName(customer.name) !== term)].slice(0,8);
  const expanded = open && options.length > 0;

  function choose(customer) {
    onSelect(customer);
    setOpen(false);
    setHighlight(-1);
  }

  function handleKey(event) {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      setOpen(false);
      setHighlight(-1);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
      event.preventDefault();
      setOpen(true);
      setHighlight((index) => event.key === 'ArrowDown'
        ? (index + 1) % options.length
        : index <= 0 ? options.length - 1 : index - 1);
    } else if (event.key === 'Enter' && expanded && options[highlight]) {
      event.preventDefault();
      choose(options[highlight]);
    }
  }

  return <div className="order-customer">
    <Field label="Customer name"><input name="name" value={value} placeholder="Enter customer name" autoComplete="off" maxLength={160} required
      role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? 'order-customer-options' : undefined}
      aria-activedescendant={expanded && options[highlight] ? 'customer-option-' + options[highlight].id : undefined}
      onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); setHighlight(-1); }} onKeyDown={handleKey}
      onChange={(event) => { onType(event.target.value); setOpen(true); setHighlight(-1); }} /></Field>
    {expanded && <ul id="order-customer-options" role="listbox" aria-label="Matching customers" className="order-customer-options">
      {options.map((customer, index) => <li key={customer.id} role="presentation">
        <button type="button" tabIndex={-1} role="option" id={'customer-option-' + customer.id} aria-selected={index === highlight}
          onPointerDown={(event) => event.preventDefault()} onClick={() => choose(customer)}>
          <span>{customer.name}</span>{customer.contact && <small>{customer.contact}</small>}
        </button>
      </li>)}
    </ul>}
  </div>;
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
  const [customerName, setCustomerName] = useState('');
  const [customerId, setCustomerId] = useState(null);
  const [paymentMode, setPaymentMode] = useState('paid');
  const [method, setMethod] = useState('Cash');
  const [paidInput, setPaidInput] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [submittedId, setSubmittedId] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const products = data.products.filter((product) => active && product.is_active && product.stock > 0
    && (active.inventory_isolated ? product.event_id === active.id : product.event_id == null));
  const customers = data.customers.filter((customer) => !customer.archived);
  const lines = Object.entries(cart).map(([id, input]) => {
    const quantity = Number(input);
    const product = products.find((item) => item.id === id);
    const validCount = Number.isSafeInteger(quantity) && quantity > 0;
    return { id, input, quantity, product,
      subtotal:validCount ? cents(product?.price) * quantity : 0,
      invalid:!validCount || !product || quantity > product.stock };
  });
  const total = lines.reduce((value, line) => value + line.subtotal, 0);
  const amountReceived = paidInput ?? (paymentMode === 'paid' ? amount(total).toFixed(2) : '');
  const tendered = paymentMode === 'unpaid' ? 0 : cents(amountReceived);
  const applied = paymentMode === 'paid' ? total : tendered;
  const change = Math.max(0, tendered - applied);
  const invalidStock = lines.some((line) => line.invalid);
  const invalidPayment = paymentMode === 'paid' ? tendered < total || (method === 'GCash' && tendered !== total) : paymentMode === 'partial' ? tendered <= 0 || tendered >= total : false;
  const frozen = busy || !!submittedId;
  const visible = products.filter((product) => (!category || category === product.category_id) && matches(search, product.product_name, product.description));
  function updateQuantity(id, update) {
    setCart((old) => {
      const next = update(old[id]);
      const updated = { ...old };
      if (next === null) delete updated[id];
      else updated[id] = next;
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
  function reset() {
    setCart({}); setPaidInput(null); setPaymentMode('paid'); setMethod('Cash'); setRequest(crypto.randomUUID()); setReceipt(null); setSubmittedId(null); setCustomerName(''); setCustomerId(null); setError(''); reload(); eventsQuery.reload();
  }
  async function checkout(event) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    if (!submittedId && (!active || !lines.length || invalidPayment || invalidStock)) return;
    const exact = customers.filter((customer) => normalizedName(customer.name) === normalizedName(customerName));
    if (!submittedId && (!customerName.trim() || (!customerId && exact.length > 1))) {
      setError(customerName.trim() ? 'Choose the correct customer from the suggestions.' : 'Enter the customer name.');
      return;
    }
    const existingCustomer = customerId ?? exact[0]?.id ?? null;
    lock.current = true; setBusy(true); setError('');
    try {
      const id = submittedId || await createOrder({
        p_request: request, p_items: lines.map(({ id, quantity, product }) => ({ id, quantity, unit_price: product.price })),
        p_event: active.id, p_customer: existingCustomer,
        p_customer_name: existingCustomer ? null : customerName.trim(), p_contact: null,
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
        {lines.length ? <ul className="cart-lines">{lines.map(({ id, input, quantity: qty, product, subtotal, invalid }) => {
          const name = product?.product_name || 'Unavailable product';
          return <li key={id}>
            <div><strong>{name}</strong><small>{money(product?.price || 0)} per serving</small></div>
            <div className="quantity">
              <button type="button" className="icon-button" aria-label={'Decrease quantity for ' + name} onClick={() => quantity(id, -1)}><Minus size={14} /></button>
              <input type="text" inputMode="numeric" maxLength={10} value={input}
                aria-label={'Quantity for ' + name} aria-invalid={invalid || undefined}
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
              <button type="button" className="icon-button" aria-label={'Increase quantity for ' + name} disabled={qty >= (product?.stock || 0)} onClick={() => quantity(id, 1)}><Plus size={14} /></button>
            </div>
            <strong>{money(amount(subtotal))}</strong>
            <button type="button" className="icon-button remove" aria-label={'Remove ' + name} onClick={() => updateQuantity(id, () => null)}><Trash2 size={16} /></button>
          </li>;
        })}</ul> : <EmptyState title="Your cart is empty">Add a product to start an order.</EmptyState>}
        <div className="cart-total"><span>Grand total</span><strong>{money(amount(total))}</strong></div>
        <fieldset className="pos-fieldset"><legend>Customer</legend>
          <CustomerName customers={customers} value={customerName}
            onType={(name) => { setCustomerName(name); setCustomerId(null); }}
            onSelect={(customer) => { setCustomerName(customer.name); setCustomerId(customer.id); }} />
          <Field label="Order notes (optional)"><textarea name="notes" rows="2" maxLength={500} /></Field>
        </fieldset>
        <fieldset className="pos-fieldset"><legend>Payment</legend>
          <Tabs items={[[ 'paid','Paid' ],['partial','Partially Paid'],['unpaid','Unpaid']]} value={paymentMode} onChange={(mode) => { setPaymentMode(mode); setPaidInput(null); }} />
          {paymentMode !== 'unpaid' && <div className="form-grid">
            <fieldset className="order-payment-method"><legend>Method</legend><div className="order-payment-options">
              {methods.map((option) => <label key={option}><input type="radio" name="payment_method" value={option} checked={method === option} onChange={() => { setMethod(option); setPaidInput(null); }} />{option}</label>)}
            </div></fieldset>
            <Field label="Amount received (₱)"><input type="number" min="0" step="0.01" value={amountReceived} placeholder="0.00" onChange={(event) => setPaidInput(event.target.value)} /></Field>
            {method === 'GCash' && <Field label="GCash reference (optional)" full><input name="reference" maxLength={160} /></Field>}
          </div>}
          <div className="payment-preview"><span>Remaining balance <strong>{money(amount(Math.max(0, total - applied)))}</strong></span>{method === 'Cash' && paymentMode === 'paid' && <span>Change <strong>{money(amount(change))}</strong></span>}</div>
        </fieldset>
        </fieldset>
        {invalidStock && !submittedId && <p className="notice error">Enter a whole quantity from 1 up to the available stock, or remove unavailable items.</p>}
        {invalidPayment && lines.length > 0 && !submittedId && <p className="notice error">{paymentMode === 'partial' ? 'Enter a payment below the grand total and above ₱0.' : 'Enter enough cash or match the total for GCash.'}</p>}
        {error && <div className="notice error" role="alert">{error}{!submittedId && <button type="button" className="text-button" onClick={() => { reload(); eventsQuery.reload(); }}>Refresh menu</button>}</div>}
        <button className="button primary checkout" disabled={busy || Boolean(receipt) || (!submittedId && (!active || !lines.length || invalidStock || invalidPayment))}><ShoppingBag size={18} /> {busy ? 'Saving…' : submittedId ? 'Open saved receipt' : 'Complete order'}</button>
      </form>
    </Panel>
  </div>{receipt && <Dialog title={'Order saved · ' + orderNumber(receipt)} onClose={reset}><Receipt sale={receipt} /><div className="form-actions wrap"><button className="button secondary" onClick={() => window.print()}><Printer size={16} /> Print receipt</button><button className="button primary" onClick={reset}>Start another order</button></div></Dialog>}
  {menuOpen && <Dialog title="Menu poster" onClose={() => setMenuOpen(false)} wide><img className="menu-poster" src={settings.menu} alt="KKC Food Bazaar menu poster" /></Dialog>}</>;
}
