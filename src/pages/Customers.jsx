import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { salesData } from '../services/salesService';
import { saveCustomer } from '../services/customerService';
import { Details, Field, FormDialog, Header, Load, SearchField, Select } from '../components/Ui';
import DataTable from '../components/DataTable';
import { Dialog } from '../components/ConfirmDialog';
import { OrderDetails } from '../components/OrderDetails';
import SalesTable from '../components/SalesTable';
import { dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { groupBy, matches, orderNumber, sumMoney, validSales } from '../utils/calculations';

export default function Customers() {
  const { profile } = useAuth();
  const { events } = useBazaar();
  const notify = useToast();
  const query = useData(salesData);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('active');
  const [dialog, setDialog] = useState(null);
  const [order, setOrder] = useState(null);
  const admin = profile.role === 'admin';
  const close = () => setDialog(null);
  const saved = () => { close(); query.reload(); };
  return <><Header title="Customers" subtitle="Find customer details, order history, and unpaid balances."><button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} /> Add customer</button></Header>
    <div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder="Name or contact number" /><Select label="Show customers" value={scope} onChange={(event) => setScope(event.target.value)} options={[[ 'active','Active customers' ],['unpaid','Outstanding balance'],['archived','Archived customers'],['all','All customers']]} /></div>
    <Load query={query}>{(data) => {
      const byCustomer = groupBy(data.sales,'customer_id');
      const payByOrder = groupBy(data.payments,'sale_id');
      const clients = data.customers.map((customer) => {
        const orders = byCustomer.get(customer.id) || [];
        const valid = validSales(orders);
        const payments = orders.flatMap((sale) => payByOrder.get(sale.id) || []).sort((a,b) => b.paid_at.localeCompare(a.paid_at));
        return { ...customer, orders, payments, count:valid.length, total:sumMoney(valid,'total'), paid:sumMoney(payments,'amount'), balance:sumMoney(valid,'balance'), latest:orders[0]?.created_at };
      });
      const visible = clients.filter((customer) => matches(search,customer.name,customer.contact)
        && (scope === 'all' || (scope === 'archived' && customer.archived) || (scope === 'unpaid' && customer.balance > 0) || (scope === 'active' && !customer.archived)));
      const selected = clients.find((customer) => customer.id === dialog?.id);
      const activeOrder = order && data.sales.find((sale) => sale.id === order.id);
      return <><DataTable rows={visible} empty="No matching customers" columns={[
        { key:'name', label:'Customer', render:(item) => <strong>{item.name}</strong> }, { key:'contact', label:'Contact' }, { key:'count', label:'Orders' },
        { key:'total', label:'Purchases', render:(item) => money(item.total) }, { key:'paid', label:'Payments', render:(item) => money(item.paid) },
        { key:'balance', label:'Outstanding', render:(item) => <strong className={item.balance > 0 ? 'red-text' : ''}>{money(item.balance)}</strong> },
        { key:'latest', label:'Latest order', render:(item) => dateTime(item.latest) },
        { key:'actions', label:'Actions', render:(item) => <div className="table-actions"><button className="text-button" onClick={() => setDialog({ mode:'view', id:item.id })}>View</button>{(admin || !item.archived) && <button className="text-button" onClick={() => setDialog({ mode:'edit', id:item.id })}>Edit</button>}</div> },
      ]} />
      {dialog?.mode === 'edit' && <FormDialog title={selected ? 'Edit customer' : 'Add customer'} onClose={close} onSubmit={async (form) => {
        await saveCustomer({ name:String(form.get('name')).trim(), contact:String(form.get('contact')).trim(), notes:String(form.get('notes')).trim() }, selected?.id);
        notify(selected ? 'Customer updated.' : 'Customer added.'); saved();
      }}><Field label="Customer name"><input name="name" defaultValue={selected?.name} required maxLength={160} /></Field><Field label="Contact number"><input type="tel" name="contact" defaultValue={selected?.contact} maxLength={60} /></Field><Field label="Notes" full><textarea name="notes" defaultValue={selected?.notes} maxLength={500} /></Field></FormDialog>}
      {dialog?.mode === 'archive' && selected && <FormDialog title={selected.archived ? 'Restore customer' : 'Archive customer'} onClose={close} submit="Confirm" onSubmit={async () => { await saveCustomer({ archived:!selected.archived }, selected.id); notify(selected.archived ? 'Customer restored.' : 'Customer archived.'); saved(); }}><p className="full">{selected.archived ? 'This customer will appear in the new-order selector.' : 'This customer will be hidden from the new-order selector. Their order and payment history will remain available.'}</p></FormDialog>}
      {dialog?.mode === 'view' && selected && !activeOrder && <Dialog title={selected.name} onClose={close} wide>
        <Details entries={[[ 'Contact',selected.contact || '—' ],['Registered',dateTime(selected.created_at)],['Notes',selected.notes || '—'],['Orders',selected.count],['Purchases',money(selected.total)],['Payments',money(selected.paid)],['Outstanding',money(selected.balance)],['Latest order',dateTime(selected.latest)]]} />
        <h3 className="section-label">Order history</h3><SalesTable orders={selected.orders} compact paymentsByOrder={payByOrder} events={events} onView={(sale) => setOrder({ id:sale.id, mode:'view' })} onPay={(sale) => setOrder({ id:sale.id, mode:'pay' })} />
        <h3 className="section-label">Payment history</h3><DataTable rows={selected.payments} empty="No payments recorded" columns={[
          { key:'order', label:'Order', render:(item) => orderNumber(data.sales.find((sale) => sale.id === item.sale_id)) },{ key:'paid_at', label:'Date', render:(item) => dateTime(item.paid_at) },{ key:'method', label:'Method' },{ key:'amount', label:'Amount', render:(item) => money(item.amount) },{ key:'reference', label:'Reference' },
        ]} />{admin && <div className="form-actions"><button className="button secondary" onClick={() => setDialog({ mode:'archive', id:selected.id })}>{selected.archived ? 'Restore customer' : 'Archive customer'}</button></div>}
      </Dialog>}
      {activeOrder && <OrderDetails sale={activeOrder} payments={data.payments} recorders={data.recorders} customers={data.customers} initial={order.mode} onClose={() => setOrder(null)} onSaved={query.reload} />}
      </>;
    }}</Load>
  </>;
}
