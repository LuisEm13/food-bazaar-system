import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, Coins, CreditCard, ReceiptText, Wallet } from 'lucide-react';
import { availableFunds, listFundsAdjustments, recordFundsAdjustment, setOpeningFunds } from '../services/fundsService';
import { listRecorders } from '../services/salesService';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { useToast } from '../hooks/useToast';
import { amount, cents } from '../utils/calculations';
import { day, dateOnly, dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import DataTable from './DataTable';
import StatCard from './StatCard';
import { Field, FormDialog, Load, Panel, Select } from './Ui';

const moneyLimit = '999999999999.99';
const accounts = [['cash','Cash'],['gcash','GCash']];

async function loadHistory() {
  const [records, users] = await Promise.all([listFundsAdjustments(), listRecorders()]);
  return { records, users:new Map(users.map((user) => [user.id,user.display_name])) };
}

function OpeningForm({ onClose, onSave }) {
  const [cash, setCash] = useState('');
  const [gcash, setGcash] = useState('');
  return <FormDialog title="Set Opening Balance" submit="Set opening balance" onClose={onClose} onSubmit={async (form) => {
    await setOpeningFunds({ p_cash:form.get('cash'), p_gcash:form.get('gcash'), p_date:form.get('date'), p_notes:form.get('notes') });
    onSave('Opening balance recorded.');
  }}>
    <p className="muted full">Enter funds on hand at the end of the effective date. Payments, contributions, and expenses start counting the following day.</p>
    <Field label="Cash on hand (₱)"><input type="number" name="cash" min="0" max={moneyLimit} step="0.01" value={cash} onChange={(event) => setCash(event.target.value)} placeholder="0.00" required /></Field>
    <Field label="GCash balance (₱)"><input type="number" name="gcash" min="0" max={moneyLimit} step="0.01" value={gcash} onChange={(event) => setGcash(event.target.value)} placeholder="0.00" required /></Field>
    <Field label="Effective date" full><input type="date" name="date" max={day()} defaultValue={day(Date.now()-86_400_000)} required /></Field>
    <Field label="Notes (optional)" full><textarea name="notes" maxLength={500} /></Field>
    <div className="purchase-summary full"><span>Total Opening Funds</span><br /><strong>{money(amount(cents(cash)+cents(gcash)))}</strong></div>
  </FormDialog>;
}

function AdjustmentForm({ mode, minimum, onClose, onSave }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const isTransfer = mode === 'transfer';
  return <FormDialog title={isTransfer ? 'Transfer Between Cash and GCash' : 'Record Balance Adjustment'} onClose={onClose} onSubmit={async (form) => {
    const cash = form.get('account') === 'cash';
    const value = Number(form.get('amount'));
    const delta = isTransfer || form.get('direction') === 'decrease' ? -value : value;
    await recordFundsAdjustment({
      p_id:requestId, p_kind:mode, p_date:form.get('date'), p_reason:String(form.get('reason')).trim(),
      p_cash:cash ? delta : isTransfer ? -delta : 0,
      p_gcash:cash ? isTransfer ? -delta : 0 : delta,
    });
    onSave(isTransfer ? 'Account transfer recorded.' : 'Balance adjustment recorded.');
  }}>
    <Select label={isTransfer ? 'From account' : 'Account'} name="account" options={accounts} defaultValue="cash" />
    {!isTransfer && <Select label="Adjustment" name="direction" options={[[ 'increase','Increase balance' ],['decrease','Decrease balance']]} />}
    <Field label="Amount (₱)"><input type="number" name="amount" min="0.01" max={moneyLimit} step="0.01" required /></Field>
    <Field label="Effective date" full><input type="date" name="date" min={minimum} max={day()} defaultValue={day()} required /></Field>
    <Field label="Reason" full><textarea name="reason" maxLength={500} required /></Field>
  </FormDialog>;
}

function FundsHistory() {
  const query = useData(loadHistory);
  useFundsRefresh(query.reload);
  return <Panel title="Balance Adjustments & Account Transfers">
    <Load query={query}>{({ records, users }) => <DataTable rows={records} empty="No balance adjustments or account transfers" columns={[
      { key:'record_date',label:'Effective date',render:(row) => dateOnly(row.record_date) },
      { key:'kind',label:'Type',render:(row) => row.kind === 'transfer' ? 'Account transfer' : 'Balance adjustment' },
      ...accounts.map(([key,label]) => ({ key,label, render:(row) => {
        const value = Number(row[key + '_delta']);
        return <strong className={value < 0 ? 'finance-amount-out' : value > 0 ? 'finance-amount-in' : undefined}>{value > 0 ? '+' : ''}{money(value)}</strong>;
      } })),
      { key:'reason',label:'Reason' },
      { key:'recorded_by',label:'Recorded by',render:(row) => users.get(row.recorded_by) },
      { key:'created_at',label:'Recorded at',render:(row) => dateTime(row.created_at) },
    ]} />}</Load>
  </Panel>;
}

export default function FundsTracker({ mode = 'compact' }) {
  const query = useData(availableFunds);
  useFundsRefresh(query.reload);
  const notify = useToast();
  const [dialog,setDialog] = useState(null);
  const [showHistory,setShowHistory] = useState(false);
  const manage = mode === 'manage';
  const full = mode !== 'compact';
  function saved(message) {
    setDialog(null);
    if (dialog !== 'opening') setShowHistory(true);
    notify(message);
  }
  return <Load query={query}>{(funds) => {
    const asOf = funds.configured ? 'Business-wide balance · Opening date ' + dateOnly(funds.effective_date) : 'Business-wide balance · No opening balance set';
    return <>
      <section className={'funds-tracker ' + (full ? 'funds-tracker-full' : '')} aria-label="Available funds">
        <div><p>Total Available Funds</p><strong>{money(funds.available)}</strong><small>{asOf}</small></div>
        <div className="funds-after-obligations"><p>Funds After Outstanding Obligations</p><b>{money(funds.funds_after_obligations)}</b><small>{money(funds.outstanding_reimbursements)} in unpaid reimbursements</small></div>
        {!full && <div className="funds-inline-balances"><span>Cash {money(funds.cash)}</span><span>GCash {money(funds.gcash)}</span></div>}
        {manage ? <div className="actions wrap">
          {funds.configured ? <>
            <button className="button secondary" onClick={() => setDialog('adjustment')}>Adjust Balance</button>
            <button className="button secondary" onClick={() => setDialog('transfer')}>Transfer Cash / GCash</button>
          </> : <button className="button primary" onClick={() => setDialog('opening')}>Set Opening Balance</button>}
        </div> : <Link className="button secondary" to="/finance">Capital &amp; Expenses</Link>}
      </section>
      {full && <div className="stat-grid">
        <StatCard label="Opening Balance" value={funds.configured ? money(funds.opening_total) : 'Not set'} icon={Coins} detail={funds.configured ? dateOnly(funds.effective_date) : undefined} />
        <StatCard label="Additional Capital" value={money(funds.movements.capital?.total ?? 0)} icon={Coins} />
        <StatCard label="Collected Sales" value={money(funds.movements.collected?.total ?? 0)} icon={CreditCard} />
        <StatCard label="Total Expenses" value={money(-(funds.movements.expenses?.total ?? 0))} icon={ReceiptText} tone="red" detail="Paid from Bazaar Funds" />
        <StatCard label="Cash on Hand" value={money(funds.cash)} icon={Banknote} />
        <StatCard label="GCash Balance" value={money(funds.gcash)} icon={Wallet} />
      </div>}
      {manage && funds.configured && <p className="funds-history-switch muted">
        {funds.notes && <span>Opening balance notes: {funds.notes}</span>}
        <button className="text-button" onClick={() => setShowHistory(!showHistory)}>{showHistory ? 'Hide balance history' : 'View balance history'}</button>
      </p>}
      {manage && funds.configured && showHistory && <FundsHistory />}
      {manage && dialog === 'opening' && !funds.configured && <OpeningForm onClose={() => setDialog(null)} onSave={saved} />}
      {manage && (dialog === 'adjustment' || dialog === 'transfer') && <AdjustmentForm key={dialog} mode={dialog} minimum={funds.effective_date} onClose={() => setDialog(null)} onSave={saved} />}
    </>;
  }}</Load>;
}
