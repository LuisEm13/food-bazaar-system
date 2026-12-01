import { useCallback, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { useToast } from '../hooks/useToast';
import { save, signedImage } from '../services/api';
import { listCapital, saveCapital, voidCapital } from '../services/capitalService';
import { listPreviousBazaars } from '../services/bazaarService';
import { correctPurchaseCost, listExpenses, saveExpense, voidExpense, voidPurchaseExpense } from '../services/expenseService';
import { addAvailableFunds, depositNetProfit, listOpeningFunds, profitDepositStatus, setCentralOpening } from '../services/fundsService';
import { listMovements, listPurchaseBatches } from '../services/inventoryService';
import { listCategories } from '../services/productService';
import { reportProducts } from '../services/reportService';
import { listRecorders } from '../services/salesService';
import { DateRange, Details, EventSelect, Field, FormDialog, Header, Load, SearchField, Select, Tabs } from './Ui';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import FundsTracker, { OpeningForm } from './FundsTracker';
import Reimbursements from './Reimbursements';
import { AdvanceDetails } from './AdvanceFields';
import { day, dateOnly, dateTime, inRange } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { matches, methods } from '../utils/calculations';
import { csv } from '../utils/exportCsv';

const tabs = [['all','All Records'],['capital','Capital'],['expenses','Expenses'],['reimbursements','Reimbursements / Abono']];
const capitalTypes = [['initial','Initial capital'],['additional','Additional capital'],['transfer','Transfer from previous bazaar'],['return','Return of capital']];
const expenseTypes = [['operating','Operating expense'],['stock_purchase','Inventory purchase'],['stock_cost_adjustment','Purchase cost correction']];
const fundingSources = [['capital','Capital / Puhunan'],['sales','Collected sales']];
const labels = Object.fromEntries([...capitalTypes,...expenseTypes]);
const fundingLabels = { ...Object.fromEntries(fundingSources), personal:'Personal Advance / Abono' };

async function loadLedgers() {
  const [capital, expenses, users, categories, batches, previous, movements, products] = await Promise.all([
    listCapital(), listExpenses(), listRecorders(), listCategories(), listPurchaseBatches(), listPreviousBazaars(),listMovements(),
    reportProducts(),
  ]);
  const linked = new Map(batches.filter((batch) => batch.expense_id).map((batch) => [batch.expense_id,batch]));
  const movementProducts = new Map(movements.map((row) => [row.id,row.product_id]));
  const costAdjustments = new Map();
  for (const row of expenses.filter((row) => row.purchase_origin_id && !row.voided_at)) {
    costAdjustments.set(row.purchase_origin_id,(costAdjustments.get(row.purchase_origin_id) ?? 0) + Number(row.amount));
  }
  return {
    users, previous, products, categories:categories.filter((category) => category.kind === 'expense'),
    records:[
      ...capital.map((row) => ({ ...row, ledger:'capital', title:row.contributor, type:row.kind })),
      ...expenses.map((row) => ({ ...row, ledger:'expenses', title:row.name, type:row.accounting_type, batch:linked.get(row.id),
        adjustment:costAdjustments.get(row.id) ?? 0, hasAdjustments:costAdjustments.has(row.id),
        productId:movementProducts.get(linked.get(row.id)?.movement_id) ?? (row.purchase_product_id != null ? String(row.purchase_product_id) : null) })),
    ].sort((a,b) => b.record_date.localeCompare(a.record_date) || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)),
  };
}

function EntryForm({ record, ledger, events, previous, active, categories, onClose, onSave }) {
  const expense = ledger === 'expenses';
  const [kind,setKind] = useState(record?.kind || 'initial');
  const [funding,setFunding] = useState(record?.funding_source === 'personal' ? 'personal' : 'bazaar');
  const personal = expense && funding === 'personal';
  const [source,setSource] = useState(record?.source_previous_id ? 'previous:' + record.source_previous_id : record?.source_event_id || '');
  const transfer = !expense && kind === 'transfer';
  const label = expense ? 'Expense name' : transfer ? 'Transfer label' : kind === 'return' ? 'Returned to' : 'Contributor';
  return <FormDialog title={(record ? 'Edit ' : 'Add ') + (expense ? 'Expense' : 'Capital')} onClose={onClose} onSubmit={onSave}>
    {!expense && <Select label="Transaction type" name="kind" options={capitalTypes} value={kind} onChange={(event) => setKind(event.target.value)} />}
    <Field label={label}><input name="name" defaultValue={record?.title} maxLength={160} required /></Field>
    {expense && <>
      <Select label="Expense category" name="category" required empty="Choose category" defaultValue={record?.category_id || ''} options={categories.filter((item) => item.id === record?.category_id || (item.active && item.name.trim().toLowerCase() !== 'inventory purchases')).map((item) => [item.id,item.name])} />
      <Select label="Funding source" name="funding" options={[[ 'bazaar','Bazaar Funds' ],['personal','Personal Advance / Abono']]} value={funding} onChange={(event) => setFunding(event.target.value)} />
      {!personal && <Select label="Bazaar funds used" name="bazaar_funding" options={fundingSources} defaultValue={record?.funding_source === 'sales' ? 'sales' : 'capital'} />}
    </>}
    <Field label={personal ? 'Total amount advanced (₱)' : 'Amount (₱)'}><input name="amount" type="number" min="0.01" max="999999999999.99" step="0.01" defaultValue={record?.amount} required /></Field>
    <Field label={personal ? 'Date of purchase' : 'Date'}><input name="date" type="date" max={day()} defaultValue={record?.record_date || day()} required /></Field>
    <Select label="Payment method" name="method" defaultValue={record?.method || 'Cash'} options={methods} />
    {transfer && <>
      <Select label="Source bazaar" name="source_event" empty="Choose a previous bazaar" required options={[
        ...events.filter((event) => event.status === 'completed').map((event) => [event.id,event.name]),
        ...previous.filter((event) => Number(event.available_cash) > 0 || Number(event.available_gcash) > 0 || event.id === record?.source_previous_id).map((event) => ['previous:' + event.id,event.name + ' (imported)']),
      ]} value={source} onChange={(event) => setSource(event.target.value)} />
      {source.startsWith('previous:') ? <p className="muted full">This transfer uses the Cash or GCash balance entered in the imported bazaar.</p> : <Select label="Source funds" name="source_funding" required empty="Choose funding source" defaultValue={record?.source_funding || ''} options={fundingSources} />}
    </>}
    <EventSelect label={transfer ? 'Destination bazaar' : 'Bazaar date'} events={events.filter((event) => event.status !== 'cancelled'
      && (!transfer || event.id !== source) && (!expense || event.status !== 'completed' || event.id === record?.event_id))}
      empty={expense && !personal ? 'General expense (no bazaar)' : 'Choose a bazaar'} name="event" defaultValue={record ? record.event_id || '' : active?.id || ''} required={!expense || personal} />
    {expense && <>
      {personal ? <AdvanceDetails record={record} /> : <Field label="Purchased by"><input name="purchaser" defaultValue={record?.purchaser} maxLength={160} required /></Field>}
      <Field label="Quantity (optional)"><input name="quantity" type="number" min="0.001" step="0.001" defaultValue={record?.quantity} /></Field>
      <Field label="Receipt image (optional)" full><input name="receipt" type="file" accept="image/png,image/jpeg,image/webp" /></Field>
      {!record && <p className="muted full">Product purchases and ingredient costs are added automatically from Inventory.</p>}
    </>}
    <Field label={expense ? 'Description' : 'Notes'} full><textarea name="notes" defaultValue={record?.description ?? record?.notes} maxLength={500} /></Field>
  </FormDialog>;
}

function AddFundsForm({ onClose, onSave }) {
  const [requestId] = useState(() => crypto.randomUUID());
  return <FormDialog title="Add Funds" submit="Add funds" onClose={onClose} onSubmit={async (form) => {
    await addAvailableFunds(requestId, form.get('amount'),form.get('method'),form.get('date'));
    onSave();
  }}>
    <Field label="Amount (₱)" full><input name="amount" type="number" min="0.01" max="999999999999.99" step="0.01" required /></Field>
    <Select label="Received in" name="method" options={methods} defaultValue="Cash" />
    <Field label="Date received"><input type="date" name="date" defaultValue={day()} max={day()} required /></Field>
  </FormDialog>;
}

function CentralOpeningForm({ onClose, onSave }) {
  return <FormDialog title="Overall opening balance" submit="Record opening balance" onClose={onClose} onSubmit={async (form) => {
    await setCentralOpening({ p_cash:form.get('cash'), p_gcash:form.get('gcash'), p_date:form.get('effective_date'), p_notes:form.get('notes') });
    onSave();
  }}>
    <p className="full">Enter the Cash and GCash balances at the end of the effective date. Only cash movements after that date will be added to these balances.</p>
    <Field label="Cash (₱)"><input name="cash" type="number" min="0" step="0.01" max="999999999999.99" defaultValue="0" required /></Field>
    <Field label="GCash (₱)"><input name="gcash" type="number" min="0" step="0.01" max="999999999999.99" defaultValue="0" required /></Field>
    <Field label="Effective date"><input name="effective_date" type="date" max={day()} required /></Field>
    <Field label="Notes" full><textarea name="notes" maxLength={500} /></Field>
  </FormDialog>;
}

const profitMessages = {
  not_completed:'Complete this bazaar before adding its net profit.',
  historical:'This bazaar belongs to the period covered by the starting Available Funds balance.',
  unavailable:'Net profit is unavailable because some sales are missing cost information.',
  non_positive:'This bazaar has no positive net profit to add.',
};

function ProfitDepositForm({ bazaar, onClose, onSave }) {
  const loadStatus = useCallback(() => profitDepositStatus(bazaar.id), [bazaar.id]);
  const query = useData(loadStatus);
  const quote = query.data;
  if (quote?.status === 'ready') return <FormDialog title="Add Net Profit" submit="Add to Available Funds" onClose={onClose} onSubmit={async () => {
    await depositNetProfit(bazaar.id, quote.amount);
    onSave();
  }}>
    <p className="full">Add <strong>{money(quote.amount)}</strong> in net profit from <strong>{bazaar.name}</strong> to Available Funds.</p>
  </FormDialog>;
  return <Dialog title="Add Net Profit" onClose={onClose}>
    <Load query={query}>{(result) => (
      <p>{result.status === 'deposited'
        ? `${money(result.amount)} in net profit from this bazaar has already been added.`
        : profitMessages[result.status]}</p>
    )}</Load>
  </Dialog>;
}

function ReceiptLink({ path }) {
  const [receipt,setReceipt] = useState(null);
  async function open() {
    setReceipt({ pending:true });
    try { setReceipt({ url:await signedImage('bazaar-receipts',path) }); }
    catch (error) { setReceipt({ error:error.message }); }
  }
  if (receipt?.url) return <p><a className="button secondary" href={receipt.url} target="_blank" rel="noreferrer">Open receipt</a></p>;
  return <div className="attachment"><button className="button secondary" onClick={open} disabled={receipt?.pending}>Load receipt</button>{receipt?.error && <p className="notice error">{receipt.error}</p>}</div>;
}

export default function FinanceLedger() {
  const { events, active } = useBazaar();
  const notify = useToast();
  const query = useData(loadLedgers);
  const openingsQuery = useData(listOpeningFunds);
  useFundsRefresh(openingsQuery.reload);
  const [params,setParams] = useSearchParams();
  const [search,setSearch] = useState('');
  const [filter,setFilter] = useState(() => ({ event:params.get('event'), type:'' }));
  const [dialog,setDialog] = useState(null);
  const tab = tabs.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'all';
  const through = day();
  const fundingEvents = events.filter((event) => ['upcoming','active'].includes(event.status));
  const currentBazaar = active || events.filter((event) => event.status === 'upcoming')
    .sort((a,b) => a.event_date.localeCompare(b.event_date))[0];
  const eventFilter = filter.event ?? currentBazaar?.id ?? '';
  const selectedBazaar = events.find((event) => event.id === eventFilter);
  const showAllBazaars = filter.event === '';
  const matchingOpenings = openingsQuery.data?.filter((row) => (
    showAllBazaars ? row.event_id != null : row.event_id === selectedBazaar?.id
  ));
  const entryBazaar = eventFilter === 'general' ? null : selectedBazaar && ['upcoming','active'].includes(selectedBazaar.status) ? selectedBazaar : currentBazaar;
  const centralOpening = openingsQuery.data?.find((row) => row.event_id == null);
  const newEntry = tab === 'capital' ? { mode:centralOpening ? 'opening' : 'central-opening' } : { mode:'edit', ledger:'expenses' };
  const current = dialog || (params.has('new') ? newEntry : null);
  const nameFor = (id) => id ? events.find((event) => event.id === id)?.name || 'Unknown bazaar' : 'General / shared';
  const close = () => {
    setDialog(null);
    if (params.has('new')) {
      const next = new URLSearchParams(params);
      next.delete('new');
      setParams(next, { replace:true });
    }
  };
  function saved(message) {
    notify(message);
    close();
    query.reload();
  }

  return <><Header title="Capital &amp; Expenses" subtitle="Track capital, collected payments, and spending by bazaar.">
    <button className="button primary" onClick={() => setDialog({ mode:centralOpening ? 'view-opening' : 'central-opening' })} disabled={!openingsQuery.data}>Overall Opening Balance</button>
    <button className="button secondary" onClick={() => setDialog({ mode:'opening' })} disabled={!openingsQuery.data || !fundingEvents.length}>Allocate event funds</button>
    <button className="button secondary" onClick={() => setDialog({ mode:'add-funds' })}><Plus size={17} /> Add Funds</button>
    <button className="button secondary" onClick={() => setDialog({ mode:'edit', ledger:'expenses' })}><Plus size={17} /> Add Expense</button>
    {selectedBazaar?.status === 'completed' && !selectedBazaar.inventory_isolated && <button className="button secondary" onClick={() => setDialog({ mode:'deposit-profit' })}><Plus size={17} /> Allocate legacy profit</button>}
  </Header>
    {current?.mode === 'add-funds' && <AddFundsForm onClose={close} onSave={() => saved('Funds added.')} />}
    {current?.mode === 'central-opening' && openingsQuery.data && !centralOpening && <CentralOpeningForm onClose={close} onSave={() => saved('Overall opening balance recorded.')} />}
    {current?.mode === 'view-opening' && centralOpening && <Dialog title="Overall opening balance" onClose={close}><Details entries={[
      ['Cash',money(centralOpening.cash)],['GCash',money(centralOpening.gcash)],['Effective date',dateOnly(centralOpening.effective_date)],['Notes',centralOpening.notes],
    ]} /></Dialog>}
    {current?.mode === 'deposit-profit' && selectedBazaar && <ProfitDepositForm bazaar={selectedBazaar} onClose={close} onSave={() => saved('Net profit added to Available Funds.')} />}
    <FundsTracker event={selectedBazaar} openings={matchingOpenings} showAllBazaars={showAllBazaars} />
    <Load query={openingsQuery}>{(openings) => {
      if (current?.mode !== 'opening') return null;
      const configuredEvents = new Set(openings.map((row) => row.event_id));
      const eligibleEvents = fundingEvents.filter((event) => !configuredEvents.has(event.id));
      return <OpeningForm events={eligibleEvents} defaultEventId={entryBazaar?.id} onClose={close} onSave={(eventId) => {
        setFilter((previous) => ({ ...previous, event:eventId === currentBazaar?.id ? null : eventId }));
        saved('Opening balance recorded and deducted from Available Funds.');
      }} />;
    }}</Load>
    <Tabs items={tabs} value={tab} onChange={(nextTab) => {
      setDialog(null);
      setFilter((currentFilter) => ({ ...currentFilter, type:'' }));
      setParams({ tab:nextTab });
    }} />
    {tab === 'reimbursements' && <Reimbursements events={events} initialEvent={selectedBazaar?.id || ''} />}
    <Load query={query}>{(data) => {
      const selected = data.records.find((row) => row.id === current?.id && row.ledger === current.ledger);
      const closed = (row) => events.some((event) => event.id === row.event_id && event.inventory_isolated && event.status === 'completed');
      const productName = (row) => data.products.find((item) => item.id === row.productId)?.product_name || '';
      const visible = data.records.filter((row) => (tab === 'all' || tab === row.ledger) &&
        matches(search,row.title,productName(row),row.notes,row.description,row.purchaser,row.advance_contributor,labels[row.type],nameFor(row.event_id),row.source_event_id && nameFor(row.source_event_id)) &&
        (showAllBazaars || (eventFilter === 'general' && row.event_id == null) || eventFilter === row.event_id || eventFilter === row.source_event_id) &&
        (!filter.type || filter.type === row.type) && (!filter.product || filter.product === row.productId) &&
        (!filter.category || filter.category === row.category_id) && (!filter.funding || filter.funding === (row.funding_source || 'bazaar')) &&
        inRange(row.record_date,filter.from,filter.to) && row.record_date <= through && !row.voided_at);
      const direction = (row) => row.funding_source === 'personal' ? 'personal' : row.ledger === 'expenses' || row.type === 'return' || (row.type === 'transfer' && row.source_event_id === eventFilter)
        ? 'out' : row.type === 'transfer' && showAllBazaars && !row.source_previous_id ? 'transfer' : 'in';
      const signed = (row) => direction(row) === 'out' ? -Number(row.amount) : Number(row.amount);
      const bazaar = (row) => {
        const origin = row.source_event_id ? nameFor(row.source_event_id) : data.previous.find((event) => event.id === row.source_previous_id)?.name;
        return origin ? `${origin} → ${nameFor(row.event_id)}` : nameFor(row.event_id);
      };
      const funding = (row) => fundingLabels[row.funding_source || row.source_funding] || (row.ledger === 'expenses' ? 'Bazaar Funds' : row.type === 'return' ? 'Capital / Puhunan' : '—');
      const options = tab === 'capital' ? capitalTypes : tab === 'expenses' ? expenseTypes : [...capitalTypes,...expenseTypes];
      const columns = [
        { key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
        { key:'title',label:'Record' },{ key:'type',label:'Type',render:(row) => labels[row.type] },
        { key:'event',label:'Bazaar date',render:bazaar },{ key:'product',label:'Originating product',render:productName },{ key:'method',label:'Method' },{ key:'funding',label:'Funding',render:funding },
        { key:'amount',label:'Amount',render:(row) => <strong className={`finance-amount-${direction(row)}`}>{direction(row) === 'in' ? '+' : ''}{money(signed(row))}</strong> },
        { key:'actions',label:'Actions',render:(row) => <div className="table-actions">
          <button className="text-button" onClick={() => setDialog({ mode:'view', id:row.id, ledger:row.ledger })}>View</button>
          {!closed(row) && !row.voided_at && !row.opening_return_ledger_id && !row.purchase_origin_id && !row.hasAdjustments && !(row.batch && row.funding_source === 'personal') && <button className="text-button" onClick={() => setDialog({ mode:row.batch ? 'funding' : 'edit', id:row.id, ledger:row.ledger })}>{row.batch ? 'Edit funding' : 'Edit'}</button>}
        </div> },
      ];
      function exportRecords() {
        csv('capital-and-expenses',visible,[
          ['record_date','Date'],['title','Record'],[(row) => labels[row.type],'Type'],[bazaar,'Bazaar'],
          ['method','Method'],[funding,'Funding source'],[signed,'Amount'],[direction,'Direction'],
          [(row) => row.voided_at ? 'Voided' : 'Recorded','Status'],['void_reason','Void reason'],
        ]);
      }
      async function saveEntry(form) {
        const common = { amount:form.get('amount'), event_id:form.get('event') || null, method:form.get('method'), record_date:form.get('date') };
        const name = String(form.get('name')).trim();
        if (current.ledger === 'expenses') {
          const personal = form.get('funding') === 'personal';
          const contributor = personal ? String(form.get('advance_contributor')).trim() : null;
          await saveExpense({
            ...common, name, category_id:form.get('category'), quantity:form.get('quantity') || null,
            purchaser:personal ? contributor : String(form.get('purchaser')).trim(), description:form.get('notes'),
            accounting_type:selected?.accounting_type || 'operating', funding_source:personal ? 'personal' : form.get('bazaar_funding'),
            advance_contributor:contributor, advance_notes:personal ? String(form.get('advance_notes')).trim() || null : null,
          },form.get('receipt'),selected);
        } else {
          const kind = form.get('kind');
          const source = form.get('source_event');
          const imported = kind === 'transfer' && source?.startsWith('previous:');
          await saveCapital({ ...common, contributor:name, notes:form.get('notes'), kind,
            source_event_id:kind === 'transfer' && !imported ? source : null,
            source_previous_id:imported ? source.slice('previous:'.length) : null,
            source_funding:kind === 'transfer' ? imported ? 'capital' : form.get('source_funding') : null,
          },selected?.id);
        }
        saved(selected ? 'Record updated.' : 'Record added.');
      }
      return <>
        {tab !== 'reimbursements' && <><div className="toolbar card-toolbar">
          <SearchField value={search} onChange={setSearch} placeholder="Search financial records" />
          <Select label="Bazaar date" value={eventFilter || (showAllBazaars ? '' : 'unselected')} options={[
            ...(!eventFilter && !showAllBazaars ? [['unselected','Choose a bazaar']] : []),
            ['','All bazaars'],
            ['general','General / shared expenses'],
            ...events.map((event) => [event.id,event.name]),
          ]} onChange={(event) => {
            const value = event.target.value;
            setFilter((previous) => ({ ...previous, event:value === currentBazaar?.id ? null : value }));
          }} />
          <Select label="Transaction type" options={options} empty="All types" value={filter.type} onChange={(event) => setFilter({ ...filter, type:event.target.value })} />
          {tab !== 'capital' && <>
            <Select label="Product" options={data.products.map((item) => [item.id,item.product_name])} empty="All products" value={filter.product || ''} onChange={(event) => setFilter({ ...filter, product:event.target.value })} />
            <Select label="Category" options={data.categories.map((item) => [item.id,item.name])} empty="All categories" value={filter.category || ''} onChange={(event) => setFilter({ ...filter, category:event.target.value })} />
            <Select label="Funding source" options={[[ 'bazaar','Bazaar Funds' ],...fundingSources,['personal','Personal Advance']]} empty="All funding sources" value={filter.funding || ''} onChange={(event) => setFilter({ ...filter, funding:event.target.value })} />
          </>}
          <DateRange filters={filter} setFilters={setFilter} />
          <button className="button secondary" onClick={exportRecords} disabled={!visible.length}><Download size={17} /> Export CSV</button>
        </div>
        <DataTable rows={visible} rowKey={(row) => row.ledger + row.id} columns={columns} empty="No matching financial records" /></>}
        {current?.mode === 'edit' && <EntryForm key={selected?.id || current.ledger} record={selected} ledger={current.ledger} events={events} previous={data.previous} active={entryBazaar} categories={data.categories} onClose={close} onSave={saveEntry} />}
        {current?.mode === 'funding' && selected?.batch && <FormDialog title="Edit Inventory Funding" onClose={close} onSubmit={async (form) => {
          await save('expenses',{ funding_source:form.get('funding') },selected.id);
          saved('Funding source updated.');
        }}><Select label="Funding source" name="funding" options={fundingSources} defaultValue={selected.funding_source || ''} empty="Choose funding source" required /></FormDialog>}
        {current?.mode === 'view' && selected && <Dialog title={selected.title} onClose={close}>
          <Details entries={[
            ['Type',labels[selected.type]],['Amount',money(selected.amount)],['Bazaar',bazaar(selected)],['Date',dateOnly(selected.record_date)],
            ['Payment method',selected.method],['Funding source',funding(selected)],['Recorded by',data.users.find((user) => user.id === selected.recorded_by)?.display_name],
            ...(selected.ledger === 'expenses' ? [['Category',data.categories.find((category) => category.id === selected.category_id)?.name],['Purchased by',selected.purchaser],['Quantity',selected.quantity]] : []),
            ...(selected.batch ? [[selected.batch.ingredients ? 'Ingredient cost' : 'Purchase cost',money(selected.batch.purchase_cost)],['Additional production costs',money(selected.batch.production_cost)],['Recorded cost after adjustments',money(Number(selected.amount)+selected.adjustment)]] : []),
            ...(selected.advance_contributor ? [['Contributor',selected.advance_contributor],['Abono notes',selected.advance_notes]] : []),
            ['Notes',selected.description ?? selected.notes],
            ...(selected.voided_at ? [['Voided at',dateTime(selected.voided_at)],['Reason',selected.void_reason]] : []),
          ]} />
          {selected.receipt_path && <ReceiptLink path={selected.receipt_path} />}
          {!selected.voided_at && !selected.opening_return_ledger_id && !selected.purchase_origin_id && <div className="form-actions">
            {!selected.hasAdjustments && <button className="button danger" onClick={() => setDialog({ ...current, mode:'void' })}>Void record</button>}
            {selected.batch && <button className="button secondary" onClick={() => setDialog({ ...current, mode:'correct-cost', requestId:crypto.randomUUID() })}>Correct purchase cost</button>}
            {!closed(selected) && !selected.hasAdjustments && !(selected.batch && selected.funding_source === 'personal') && <button className="button secondary" onClick={() => setDialog({ ...current, mode:selected.batch ? 'funding' : 'edit' })}>{selected.batch ? 'Edit funding' : 'Edit'}</button>}
          </div>}
        </Dialog>}
        {current?.mode === 'correct-cost' && selected?.batch && <FormDialog title="Correct Purchase Cost" submit="Record correction" onClose={close} onSubmit={async (form) => {
          const adjustment = await correctPurchaseCost(current.requestId,selected.id,form.get('total'),form.get('date'),form.get('reason'));
          saved(adjustment ? 'Purchase cost correction recorded.' : 'The purchase cost is already correct.');
        }}>
          <p className="muted full">Use the corrected total for {selected.title}. The difference appears as a separate record. Previous stock and sale costs are preserved.</p>
          <Field label="Corrected total (₱)"><input type="number" name="total" min="0" max="999999999999.99" step="0.01" defaultValue={(Number(selected.amount)+selected.adjustment).toFixed(2)} required /></Field>
          <Field label="Correction date"><input type="date" name="date" min={selected.record_date} max={day()} defaultValue={day()} required /></Field>
          <Field label="Reason" full><textarea name="reason" maxLength={500} required /></Field>
        </FormDialog>}
        {current?.mode === 'void' && selected && <FormDialog title="Void Financial Record" submit="Confirm void" onClose={close} onSubmit={async (form) => {
          const voidRecord = selected.batch ? voidPurchaseExpense : selected.ledger === 'expenses' ? voidExpense : voidCapital;
          await voidRecord(selected.id,form.get('reason'));
          saved('Record voided.');
        }}><p className="notice danger-note full">{money(selected.amount)} will be excluded from financial totals. The record and reason remain in the audit history.</p>{selected.batch && <p className="muted full">Voiding also removes the received stock. The batch must have no later stock activity.</p>}<Field label="Reason" full><textarea name="reason" maxLength={500} required /></Field></FormDialog>}
      </>;
    }}</Load>
  </>;
}
