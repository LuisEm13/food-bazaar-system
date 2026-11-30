import { useCallback, useState } from 'react';
import { CalendarDays, MapPin, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { listPreviousBazaars, saveEvent, savePreviousBazaar, setEventStatus } from '../services/bazaarService';
import { compareEvents, financialSummary, reportData, staffData } from '../services/reportService';
import { Dialog } from '../components/ConfirmDialog';
import { Details, Field, FormDialog, Header, Load, SearchField, Select, Status, Tabs } from '../components/Ui';
import EmptyState from '../components/EmptyState';
import DataTable from '../components/DataTable';
import SalesTable from '../components/SalesTable';
import ReportMetrics from '../components/ReportMetrics';
import { PreviousBazaarDetails, PreviousBazaarForm } from '../components/PreviousBazaar';
import { OrderDetails } from '../components/OrderDetails';
import { dateOnly, dateTime, day, fromLocal, localTime } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, humanize, indexBy, matches, orderNumber, sum, sumMoney } from '../utils/calculations';
import { productSales, scopeData } from '../utils/reporting';

const states = [['upcoming','Upcoming'],['active','Active'],['completed','Completed'],['cancelled','Cancelled']];
const actionLabel = { active:'Start bazaar', completed:'Complete bazaar', cancelled:'Cancel bazaar' };
export default function BazaarHistory() {
  const admin = useAuth().profile.role === 'admin';
  const { events, active, settings, eventsQuery } = useBazaar();
  const notify = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [dialog, setDialog] = useState(null);
  const [date, setDate] = useState(() => day());
  const close = () => setDialog(null);
  const loadSummaries = useCallback(() => admin ? compareEvents(events) : Promise.resolve([]),[admin,events]);
  const totals = useData(loadSummaries);
  const loadPrevious = useCallback(() => admin ? listPreviousBazaars() : Promise.resolve([]),[admin]);
  const previous = useData(loadPrevious);
  const previousRecord = previous.data?.find((item) => item.id === dialog?.id);
  const showPrevious = admin && (!status || status === 'completed');
  const selected = events.find((item) => item.id === dialog?.id);
  const edit = (record) => { setDate(record?.event_date || day()); setDialog({ mode:'edit', id:record?.id }); };
  return <><Header title="Bazaar History" subtitle="Start a bazaar, review past events, and trace their sales and collections.">
    {admin && <><Link className="button secondary" to="/reports?tab=compare">Compare bazaars</Link><button className="button secondary" onClick={() => setDialog({ mode:'previous-edit', requestId:crypto.randomUUID() })}><Plus size={17} /> Add Previous Bazaar</button><button className="button primary" onClick={() => edit()}><Plus size={17} /> Add bazaar</button></>}
  </Header><div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder="Bazaar name or location" /><Select label="Status" empty="All statuses" options={states} value={status} onChange={(e) => setStatus(e.target.value)} /></div>
  <Load query={eventsQuery}>{() => <Load query={totals}>{(summaries) => {
    const summaryMap = indexBy(summaries);
    const visible = events.filter((event) => matches(search,event.name,event.location) && (!status || status === event.status));
    if (!visible.length) {
      if (showPrevious && (previous.loading || previous.data?.some((event) => matches(search,event.name)))) return null;
      return <EmptyState title="No matching bazaars">{admin ? 'Add a bazaar or record a previous one.' : 'Events will appear when an administrator creates them.'}</EmptyState>;
    }
    return <div className="event-grid">{visible.map((event) => {
      const summary = summaryMap.get(event.id);
      return <article className={'event-card ' + (event.status === 'active' ? 'current' : '')} key={event.id}>
        <div className="event-card-head"><span className="stat-icon gold"><CalendarDays size={21} /></span><Status value={event.status} /></div>
        <h2>{event.name}</h2><p className="event-date">{dateOnly(event.event_date)}</p>{event.location && <p className="event-place"><MapPin size={16} /> {event.location}</p>}
        {summary && <Details entries={[
          ['Capital',money(summary.capital)],['Sales',money(summary.sales)],['Collections',money(summary.collected)],['Expenses',money(summary.expenses)],
          ['Net profit',summary.profit == null ? 'Unavailable' : money(summary.profit)],['Unpaid balance',money(summary.unpaid)],['Orders',number(summary.orders)],['Items sold',number(summary.items)],
          ['Outstanding Abono',money(summary.outstanding_reimbursements ?? 0)],
        ]} />}
        <div className="actions wrap"><button className="button secondary" onClick={() => setDialog({ mode:'view', id:event.id })}>View event</button>
          {admin && event.status !== 'cancelled' && <button className="button secondary" onClick={() => edit(event)}>Edit</button>}
          {admin && event.status === 'upcoming' && <button className="button primary" disabled={Boolean(active)} title={active ? 'Complete the current bazaar first' : undefined} onClick={() => setDialog({ mode:'transition', id:event.id, status:'active' })}>Start</button>}
          {admin && event.status === 'active' && <button className="button primary" onClick={() => setDialog({ mode:'transition', id:event.id, status:'completed' })}>Complete</button>}
        </div>
      </article>;
    })}</div>;
  }}</Load>}</Load>
  {showPrevious && <Load query={previous}>{(records) => {
    const visible = records.filter((event) => matches(search,event.name));
    if (!visible.length) return null;
    return <section><div className="section-heading"><h2>Previous Bazaars</h2></div><div className="event-grid">{visible.map((event) => <article className="event-card" key={event.id}>
      <div className="event-card-head"><span className="stat-icon gold"><CalendarDays size={21} /></span><Status value="Completed" /></div>
      <h2>{event.name}</h2><p className="event-date">{dateOnly(event.event_date)}</p>
      <Details entries={[[ 'Net profit',money(event.net_profit) ],['Recording method',event.recording_method === 'complete' ? 'Complete Financial Summary' : 'Total Profit Only']]}/>
      <div className="actions wrap"><button className="button secondary" onClick={() => setDialog({ mode:'previous-view', id:event.id })}>View event</button><button className="button secondary" onClick={() => setDialog({ mode:'previous-edit', id:event.id })}>Edit</button></div>
    </article>)}</div></section>;
  }}</Load>}
  {dialog?.mode === 'previous-edit' && <PreviousBazaarForm record={previousRecord} onClose={close} onSave={async (values) => {
    await savePreviousBazaar({ ...values, id:previousRecord?.id ?? dialog.requestId });
    notify(previousRecord ? 'Previous bazaar updated.' : 'Previous bazaar recorded.');
    close(); previous.reload();
  }} />}
  {dialog?.mode === 'previous-view' && previousRecord && <PreviousBazaarDetails record={previousRecord} onClose={close} />}
  {dialog?.mode === 'edit' && <FormDialog title={selected ? 'Edit bazaar' : 'Add bazaar'} onClose={close} onSubmit={async (form) => {
    const starts = fromLocal(form.get('start')), ends = fromLocal(form.get('end'));
    if (starts && ends && starts >= ends) throw new Error('The end time must follow the start time.');
    await saveEvent({ name:String(form.get('name')).trim(), event_date:date, starts_at:starts, ends_at:ends, location:String(form.get('location')).trim(), description:form.get('description') },selected?.id);
    notify(selected ? 'Bazaar updated.' : 'Bazaar created.'); close(); eventsQuery.reload();
  }}><Field label="Bazaar name"><input name="name" defaultValue={selected?.name} maxLength={160} required /></Field>
    <Field label="Event date"><input type="date" name="event_date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
    <Field label="Start date and time (Manila)"><input key={'start'+date} type="datetime-local" name="start" defaultValue={selected?.starts_at ? localTime(selected.starts_at) : date && settings?.default_start ? date + 'T' + settings.default_start.slice(0,5) : ''} /></Field>
    <Field label="End date and time (Manila)"><input key={'end'+date} type="datetime-local" name="end" defaultValue={selected?.ends_at ? localTime(selected.ends_at) : date && settings?.default_end ? date + 'T' + settings.default_end.slice(0,5) : ''} /></Field>
    <Field label="Location" full><input name="location" defaultValue={selected?.location ?? settings?.default_location} maxLength={200} /></Field><Field label="Description" full><textarea name="description" maxLength={500} defaultValue={selected?.description} /></Field>
  </FormDialog>}
  {dialog?.mode === 'transition' && selected && <FormDialog title={actionLabel[dialog.status]} onClose={close} submit={actionLabel[dialog.status]} onSubmit={async () => {
    await setEventStatus(selected.id,dialog.status); notify('Bazaar status updated.'); close(); eventsQuery.reload();
  }}><p className="full"><strong>{selected.name}</strong></p><p className="full">{dialog.status === 'active' ? 'New orders and stock adjustments will be recorded under this bazaar.' : dialog.status === 'completed' ? 'This closes the bazaar to new orders. Staff can still collect outstanding payments, and remaining stock stays in inventory.' : 'The bazaar will move to Cancelled in event history.'}</p></FormDialog>}
  {dialog?.mode === 'view' && selected && <EventDetails key={selected.id} event={selected} admin={admin} events={events} onClose={close} onCancel={() => setDialog({ mode:'transition', id:selected.id, status:'cancelled' })} onChanged={totals.reload} />}
  </>;
}

function EventDetails({ event, admin, events, onClose, onCancel, onChanged }) {
  const [tab,setTab] = useState('Overview');
  const [open,setOpen] = useState(null);
  const load = useCallback(async () => {
    const [data,summary] = await Promise.all([admin ? reportData() : staffData(),admin ? financialSummary({ event:event.id }) : null]);
    return { ...data, summary };
  },[admin,event.id]);
  const query = useData(load);
  if (!query.data || query.error) return <Dialog title={event.name} onClose={onClose} wide><Load query={query}>{() => null}</Load></Dialog>;
  const tabs = ['Overview','Transactions','Products sold','Payment history','Outstanding balances',...(admin ? ['Inventory movements','Capital contributions','Expenses','Reimbursements'] : [])];
  return <Load query={query}>{(data) => {
    const scoped = scopeData(data,{ event:event.id });
    const orderMap = indexBy(data.sales);
    const payments = groupBy(data.payments,'sale_id');
    const productMap = indexBy(data.products);
    const categoryMap = indexBy(data.categories);
    const onView = (sale) => { if (sale) setOpen({ id:sale.id,mode:'view' }); };
    const onPay = (sale) => setOpen({ id:sale.id,mode:'pay' });
    const selected = open && orderMap.get(open.id);
    if (selected) return <OrderDetails sale={selected} payments={data.payments} customers={data.customers} recorders={data.recorders} initial={open.mode} onClose={() => setOpen(null)} onSaved={() => { query.reload(); onChanged(); }} />;
    return <Dialog title={event.name} onClose={onClose} wide>
      <Tabs items={tabs} value={tab} onChange={setTab} />
      {tab === 'Overview' && <><Details entries={[[ 'Status',<Status value={event.status} /> ],['Event date',dateOnly(event.event_date)],['Location',event.location || '—'],['Planned start',dateTime(event.starts_at)],['Planned end',dateTime(event.ends_at)],['Started',dateTime(event.started_at)],['Closed',dateTime(event.closed_at)],['Description',event.description || '—']]} />
        {admin ? <ReportMetrics compact summary={data.summary} /> : <Details entries={[[ 'Orders',scoped.sales.length ],['Items sold',sum(scoped.sales.flatMap((sale) => sale.sale_items),'quantity')],['Outstanding',money(sumMoney(scoped.sales,'balance'))]]} />}
      </>}
      {['Transactions','Outstanding balances'].includes(tab) && <SalesTable compact orders={tab === 'Transactions' ? scoped.orders : scoped.sales.filter((sale) => sale.balance > 0)} events={events} paymentsByOrder={payments} onView={onView} onPay={onPay} />}
      {tab === 'Products sold' && <DataTable rows={productSales(scoped.sales)} columns={[{ key:'name',label:'Product' },{ key:'quantity',label:'Servings sold' },{ key:'sales',label:'Amount',render:(row) => money(row.sales) }]} />}
      {tab === 'Payment history' && <DataTable rows={scoped.payments} columns={[
        { key:'sale_id',label:'Order',render:(row) => orderNumber(orderMap.get(row.sale_id)) },{ key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'paid_at',label:'Collected at',render:(row) => dateTime(row.paid_at) },{ key:'reference',label:'Reference' },{ key:'collection_event_id',label:'Collection bazaar',render:(row) => events.find((item) => item.id === row.collection_event_id)?.name },{ key:'actions',label:'Actions',render:(row) => <button className="text-button" onClick={() => onView(orderMap.get(row.sale_id))}>View order</button> },
      ]} />}
      {tab === 'Inventory movements' && <DataTable rows={scoped.movements} columns={[
        { key:'product_id',label:'Product',render:(row) => productMap.get(row.product_id)?.product_name },{ key:'kind',label:'Movement',render:(row) => humanize(row.kind) },{ key:'quantity',label:'Quantity' },{ key:'delta',label:'Stock change' },{ key:'stock_after',label:'Stock after' },{ key:'reason',label:'Reason' },{ key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },
      ]} />}
      {tab === 'Capital contributions' && <DataTable rows={scoped.capitalRecords} columns={[
        { key:'contributor',label:'Record' },{ key:'kind',label:'Type',render:(row) => row.kind === 'transfer' ? (row.source_event_id === event.id ? 'Transfer sent' : 'Transfer received') : humanize(row.kind) },{ key:'amount',label:'Amount',render:(row) => money(row.kind === 'return' || row.source_event_id === event.id ? -Number(row.amount) : row.amount) },{ key:'method',label:'Method' },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
      ]} />}
      {tab === 'Expenses' && <DataTable rows={scoped.expenses} columns={[
        { key:'name',label:'Expense' },{ key:'category_id',label:'Category',render:(row) => categoryMap.get(row.category_id)?.name },{ key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
      ]} />}
      {tab === 'Reimbursements' && <>
        <Details entries={[[ 'Reimbursements paid',money(data.summary.reimbursement_outflows) ],['Outstanding Abono',money(data.summary.outstanding_reimbursements)]]} />
        <DataTable rows={scoped.reimbursements} empty="No reimbursements paid for this bazaar" columns={[
          { key:'contributor',label:'Contributor',render:(row) => scoped.expenses.find((expense) => expense.id === row.expense_id)?.advance_contributor },
          { key:'payment_date',label:'Payment date',render:(row) => dateOnly(row.payment_date) },
          { key:'amount',label:'Amount',render:(row) => money(row.amount) },{ key:'method',label:'Method' },{ key:'reference',label:'Reference' },
        ]} />
        <div className="form-actions"><Link className="button secondary" to="/finance?tab=reimbursements">Open Reimbursements / Abono</Link></div>
      </>}
      {admin && ['active','upcoming'].includes(event.status) && <div className="form-actions"><button className="button danger" onClick={onCancel}>Cancel bazaar</button></div>}
    </Dialog>;
  }}</Load>;
}
