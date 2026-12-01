import { useCallback, useState } from 'react';
import { Banknote, Coins, CreditCard, ReceiptText, Wallet } from 'lucide-react';
import { availableFunds, setOpeningFunds, unallocatedFunds } from '../services/fundsService';
import { financialSummary } from '../services/reportService';
import { useData } from '../hooks/useData';
import { useFundsRefresh } from '../hooks/useFundsRefresh';
import { amount, cents } from '../utils/calculations';
import { day, dateOnly } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { Dialog } from './ConfirmDialog';
import StatCard from './StatCard';
import { Field, FormDialog, Load, Select } from './Ui';

const moneyLimit = '999999999999.99';
const currentFunds = () => availableFunds();

export function OpeningForm({ events, defaultEventId, onClose, onSave }) {
  const [cash, setCash] = useState('');
  const [defaultDate] = useState(() => day(Date.now() - 86_400_000));
  if (!events.length) return <Dialog title="Opening Balance" onClose={onClose}>
    <p>There are no active or upcoming bazaars that still need an opening balance.</p>
  </Dialog>;
  return <FormDialog title="Set Opening Balance" submit="Set opening balance" onClose={onClose} onSubmit={async (form) => {
    const eventId = form.get('event');
    await setOpeningFunds({ p_cash:form.get('cash'), p_gcash:0, p_date:form.get('date'), p_notes:form.get('notes'), p_event_id:eventId });
    onSave(eventId);
  }}>
    <p className="muted full">Choose the bazaar and enter its starting cash. The amount will be deducted from Available Funds and recorded as initial capital for this bazaar.</p>
    <Select label="Bazaar" name="event" options={events.map((event) => [event.id,event.name])} defaultValue={events.some((event) => event.id === defaultEventId) ? defaultEventId : ''} empty="Choose a bazaar" required />
    <Field label="Cash on hand (₱)"><input type="number" name="cash" min="0" max={moneyLimit} step="0.01" value={cash} onChange={(event) => setCash(event.target.value)} placeholder="0.00" required /></Field>
    <Field label="Effective date" full><input type="date" name="date" max={day()} defaultValue={defaultDate} required /></Field>
    <Field label="Notes (optional)" full><textarea name="notes" maxLength={500} /></Field>
    <div className="purchase-summary full"><span>Total Opening Funds</span><br /><strong>{money(cash || 0)}</strong></div>
  </FormDialog>;
}

export default function FundsTracker({ event, openings, showAllBazaars }) {
  const eventId = event?.id;
  const showBazaarTotals = Boolean(openings && (eventId || showAllBazaars));
  const loadBazaarTotals = useCallback(() => showBazaarTotals
    ? financialSummary({ event:eventId, to:day(), collection:true })
    : null, [eventId, showBazaarTotals]);
  const bazaarTotals = useData(loadBazaarTotals);
  const businessFunds = useData(unallocatedFunds);
  const overallFunds = useData(currentFunds);
  useFundsRefresh(bazaarTotals.reload, showBazaarTotals);
  useFundsRefresh(businessFunds.reload);
  useFundsRefresh(overallFunds.reload);
  const opening = eventId ? openings?.[0] : undefined;
  const openingTotal = amount(openings?.reduce((total, row) => total + cents(row.cash) + cents(row.gcash), 0) ?? 0);
  return <section aria-label="Funds summary">
    <div className="stat-grid">
      <Load query={businessFunds}>{(funds) => (
        <StatCard label="Unallocated capital ledger" value={money(funds.available)} icon={Wallet} />
      )}</Load>
      <Load query={overallFunds}>{(funds) => <>
        <StatCard label="Overall Cash" value={money(funds.cash)} icon={Banknote} />
        <StatCard label="Overall GCash" value={money(funds.gcash)} icon={CreditCard} />
        <StatCard label="Total available funds" value={money(funds.available)} icon={Wallet} />
      </>}</Load>
      {showBazaarTotals && <Load query={bazaarTotals}>{(summary) => {
        const afterExpenses = Math.max(0, amount(cents(openingTotal) - cents(summary.expenses)));
        const openingDetail = opening && [
          dateOnly(opening.effective_date),
          event.status !== 'completed' && 'After expenses ' + money(afterExpenses),
        ].filter(Boolean).join(' · ');
        return <>
          <StatCard label="Opening Balance" value={opening || !eventId ? money(openingTotal) : 'Not set'} icon={Coins} detail={openingDetail} />
          <StatCard label="Expense/Capital" value={money(summary.expenses)} icon={ReceiptText} tone="red" />
          <StatCard label="Collected Sales" value={money(summary.collected)} icon={CreditCard} />
          <StatCard label="Cash on Hand" value={money(summary.cash)} icon={Banknote} />
          <StatCard label="GCash Balance" value={money(summary.gcash)} icon={Wallet} />
        </>;
      }}</Load>}
    </div>
    {opening?.notes && <p className="muted">Opening balance notes: {opening.notes}</p>}
  </section>;
}
