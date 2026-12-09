import { translate as t, useLanguage } from '../localization/language';
import { lazy, Suspense, useState } from 'react';
import { Banknote, HandCoins, Hourglass, Plus, Users, Wallet } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { BazaarSelect, DateRange, Field, Header, Load, SearchField, Select, Status, Tabs } from '../components/Ui';
import DataTable from '../components/DataTable';
import RowActions from '../components/RowActions';
import SalesTable from '../components/SalesTable';
import { PreviousBalanceDialog, PreviousBalanceTable } from '../components/PreviousBalance';
import { OrderDetails } from '../components/OrderDetails';
import { Dialog } from '../components/ConfirmDialog';
import StatCard from '../components/StatCard';
import Receipt from '../components/Receipt';
import LoadingSpinner from '../components/LoadingSpinner';
import { CustomerDebtPayment, CustomerPaymentReceipt } from '../components/CustomerDebtPayment';
import { useData } from '../hooks/useData';
import { useBazaar, useBazaarScope } from '../hooks/useBazaar';
import { useAuth } from '../hooks/useAuth';
import { receiptsData } from '../services/previousBalanceService';
import { listCustomerPaymentReceipts } from '../services/paymentService';
import { paymentSubmissionCount } from '../services/gcashService';
import { dateOnly, dateTime, inRange } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, indexBy, labelFor, matches, orderDigits, orderNumber, paymentLabels, sumMoney, validSales } from '../utils/calculations';
import { groupCollectionHistory } from '../utils/debtPayments';

const tabs = [['outstanding','All Outstanding Balances'],['all','All Payments'],['unpaid','Unpaid'],['partial','Partially Paid'],['paid','Fully Paid']];
const GcashSubmissions = lazy(() => import('../components/GcashSubmissions'));
const loadPending = async () => {
  try { return await paymentSubmissionCount(); }
  catch (error) { if (error.cause?.code!=='PGRST202') throw error; return null; }
};
const noPending = () => null;
const sources = [['previous','Previous Bazaars'],['current','Current Bazaar'],['imported','Imported Previous Balances']];
export default function Payments() {
  useLanguage();
  const query = useData(receiptsData,'orders customers receivables');
  const { events, active, selected:focusedEvent, eventsQuery } = useBazaar();
  const [eventId, setEventId] = useBazaarScope('');
  const admin = useAuth().profile.role === 'admin';
  const [params, setParams] = useSearchParams();
  const paymentTabs = admin ? [...tabs.slice(0,1),['submissions','Submitted Payments'],...tabs.slice(1)] : tabs;
  const tab = paymentTabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'outstanding';
  const pending = useData(admin && tab!=='submissions' ? loadPending : noPending,admin && tab!=='submissions' ? 'finance' : '');
  const receiptHistory = useData(tab === 'all' ? listCustomerPaymentReceipts : noPending,tab === 'all' ? 'orders receivables' : '');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ status:'', source:'' });
  const [detail, setDetail] = useState(null);
  const [previous, setPrevious] = useState(null);
  const [expanded,setExpanded] = useState(null);
  const [paying,setPaying] = useState(null);
  const [receipt,setReceipt] = useState(null);
  const originalDate = params.get('date') || '';
  const eventName = (id) => events.find((event) => event.id === id)?.name || '—';
  return <><Header title={t("Payments & Unpaid Orders")} subtitle={t("Record collections and follow up on balances across bazaars.")}>
    {admin && query.data && <button className="button primary" onClick={() => setPrevious({ mode:'add' })}><Plus size={17} />{t(" Add Previous Balance")}</button>}
  </Header>
    <Tabs items={paymentTabs} value={tab} onChange={(id) => { setParams(originalDate && id!=='submissions' ? { tab:id,date:originalDate } : { tab:id }); setFilter({ ...filter, status:'' }); setExpanded(null); }} />
    {tab==='submissions' ? <Suspense fallback={<LoadingSpinner />}><GcashSubmissions onChanged={query.reload} /></Suspense> :
    <Load query={eventsQuery}>{() => <Load query={query}>{(data) => {
      const bySale = indexBy(data.sales);
      const paysBySale = groupBy(data.payments,'sale_id');
      const byEvent = indexBy(events);
      const byCustomer = indexBy(data.customers);
      const byBalance = indexBy(data.previousBalances);
      const isCurrent = (sale) => sale.event_id === active?.id;
      const recordedDate = (sale) => byEvent.get(sale.event_id)?.event_date;
      const customerName = (row) => byCustomer.get(row.customer_id)?.name;
      const inScope = (row, date, source, ...terms) => row
        && (eventId === '' || (eventId && row.event_id === eventId)) && (!originalDate || originalDate === date)
        && (!filter.status || row.status === filter.status)
        && (!filter.source || filter.source === source || (filter.source === 'previous' && source === 'imported'))
        && matches(search,...terms);
      const inSalesScope = (sale) => sale && inScope(sale,recordedDate(sale),isCurrent(sale) ? 'current' : 'previous',
        sale.customer_name,customerName(sale),orderNumber(sale),orderDigits(sale),sale.order_no);
      const inPreviousScope = (row) => row && inScope(row,row.bazaar_date,'imported',customerName(row));
      const recordedSales = validSales(data.sales);
      const sales = recordedSales.filter((sale) => inSalesScope(sale) && inRange(sale.created_at,filter.from,filter.to));
      const imports = data.previousBalances.filter((row) => inPreviousScope(row) && inRange(row.bazaar_date,filter.from,filter.to));
      const outstanding = recordedSales.filter((sale) => Number(sale.balance) > 0);
      const importedOutstanding = data.previousBalances.filter((row) => !row.voided_at && Number(row.balance) > 0);
      const previousTotal = sumMoney([...outstanding.filter((sale) => !isCurrent(sale)),...importedOutstanding],'balance');
      const currentTotal = sumMoney(outstanding.filter(isCurrent),'balance');
      const selectedTotal = eventId ? sumMoney([...outstanding,...importedOutstanding].filter((row) => row.event_id === eventId),'balance') : null;
      const customerCount = new Set([...outstanding,...importedOutstanding].map((row) => row.customer_id).filter(Boolean)).size;
      const payments = [...data.payments.filter((pay) => inSalesScope(bySale.get(pay.sale_id))),
        ...data.previousCollections.filter((pay) => inPreviousScope(byBalance.get(pay.balance_id)))]
        .filter((pay) => inRange(pay.paid_at,filter.from,filter.to)).sort((a,b) => b.paid_at.localeCompare(a.paid_at));
      const selected = detail && bySale.get(detail.id);
      const matchesTab = (row) => tab === 'outstanding' ? !row.voided_at && Number(row.balance) > 0 : row.status === tab;
      const saleDebt = (row) => ({...row,kind:'order',date:recordedDate(row)});
      const previousDebt = (row) => ({...row,kind:'previous',date:row.bazaar_date});
      const groups = groupBy([...sales.filter(matchesTab).map(saleDebt),...imports.filter(matchesTab).map(previousDebt)],
        (row) => row.customer_id ?? ('order:' + row.id));
      const customerRows = [...groups].map(([id,debts]) => ({
        id,debts, customerId:debts[0].customer_id, name:customerName(debts[0]) ?? debts[0].customer_name ?? t('Customer'),
        balance:sumMoney(debts,'balance'), status:debts.some((row) => row.status === 'partial') ? 'partial' : 'unpaid',
      })).sort((a,b) => a.name.localeCompare(b.name));
      const payingDebts = paying ? [
        ...outstanding.filter((row) => row.customer_id === paying.id).map(saleDebt),
        ...importedOutstanding.filter((row) => row.customer_id === paying.id).map(previousDebt),
      ] : [];
      const receipts = indexBy(receiptHistory.data ?? []);
      const groupedPayments = tab === 'all' ? groupCollectionHistory(payments) : [];
      function paymentSaved(result) {
        setPaying(null); setReceipt(result); query.reload();
        if (tab === 'all') receiptHistory.reload();
      }
      function transactionTables(orderRows, importedRows, grouped = false) {
        return <>
          {(orderRows.length > 0 || (!grouped && filter.source !== 'imported')) && <><h2 className="section-label">{t("Recorded Bazaar Orders")}</h2>
            <SalesTable compact actionMenu orders={orderRows} empty={t("No matching orders")} events={events} paymentsByOrder={paysBySale}
              source={(sale) => isCurrent(sale) ? 'Current bazaar order' : 'Previous bazaar order'}
              onView={(sale) => setDetail({ id:sale.id, mode:'view' })} onPay={(sale) => setDetail({ id:sale.id, mode:'pay' })} /></>}
          {(importedRows.length > 0 || (!grouped && filter.source !== 'current')) && <><h2 className="section-label">{t("Imported Previous Balances")}</h2>
            <PreviousBalanceTable actionMenu showPriorPayments={grouped} rows={importedRows} customers={data.customers} events={events} onAction={setPrevious} /></>}
        </>;
      }
      return <>{pending.data>0 && <p className="notice">{t('{count} pending payments',{count:pending.data})} <button className="text-button" onClick={() => setParams({tab:'submissions'})}>{t('View details')}</button></p>}
        <div className="stat-grid">
        {selectedTotal != null && <StatCard label={t("Selected bazaar balance")} value={money(selectedTotal)} icon={Hourglass} tone="red" />}
        <StatCard label={t("Total outstanding balance")} value={money(sumMoney([...outstanding,...importedOutstanding],'balance'))} icon={Hourglass} tone="red" detail={t("All bazaars")} />
        <StatCard label={t("Previous bazaar balances")} value={money(previousTotal)} icon={Hourglass} tone="red" />
        <StatCard label={t("Current bazaar balances")} value={money(currentTotal)} icon={Wallet} />
        <StatCard label={t("Customers with outstanding balances")} value={number(customerCount)} icon={Users} />
        <StatCard label={t("Collected payments")} value={money(sumMoney(payments,'amount'))} icon={HandCoins} />
        <StatCard label={t("Cash payments")} value={money(sumMoney(payments.filter((pay) => pay.method === 'Cash'),'amount'))} icon={Banknote} /><StatCard label={t("GCash payments")} value={money(sumMoney(payments.filter((pay) => pay.method === 'GCash'),'amount'))} icon={Wallet} />
      </div>
        <div className="toolbar card-toolbar">
          <SearchField value={search} onChange={setSearch} placeholder={t("Customer or order number")} />
          <Select label={t("Balance source")} translateOptions options={sources} empty={t("All sources")} value={filter.source} onChange={(event) => setFilter({ ...filter, source:event.target.value })} />
          <BazaarSelect value={eventId} onChange={(id) => { setEventId(id); setDetail(null); setPrevious(null); setExpanded(null); }} modes={[[ '', 'All bazaars' ]]} />
          {eventId !== '' && <button className="button secondary" onClick={() => {
            setEventId(''); setSearch(''); setFilter({status:'',source:''}); setDetail(null); setPrevious(null); setExpanded(null); setParams({tab:'outstanding'});
          }}>{t("Outstanding balances across all bazaars")}</button>}
          <Field label={t("Original bazaar date")}><input type="date" value={originalDate} onChange={(event) => setParams(event.target.value ? { tab,date:event.target.value } : { tab })} /></Field>
          <DateRange filters={filter} setFilters={setFilter} />
          {(tab === 'all' || tab === 'outstanding') && <Select label={t("Payment status")} translateOptions options={tab === 'outstanding' ? paymentLabels.filter(([value]) => ['partial','unpaid'].includes(value)) : paymentLabels}
            empty={t("All statuses")} value={filter.status} onChange={(event) => setFilter({ ...filter, status:event.target.value })} />}
        </div>
        {tab === 'all' ? <Load query={receiptHistory}>{() => <DataTable rows={groupedPayments} empty={t("No matching payments")} columns={[
          { key:'order', label:'Source', render:(row) => row.customer_payment_id
            ? t(row.amount < 0 ? 'Customer payment reversal' : 'Consolidated payment')
            : row.balance_id ? t('Imported previous balance') : orderNumber(bySale.get(row.sale_id)) },
          { key:'customer', label:'Customer', render:(row) => receipts.get(row.customer_payment_id)?.customer_name
            ?? (row.balance_id ? customerName(row) : bySale.get(row.sale_id)?.customer_name) },
          { key:'amount', label:'Amount', render:(row) => <strong className={row.amount < 0 ? 'red-text' : ''}>{money(row.amount)}</strong> },
          { key:'method', label:'Method' }, { key:'reference', label:'Reference', render:(row) => row.customer_payment_id && row.amount>0
            ? receipts.get(row.customer_payment_id)?.reference || null : row.reference }, { key:'paid_at', label:'Collected at', render:(row) => dateTime(row.paid_at) },
          { key:'event', label:'Original bazaar', render:(row) => [...new Set((row.allocations ?? [row]).map((item) =>
            item.balance_id ? dateOnly(item.bazaar_date) : eventName(item.event_id)))].join(', ') },
          { key:'collection', label:'Collection bazaar', render:(row) => eventName(row.collection_event_id) },
          { key:'actions', label:'Actions', render:(row) => row.customer_payment_id
            ? <button className="text-button" disabled={!receipts.has(row.customer_payment_id)} onClick={() => setReceipt(receipts.get(row.customer_payment_id))}>{t('View receipt')}</button>
            : row.balance_id ?
            <RowActions label={t("Actions for payment from ") + (customerName(row) ?? t("previous balance"))} actions={[
              { label:'View Payment History', onSelect:() => setPrevious({ mode:'history', id:row.balance_id }) },
            ]} /> :
            <RowActions label={t("Actions for payment on ") + orderNumber(bySale.get(row.sale_id))} actions={[
              { label:'View order', onSelect:() => setDetail({ id:row.sale_id, mode:'view' }) },
              { label:'Receipt', onSelect:() => setDetail({ id:row.sale_id, payment:row }) },
            ]} /> },
        ]} />}</Load> : tab === 'outstanding' ? <>
          <h2 className="section-label">{t('Customers with outstanding balances')}</h2>
          <DataTable rows={customerRows} expandedId={expanded}
            renderExpanded={(row) => <div className="customer-event-body">{transactionTables(
              row.debts.filter((debt) => debt.kind === 'order'),row.debts.filter((debt) => debt.kind === 'previous'),true)}</div>}
            empty={t('No outstanding customers for this view')} columns={[
              {key:'name',label:'Customer',render:(row) => <strong>{row.name}</strong>},
              {key:'count',label:'Outstanding transactions',render:(row) => number(row.debts.length)},
              {key:'balance',label:'Total outstanding balance',render:(row) => money(row.balance)},
              {key:'status',label:'Payment status',render:(row) => <Status value={labelFor(row.status)} />},
              {key:'actions',label:'Actions',render:(row) => <div className="table-actions">
                {(admin || row.debts.some((debt) => debt.kind === 'order')) && <button className="text-button" onClick={() => row.customerId
                  ? setPaying({id:row.customerId,name:row.name}) : setDetail({id:row.debts[0].id,mode:'pay'})}>{t('Record payment')}</button>}
                <button className="text-button" aria-expanded={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? null : row.id)}>
                  {t(expanded === row.id ? 'Hide transactions' : 'View transactions')}
                </button>
              </div>},
            ]} />
        </> : transactionTables(sales.filter(matchesTab),imports.filter(matchesTab))}
        {paying && <CustomerDebtPayment key={paying.id} customer={paying} debts={payingDebts} selectedEvent={focusedEvent}
          startWithAll={eventId === ''} onClose={() => setPaying(null)} onSaved={paymentSaved} onRefresh={query.reload} />}
        {receipt && <CustomerPaymentReceipt key={receipt.id} receipt={receipt} onClose={() => setReceipt(null)} onChanged={paymentSaved} />}
        {previous && <PreviousBalanceDialog action={previous} data={data} onClose={() => setPrevious(null)} onChanged={query.reload} />}
        {selected && (detail.payment ? <Dialog title={t("Payment receipt")} onClose={() => setDetail(null)}><Receipt sale={selected} payment={detail.payment} /><div className="form-actions"><button className="button primary" onClick={() => window.print()}>{t("Print receipt")}</button></div></Dialog> :
          <OrderDetails key={selected.id + detail.mode} sale={selected} payments={data.payments} customers={data.customers} recorders={data.recorders} initial={detail.mode} onClose={() => setDetail(null)} onSaved={query.reload} />)}
      </>;
    }}</Load>}</Load>}
  </>;
}
