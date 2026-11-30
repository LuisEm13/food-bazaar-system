import { useState } from 'react';
import { Download, HandCoins, Plus, ReceiptText, Users, Wallet } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { listCapital, saveCapital, voidCapital } from '../services/capitalService';
import { listExpenses, saveExpense, voidExpense } from '../services/expenseService';
import { listCategories } from '../services/productService';
import { listRecorders } from '../services/salesService';
import { listPurchaseBatches } from '../services/inventoryService';
import { signedImage } from '../services/api';
import { DateRange, Details, EventSelect, Field, FormDialog, Header, Load, Panel, SearchField, Select, Status } from './Ui';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import StatCard from './StatCard';
import LoadingSpinner from './LoadingSpinner';
import { Breakdown } from './Charts';
import { day, dateOnly, dateTime, inRange } from '../utils/formatDate';
import { money, number } from '../utils/formatCurrency';
import { groupBy, matches, methods, sumMoney } from '../utils/calculations';
import { csv } from '../utils/exportCsv';

const types = [['initial','Initial capital'],['additional','Additional capital']];
const expenseTypes = [['operating','Operating expense'],['stock_purchase','Stock purchase (included in per-serving costs)']];
async function capitalData() {
  const [records, users, expenses, batches] = await Promise.all([listCapital(), listRecorders(), listExpenses(), listPurchaseBatches()]);
  const batchesByExpense = new Map(batches.filter((batch) => batch.expense_id).map((batch) => [batch.expense_id, batch]));
  const inventorySpending = expenses
    .filter((row) => !row.voided_at && batchesByExpense.has(row.id))
    .map((row) => ({ ...row, batch:batchesByExpense.get(row.id) }));
  return { records, users, categories:[], inventorySpending };
}
async function expenseData() {
  const [records, users, categories, batches] = await Promise.all([listExpenses(), listRecorders(), listCategories(), listPurchaseBatches()]);
  return { records, users, categories:categories.filter((item) => item.kind === 'expense'), purchaseExpenses:new Set(batches.map((batch) => batch.expense_id)) };
}
function Attachment({ path }) {
  const [asset, setAsset] = useState(null);
  async function open() {
    setAsset({ loading:true });
    try { setAsset({ url:await signedImage('bazaar-receipts',path) }); }
    catch (error) { setAsset({ error:error.message }); }
  }
  return <div className="attachment">{!asset?.url && <button className="button secondary" onClick={open} disabled={asset?.loading}>View receipt attachment</button>}{asset?.loading && <LoadingSpinner label="Loading receipt" />}{asset?.error && <p className="notice error">{asset.error}</p>}{asset?.url && <a href={asset.url} target="_blank" rel="noreferrer"><img className="menu-poster" src={asset.url} alt="Expense receipt attachment" /></a>}</div>;
}
export default function FinanceLedger({ expense = false }) {
  const { events, active } = useBazaar();
  const notify = useToast();
  const query = useData(expense ? expenseData : capitalData);
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState({ event:'', category:'', state:'valid' });
  const [dialog, setDialog] = useState(null);
  const current = dialog || (params.has('new') ? { mode:'edit' } : null);
  const close = () => { setDialog(null); if (params.has('new')) setParams({}); };
  const typeName = (kind) => types.find(([id]) => id === kind)?.[1];
  const title = expense ? 'Expenses' : 'Capital / Puhunan';
  const singular = expense ? 'expense' : 'contribution';
  const label = expense ? 'Expense name' : 'Contributor';
  const nameKey = expense ? 'name' : 'contributor';
  return <><Header title={title} subtitle={expense ? 'Track bazaar purchases and operating costs.' : 'Track capital contributions and the cost of inventory batches.'}><button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} />{expense ? 'Add expense' : 'Add capital'}</button></Header>
    <Load query={query}>{(data) => {
      const nameFor = (id) => events.find((event) => event.id === id)?.name || '—';
      const categoryFor = (id) => data.categories.find((category) => category.id === id)?.name || '—';
      const recorder = (id) => data.users.find((user) => user.id === id)?.display_name || '—';
      const scoped = data.records.filter((row) => matches(search,row[nameKey], expense ? row.purchaser : row.notes) && (!filter.event || filter.event === row.event_id) && (!filter.category || filter.category === (expense ? row.category_id : row.kind)) && inRange(row.record_date,filter.from,filter.to));
      const valid = scoped.filter((row) => !row.voided_at);
      const visible = scoped.filter((row) => filter.state === 'all' || (filter.state === 'voided' ? row.voided_at : !row.voided_at));
      const selected = data.records.find((row) => row.id === current?.id);
      const total = sumMoney(valid,'amount');
      const inventorySpending = (data.inventorySpending || []).filter((row) => (!filter.event || filter.event === row.event_id) && inRange(row.record_date,filter.from,filter.to));
      const inventoryTotal = sumMoney(inventorySpending,'amount');
      const inventoryColumns = [
        { key:'name',label:'Inventory batch' },
        { key:'batch_type',label:'Type',render:(row) => row.batch.ingredients ? 'Ingredients' : 'Product purchase' },
        { key:'purchase_cost',label:'Purchase / ingredient cost',render:(row) => money(row.batch.purchase_cost) },
        { key:'production_cost',label:'Additional costs',render:(row) => money(row.batch.production_cost) },
        { key:'amount',label:'Capital used',render:(row) => money(row.amount) },
        { key:'event_id',label:'Bazaar',render:(row) => row.event_id ? nameFor(row.event_id) : 'Opening stock' },
        { key:'record_date',label:'Date',render:(row) => dateOnly(row.record_date) },
      ];
      const breakdown = [...groupBy(valid,'category_id')].map(([id,rows]) => ({ name:categoryFor(id), value:sumMoney(rows,'amount') }));
      const columns = [
        { key:nameKey, label, render:(row) => <strong>{row[nameKey]}</strong> },
        expense ? { key:'category_id', label:'Category', render:(row) => categoryFor(row.category_id) } : { key:'kind', label:'Type', render:(row) => typeName(row.kind) },
        { key:'amount', label:'Amount', render:(row) => money(row.amount) }, { key:'method', label:'Method' },
        { key:'event_id', label:'Bazaar', render:(row) => nameFor(row.event_id) }, { key:'record_date', label:'Date', render:(row) => dateOnly(row.record_date) },
        { key:'recorded_by', label:'Recorded by', render:(row) => recorder(row.recorded_by) },
        { key:'status', label:'Status', render:(row) => <Status value={row.voided_at ? 'Voided' : 'Recorded'} /> },
        { key:'actions', label:'Actions', render:(row) => <div className="table-actions"><button className="text-button" onClick={() => setDialog({ mode:'view', id:row.id })}>View</button>{!row.voided_at && !data.purchaseExpenses?.has(row.id) && <button className="text-button" onClick={() => setDialog({ mode:'edit', id:row.id })}>Edit</button>}</div> },
      ];
      function exportRecords() {
        csv(expense ? 'bazaar-expenses' : 'bazaar-capital',visible,[
          [nameKey,label], ['amount','Amount'], ['record_date','Date'], ['method','Payment method'], [(row) => nameFor(row.event_id),'Bazaar'],[(row) => recorder(row.recorded_by),'Recorded by'],
          ...(expense ? [[(row) => categoryFor(row.category_id),'Category'],['purchaser','Purchased by'],['quantity','Quantity'],['accounting_type','Accounting type'],['description','Description']] : [[(row) => typeName(row.kind),'Contribution type'],['notes','Notes']]),
          [(row) => row.voided_at ? 'Voided' : 'Recorded','Status'],['void_reason','Void reason']
        ]);
      }
      async function saveEntry(form) {
        const values = { [nameKey]:String(form.get('name')).trim(), amount:form.get('amount'), event_id:form.get('event'), method:form.get('method'), record_date:form.get('date') };
        if (expense) await saveExpense({ ...values, category_id:form.get('category'), quantity:form.get('quantity') || null, purchaser:String(form.get('purchaser')).trim(), description:form.get('description'), accounting_type:form.get('accounting') },form.get('receipt'),selected);
        else await saveCapital({ ...values, notes:form.get('notes'), kind:form.get('kind') },selected?.id);
        notify(selected ? 'Record updated.' : 'Record added.'); close(); query.reload();
      }
      return <><div className="stat-grid">
        {expense ? <><StatCard label="Total expenses" value={money(total)} icon={Wallet} tone="red" /><StatCard label="Operating expenses" value={money(sumMoney(valid.filter((row) => row.accounting_type === 'operating'),'amount'))} icon={ReceiptText} /><StatCard label="Stock purchases" value={money(sumMoney(valid.filter((row) => row.accounting_type === 'stock_purchase'),'amount'))} icon={Wallet} /></> : <>
        <StatCard label="Initial capital" value={money(sumMoney(valid.filter((row) => row.kind === 'initial'),'amount'))} icon={HandCoins} /><StatCard label="Additional capital" value={money(sumMoney(valid.filter((row) => row.kind === 'additional'),'amount'))} icon={HandCoins} /><StatCard label="Total contributions" value={money(total)} icon={Wallet} /><StatCard label="Capital used for inventory" value={money(inventoryTotal)} icon={ReceiptText} /><StatCard label="Contributors" value={number(new Set(valid.map((row) => row.contributor.toLowerCase())).size)} icon={Users} /></>}
      </div><div className="toolbar card-toolbar"><SearchField value={search} onChange={setSearch} placeholder={expense ? 'Search expenses' : 'Search contributors'} /><EventSelect events={events} value={filter.event} onChange={(event) => setFilter({ ...filter, event:event.target.value })} /><DateRange filters={filter} setFilters={setFilter} />
        <Select label={expense ? 'Category' : 'Contribution type'} options={expense ? data.categories.map((item) => [item.id,item.name]) : types} empty={expense ? 'All categories' : 'All types'} value={filter.category} onChange={(event) => setFilter({ ...filter, category:event.target.value })} />
        <Select label="Status" options={[[ 'valid','Recorded' ],['voided','Voided'],['all','All statuses']]} value={filter.state} onChange={(event) => setFilter({ ...filter, state:event.target.value })} /><button className="button secondary" onClick={exportRecords} disabled={!visible.length}><Download size={17} /> Export CSV</button></div>
        {expense && <Panel title="Expenses by category"><Breakdown data={breakdown} currency /></Panel>}
        {!expense && <Panel title="Capital Used for Inventory">
          <DataTable rows={inventorySpending} columns={inventoryColumns} empty="No paid inventory batches for this period" />
        </Panel>}
        <DataTable rows={visible} columns={columns} empty={expense ? 'No matching expenses' : 'No matching contributions'} />
        {current?.mode === 'edit' && <FormDialog title={(selected ? 'Edit ' : 'Add ') + singular} onClose={close} onSubmit={saveEntry}>
          <Field label={label}><input name="name" defaultValue={selected?.[nameKey]} maxLength={160} required /></Field>
          {expense ? <Select label="Expense category" name="category" required empty="Choose category" defaultValue={selected?.category_id || ''} options={data.categories.filter((item) => item.id === selected?.category_id || (item.active && item.name.trim().toLowerCase() !== 'inventory purchases')).map((item) => [item.id,item.name])} /> : <Select label="Contribution type" name="kind" defaultValue={selected?.kind || 'initial'} options={types} />}
          <Field label="Amount (₱)"><input name="amount" type="number" min="0.01" step="0.01" defaultValue={selected?.amount} required /></Field>
          {expense && <Field label="Quantity (optional)"><input name="quantity" type="number" min="0.001" step="0.001" defaultValue={selected?.quantity} /></Field>}
          <Field label="Date"><input name="date" type="date" defaultValue={selected?.record_date || day()} required /></Field>
          <Select label="Payment method" name="method" defaultValue={selected?.method || 'Cash'} options={methods} />
          <EventSelect events={events.filter((event) => event.status !== 'cancelled')} empty="Choose a bazaar" name="event" defaultValue={selected?.event_id || active?.id || ''} required />
          {expense && <><Field label="Purchased by"><input name="purchaser" defaultValue={selected?.purchaser} maxLength={160} required /></Field><Select label="Accounting treatment" name="accounting" defaultValue={selected?.accounting_type || 'operating'} options={selected?.accounting_type === 'stock_purchase' ? expenseTypes : expenseTypes.slice(0,1)} /><Field label="Receipt image (optional)"><input name="receipt" type="file" accept="image/png,image/jpeg,image/webp" /></Field>{!selected && <p className="muted full">Record product purchases and batch production costs in Products &amp; Inventory. They appear here automatically.</p>}</>}
          <Field label={expense ? 'Description' : 'Notes'} full><textarea name={expense ? 'description' : 'notes'} defaultValue={selected?.description || selected?.notes} maxLength={500} /></Field>
        </FormDialog>}
        {current?.mode === 'view' && selected && <Dialog title={selected[nameKey]} onClose={close} wide>
          <Details entries={[[ 'Amount',money(selected.amount) ],['Date',dateOnly(selected.record_date)],['Bazaar',nameFor(selected.event_id)],['Method',selected.method],['Recorded by',recorder(selected.recorded_by)],...(expense ? [['Category',categoryFor(selected.category_id)],['Purchased by',selected.purchaser],['Quantity',selected.quantity],['Accounting treatment',expenseTypes.find(([id]) => id === selected.accounting_type)?.[1]],['Description',selected.description]] : [['Type',typeName(selected.kind)],['Notes',selected.notes]]),...(selected.voided_at ? [['Voided at',dateTime(selected.voided_at)],['Reason',selected.void_reason]] : [])]} />
          {selected.receipt_path && <Attachment path={selected.receipt_path} />}
          {!selected.voided_at && !data.purchaseExpenses?.has(selected.id) && <div className="form-actions"><button className="button danger" onClick={() => setDialog({ mode:'void', id:selected.id })}>Void {singular}</button><button className="button primary" onClick={() => setDialog({ mode:'edit', id:selected.id })}>Edit {singular}</button></div>}
        </Dialog>}
        {current?.mode === 'void' && selected && <FormDialog title={'Void ' + singular} onClose={close} submit="Confirm void" onSubmit={async (form) => {
          await (expense ? voidExpense : voidCapital)(selected.id,form.get('reason')); notify('Record voided.'); close(); query.reload();
        }}><p className="notice danger-note full">{money(selected.amount)} will be removed from financial totals. The original entry and reason will remain in the audit history.</p><Field label="Reason" full><textarea name="reason" required maxLength={500} /></Field></FormDialog>}
      </>;
    }}</Load>
  </>;
}
