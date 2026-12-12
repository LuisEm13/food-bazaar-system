import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useMemo, useState } from 'react';
import { Archive, Eye, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useRealtimeStatus } from '../hooks/useRealtime';
import { useToast } from '../hooks/useToast';
import { customerHistory, receiptsData } from '../services/previousBalanceService';
import { customerDirectory, deleteCustomer, saveCustomer } from '../services/customerService';
import { Details, Field, FormDialog, Header, Load, SearchField, Select, Tabs } from '../components/Ui';
import DataTable from '../components/DataTable';
import CustomerSelectionTable from '../components/CustomerSelectionTable';
import { Dialog } from '../components/ConfirmDialog';
import { OrderDetails } from '../components/OrderDetails';
import SalesTable from '../components/SalesTable';
import RowActions from '../components/RowActions';
import { PreviousBalanceDialog, PreviousBalanceTable } from '../components/PreviousBalance';
import { dateOnly, dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { groupBy, matches, orderNumber, sumMoney, validSales } from '../utils/calculations';

function customerTotals(data, activeId) {
  const byCustomer = groupBy(data.sales,'customer_id');
  const payByOrder = groupBy(data.payments,'sale_id');
  const importsByCustomer = groupBy(data.previousBalances,'customer_id');
  const collectionsByCustomer = groupBy(data.previousCollections,'customer_id');
  return data.customers.map((customer) => {
    const orders = byCustomer.get(customer.id) || [];
    const valid = validSales(orders);
    const imports = importsByCustomer.get(customer.id) || [];
    const payments = [...orders.flatMap((sale) => payByOrder.get(sale.id) || []), ...(collectionsByCustomer.get(customer.id) || [])]
      .sort((a,b) => b.paid_at.localeCompare(a.paid_at));
    const currentOutstanding = sumMoney(valid.filter((sale) => sale.event_id === activeId),'balance');
    const previousOutstanding = sumMoney([...valid.filter((sale) => sale.event_id !== activeId),...imports.filter((row) => !row.voided_at)],'balance');
    return { ...customer, count:valid.length, total:sumMoney(valid,'total'), paid:sumMoney(payments,'amount'),
      currentOutstanding, previousOutstanding, balance:currentOutstanding + previousOutstanding, latest:orders[0]?.created_at };
  });
}

function CustomerRemoveDialog({ customer, removeLabel, onClose, onAction, onSaved }) {
  const [blockedByDatabase,setBlockedByDatabase] = useState(false);
  const title = t('Permanently remove customer?');
  if (blockedByDatabase || customer.orders.length || customer.imports.length || customer.payments.length) {
    return <Dialog title={title} onClose={onClose}>
      <strong>{customer.name}</strong>
      <p className="notice error" role="alert">{t('This customer has recorded transactions or payments. You can archive or edit this customer.')}</p>
      <p className="muted">{t('For a duplicate with financial history, correct the name or have the records safely merged.')}</p>
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose}>{t('Cancel')}</button>
        <button type="button" className="button secondary" onClick={() => onAction('edit')}>{t('Edit')}</button>
        {!customer.archived && <button type="button" className="button primary" onClick={() => onAction('archive')}>{t('Archive')}</button>}
      </div>
    </Dialog>;
  }
  return <FormDialog title={title} onClose={onClose} submit={removeLabel} danger onSubmit={async () => {
    try { await deleteCustomer(customer.id); }
    catch (problem) {
      if (problem.cause?.message !== 'This customer has linked records. Edit their name to correct it.' && problem.cause?.code !== '23503') throw problem;
      setBlockedByDatabase(true);
      return;
    }
    onSaved();
  }}>
    <strong className="full">{customer.name}</strong>
    <p className="full">{t('This will permanently delete the customer. This action cannot be undone.')}</p>
  </FormDialog>;
}

export default function Customers() {
  const language = useLanguage();
  const { profile } = useAuth();
  const { events, active } = useBazaar();
  const notify = useToast();
  const activeId = active?.id;
  const loadDirectory = useCallback(async (signal) => {
    const directory = await customerDirectory(activeId,signal);
    if (directory) return { clients:directory };
    const fallback = await receiptsData();
    return { clients:customerTotals(fallback,activeId),fallback };
  },[activeId]);
  const query = useData(loadDirectory,'customers orders receivables',{abortable:true,scope:activeId ?? 'customer-directory'});
  const realtimeStatus = useRealtimeStatus();
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('active');
  const [balanceFilter,setBalanceFilter] = useState('all');
  const [dialog, setDialog] = useState(null);
  const [order, setOrder] = useState(null);
  const [previous, setPrevious] = useState(null);
  const detailId = ['view','remove'].includes(dialog?.mode) ? dialog.id : null;
  const remoteDetail = detailId && query.data && !query.data.fallback ? detailId : null;
  const loadDetail = useCallback((signal) => remoteDetail ? customerHistory(remoteDetail,signal) : null,[remoteDetail]);
  const detail = useData(loadDetail,remoteDetail ? 'customers orders receivables' : '',{abortable:true});
  const history = query.data?.fallback ?? detail.data;
  const payByOrder = useMemo(() => groupBy(history?.payments ?? [],'sale_id'),[history]);
  const admin = profile.role === 'admin';
  const restoring = dialog?.mode === 'restore';
  const removeLabel = language === 'fil' ? 'Alisin' : 'Remove';
  const restoreLabel = language === 'fil' ? 'Ibalik' : 'Restore';
  const close = () => setDialog(null);
  const saved = (message) => {
    notify(message); close();
    if (realtimeStatus !== 'Live') query.reload();
  };
  function reloadDetails() { query.reload(); detail.reload(); }
  return <><Header title={t("Customers")} subtitle={t("Find customer details, order history, and unpaid balances.")}><button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} />{t(" Add customer")}</button></Header>
    <Load query={query}>{(data) => {
      const { clients } = data;
      const archivedCount = clients.filter((customer) => customer.archived).length;
      const visible = clients.filter((customer) => Boolean(customer.archived) === (scope === 'archived') && matches(search,customer.name)
        && (balanceFilter !== 'unpaid' || customer.balance > 0));
      const entry = clients.find((customer) => customer.id === dialog?.id);
      const orders = history?.sales.filter((sale) => sale.customer_id === entry?.id) ?? [];
      const imports = history?.previousBalances.filter((item) => item.customer_id === entry?.id) ?? [];
      const payments = [...orders.flatMap((sale) => payByOrder.get(sale.id) || []),
        ...(history?.previousCollections.filter((item) => item.customer_id === entry?.id) ?? [])]
        .sort((a,b) => b.paid_at.localeCompare(a.paid_at));
      const selected = entry && { ...entry, orders, imports, payments };
      const activeOrder = order && orders.find((sale) => sale.id === order.id);
      return <><Tabs items={[[ 'active',`${t('Active Customers')} (${clients.length-archivedCount})` ],
        ['archived',`${t('Archived')} (${archivedCount})`]]} value={scope} onChange={setScope} />
      <div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search customer name")} />
        <Select label={t("Show customers")} value={balanceFilter} onChange={(event) => setBalanceFilter(event.target.value)}
          options={[[ 'all',t('All customers') ],['unpaid',t('Outstanding balance')]]} /></div>
      <CustomerSelectionTable key={JSON.stringify([scope,search,balanceFilter])} rows={visible} empty={t("No matching customers")}
        admin={admin} archived={scope === 'archived'} removeLabel={removeLabel} restoreLabel={restoreLabel} onSaved={saved} columns={[
        { key:'name', label:'Customer', render:(item) => <strong>{item.name}</strong> }, { key:'count', label:'Orders' },
        { key:'total', label:'Purchases', render:(item) => money(item.total) }, { key:'paid', label:'Payments', render:(item) => money(item.paid) },
        { key:'balance', label:'Outstanding', render:(item) => <strong className={item.balance > 0 ? 'red-text' : ''}>{money(item.balance)}</strong> },
        { key:'latest', label:'Latest order', render:(item) => dateTime(item.latest) },
        { key:'actions', label:'Actions', render:(item) => {
          const action = (mode,label,icon,danger=false) => ({ label,icon,danger,onSelect:() => setDialog({ mode,id:item.id }) });
          return <RowActions label={t('Actions for ') + item.name} actions={[
            action('view','View',Eye),
            ...(!item.archived ? [action('edit','Edit',Pencil)] : []),
            ...(admin ? [item.archived ? action('restore',restoreLabel,RotateCcw) : action('archive','Archive',Archive),
              action('remove',removeLabel,Trash2,true)] : []),
          ]} />;
        } },
      ]} />
      {dialog?.mode === 'edit' && (!dialog.id || selected) && <FormDialog draft="customer" record={selected?.id} eventId="general"
        revision={selected?.updated_at} protectRevision title={selected ? t("Edit customer") : t("Add customer")} onClose={close} onSubmit={async (form) => {
        await saveCustomer({ name:String(form.get('name')).trim(), notes:String(form.get('notes')).trim() }, selected?.id,selected?.updated_at);
        saved(selected ? 'Customer updated.' : 'Customer added.');
      }}><Field label={t("Customer name")} full><input name="name" defaultValue={selected?.name} required maxLength={160} /></Field><Field label="Notes" full><textarea name="notes" defaultValue={selected?.notes} maxLength={500} /></Field></FormDialog>}
      {(restoring || dialog?.mode === 'archive') && selected && admin && <FormDialog
        title={t(restoring ? 'Restore customer' : 'Archive customer?')}
        onClose={close} submit={restoring ? restoreLabel : 'Archive'}
        onSubmit={async () => {
          await saveCustomer({ archived:!restoring },selected.id);
          saved(restoring ? 'Customer restored.' : 'Customer archived.');
        }}>
        <strong className="full">{selected.name}</strong>
        <p className="full">{t(restoring ? 'This customer will appear in the new-order selector.' : 'The customer will leave the active list. Their transactions, payments, and purchase history will stay available. You can restore them at any time.')}</p>
      </FormDialog>}
      {detailId && selected && !history && <Dialog title={selected.name} onClose={close}><Load query={detail}>{() => null}</Load></Dialog>}
      {dialog?.mode === 'remove' && selected && admin && history && <CustomerRemoveDialog key={selected.id} customer={selected} removeLabel={removeLabel}
        onClose={close} onAction={(mode) => setDialog({mode,id:selected.id})} onSaved={() => saved('Customer permanently removed.')} />}
      {dialog?.mode === 'view' && selected && history && !activeOrder && <Dialog title={selected.name} onClose={close} wide>
        <Details entries={[[ 'Registered',dateTime(selected.created_at) ],['Notes',selected.notes || '—'],['Orders',selected.count],
          ['Purchases',money(selected.total)],['Recorded payments',money(selected.paid)],['Total outstanding',money(selected.balance)],
          ['Current bazaar outstanding',money(selected.currentOutstanding)],['Previous bazaar outstanding',money(selected.previousOutstanding)],['Latest order',dateTime(selected.latest)]]} />
        <h3 className="section-label">{t("Order history")}</h3><SalesTable orders={selected.orders} compact paymentsByOrder={payByOrder} events={events} onView={(sale) => setOrder({ id:sale.id, mode:'view' })} onPay={(sale) => setOrder({ id:sale.id, mode:'pay' })} />
        <h3 className="section-label">{t("Imported previous balances")}</h3>
        <PreviousBalanceTable rows={selected.imports} customers={clients} events={events} onAction={setPrevious} />
        <h3 className="section-label">{t("Payment history")}</h3><DataTable rows={selected.payments} empty={t("No payments recorded")} columns={[
          { key:'order', label:'Source', render:(item) => item.balance_id ? 'Imported balance · ' + dateOnly(item.bazaar_date) : orderNumber(orders.find((sale) => sale.id === item.sale_id)) },
          { key:'paid_at', label:'Date', render:(item) => dateTime(item.paid_at) },{ key:'method', label:'Method' },{ key:'amount', label:'Amount', render:(item) => money(item.amount) },{ key:'reference', label:'Reference' },
        ]} />{admin && <div className="form-actions">
          <button className="button secondary" onClick={() => setDialog({ mode:selected.archived ? 'restore' : 'archive',id:selected.id })}>
            {selected.archived ? restoreLabel : t('Archive')}
          </button>
          <button className="button danger" onClick={() => setDialog({ mode:'remove',id:selected.id })}>{removeLabel}</button></div>}
      </Dialog>}
      {activeOrder && <OrderDetails sale={activeOrder} payments={history.payments} recorders={history.recorders} customers={clients} initial={order.mode} onClose={() => setOrder(null)} onSaved={reloadDetails} />}
      {previous && history && <PreviousBalanceDialog action={previous} data={{ ...history,customers:clients }} onClose={() => setPrevious(null)} onChanged={reloadDetails} />}
      </>;
    }}</Load>
  </>;
}
