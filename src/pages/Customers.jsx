import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { receiptsData } from '../services/previousBalanceService';
import { deleteCustomer, saveCustomer } from '../services/customerService';
import { Details, Field, FormDialog, Header, Load, SearchField, Select } from '../components/Ui';
import DataTable from '../components/DataTable';
import { Dialog } from '../components/ConfirmDialog';
import { OrderDetails } from '../components/OrderDetails';
import SalesTable from '../components/SalesTable';
import { PreviousBalanceDialog, PreviousBalanceTable } from '../components/PreviousBalance';
import { dateOnly, dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { groupBy, matches, orderNumber, sumMoney, validSales } from '../utils/calculations';

export default function Customers() {
  useLanguage();
  const { profile } = useAuth();
  const { events, active } = useBazaar();
  const notify = useToast();
  const query = useData(receiptsData,'customers orders receivables');
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('active');
  const [dialog, setDialog] = useState(null);
  const [order, setOrder] = useState(null);
  const [previous, setPrevious] = useState(null);
  const admin = profile.role === 'admin';
  const restoring = dialog?.mode === 'restore';
  const close = () => setDialog(null);
  const saved = () => { close(); query.reload(); };
  return <><Header title={t("Customers")} subtitle={t("Find customer details, order history, and unpaid balances.")}><button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} />{t(" Add customer")}</button></Header>
    <div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search customer name")} /><Select label={t("Show customers")} value={scope} onChange={(event) => setScope(event.target.value)} options={[[ 'active',t("Active customers") ],['unpaid',t("Outstanding balance")],['archived',t("Archived customers")],['all',t("All customers")]]} /></div>
    <Load query={query}>{(data) => {
      const byCustomer = groupBy(data.sales,'customer_id');
      const payByOrder = groupBy(data.payments,'sale_id');
      const importsByCustomer = groupBy(data.previousBalances,'customer_id');
      const collectionsByCustomer = groupBy(data.previousCollections,'customer_id');
      const clients = data.customers.map((customer) => {
        const orders = byCustomer.get(customer.id) || [];
        const valid = validSales(orders);
        const imports = importsByCustomer.get(customer.id) || [];
        const payments = [...orders.flatMap((sale) => payByOrder.get(sale.id) || []), ...(collectionsByCustomer.get(customer.id) || [])]
          .sort((a,b) => b.paid_at.localeCompare(a.paid_at));
        const currentOutstanding = sumMoney(valid.filter((sale) => sale.event_id === active?.id),'balance');
        const previousOutstanding = sumMoney([...valid.filter((sale) => sale.event_id !== active?.id),...imports.filter((row) => !row.voided_at)],'balance');
        return { ...customer, orders, imports, payments, count:valid.length, total:sumMoney(valid,'total'), paid:sumMoney(payments,'amount'),
          currentOutstanding, previousOutstanding, balance:currentOutstanding + previousOutstanding, latest:orders[0]?.created_at };
      });
      const visible = clients.filter((customer) => matches(search,customer.name)
        && (scope === 'all' || (scope === 'archived' && customer.archived) || (scope === 'unpaid' && customer.balance > 0) || (scope === 'active' && !customer.archived)));
      const selected = clients.find((customer) => customer.id === dialog?.id);
      const activeOrder = order && data.sales.find((sale) => sale.id === order.id);
      return <><DataTable rows={visible} empty={t("No matching customers")} columns={[
        { key:'name', label:'Customer', render:(item) => <strong>{item.name}</strong> }, { key:'count', label:'Orders' },
        { key:'total', label:'Purchases', render:(item) => money(item.total) }, { key:'paid', label:'Payments', render:(item) => money(item.paid) },
        { key:'balance', label:'Outstanding', render:(item) => <strong className={item.balance > 0 ? 'red-text' : ''}>{money(item.balance)}</strong> },
        { key:'latest', label:'Latest order', render:(item) => dateTime(item.latest) },
        { key:'actions', label:'Actions', render:(item) => <div className="table-actions">
          <button className="text-button" onClick={() => setDialog({ mode:'view', id:item.id })}>{t("View")}</button>
          {(admin || !item.archived) && <button className="text-button" onClick={() => setDialog({ mode:'edit', id:item.id })}>{t("Edit")}</button>}
          {admin && <>
            {item.archived && <button className="text-button" onClick={() => setDialog({ mode:'restore',id:item.id })}>{t("Restore customer")}</button>}
            <button className="text-button" onClick={() => setDialog({ mode:'remove',id:item.id })}>{t("Remove customer")}</button>
          </>}
        </div> },
      ]} />
      {dialog?.mode === 'edit' && <FormDialog title={selected ? t("Edit customer") : t("Add customer")} onClose={close} onSubmit={async (form) => {
        await saveCustomer({ name:String(form.get('name')).trim(), notes:String(form.get('notes')).trim() }, selected?.id);
        notify(selected ? 'Customer updated.' : 'Customer added.'); saved();
      }}><Field label={t("Customer name")} full><input name="name" defaultValue={selected?.name} required maxLength={160} /></Field><Field label="Notes" full><textarea name="notes" defaultValue={selected?.notes} maxLength={500} /></Field></FormDialog>}
      {(restoring || dialog?.mode === 'remove') && selected && admin && <FormDialog
        title={t(restoring ? 'Restore customer' : 'Remove customer')}
        onClose={close} submit={t(restoring ? 'Restore customer' : 'Remove customer')} danger={!restoring}
        onSubmit={async () => {
          if (restoring) await saveCustomer({ archived:false },selected.id);
          else await deleteCustomer(selected.id);
          notify(restoring ? 'Customer restored.' : 'Customer permanently removed.');
          saved();
        }}>
        <strong className="full">{selected.name}</strong>
        <p className="full">{t(restoring ? 'This customer will appear in the new-order selector.' : 'This permanently removes the customer. If they have linked transactions, correct the name using Edit.')}</p>
      </FormDialog>}
      {dialog?.mode === 'view' && selected && !activeOrder && <Dialog title={selected.name} onClose={close} wide>
        <Details entries={[[ 'Registered',dateTime(selected.created_at) ],['Notes',selected.notes || '—'],['Orders',selected.count],
          ['Purchases',money(selected.total)],['Recorded payments',money(selected.paid)],['Total outstanding',money(selected.balance)],
          ['Current bazaar outstanding',money(selected.currentOutstanding)],['Previous bazaar outstanding',money(selected.previousOutstanding)],['Latest order',dateTime(selected.latest)]]} />
        <h3 className="section-label">{t("Order history")}</h3><SalesTable orders={selected.orders} compact paymentsByOrder={payByOrder} events={events} onView={(sale) => setOrder({ id:sale.id, mode:'view' })} onPay={(sale) => setOrder({ id:sale.id, mode:'pay' })} />
        <h3 className="section-label">{t("Imported previous balances")}</h3>
        <PreviousBalanceTable rows={selected.imports} customers={data.customers} events={events} onAction={setPrevious} />
        <h3 className="section-label">{t("Payment history")}</h3><DataTable rows={selected.payments} empty={t("No payments recorded")} columns={[
          { key:'order', label:'Source', render:(item) => item.balance_id ? 'Imported balance · ' + dateOnly(item.bazaar_date) : orderNumber(data.sales.find((sale) => sale.id === item.sale_id)) },
          { key:'paid_at', label:'Date', render:(item) => dateTime(item.paid_at) },{ key:'method', label:'Method' },{ key:'amount', label:'Amount', render:(item) => money(item.amount) },{ key:'reference', label:'Reference' },
        ]} />{admin && <div className="form-actions">
          {selected.archived && <button className="button secondary" onClick={() => setDialog({ mode:'restore',id:selected.id })}>{t("Restore customer")}</button>}
          <button className="button danger" onClick={() => setDialog({ mode:'remove',id:selected.id })}>{t("Remove customer")}</button></div>}
      </Dialog>}
      {activeOrder && <OrderDetails sale={activeOrder} payments={data.payments} recorders={data.recorders} customers={data.customers} initial={order.mode} onClose={() => setOrder(null)} onSaved={query.reload} />}
      {previous && <PreviousBalanceDialog action={previous} data={data} onClose={() => setPrevious(null)} onChanged={query.reload} />}
      </>;
    }}</Load>
  </>;
}
