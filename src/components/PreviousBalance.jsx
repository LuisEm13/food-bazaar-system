import { useDraftKey, useDraftRequest, useDraftState } from '../hooks/useDraft';
import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { listPreviousBazaars } from '../services/bazaarService';
import { savePreviousBalance, recordPreviousPayment, voidPreviousBalance } from '../services/previousBalanceService';
import { amount, cents, indexBy, labelFor, sumMoney } from '../utils/calculations';
import { dateOnly, dateTime, fromLocal, localTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { Dialog } from './ConfirmDialog';
import CustomerName from './CustomerName';
import DataTable from './DataTable';
import { PaymentDetailsFields } from './PaymentDialog';
import RowActions from './RowActions';
import { LinkedCustomerPaymentReceipt } from './CustomerDebtPayment';
import { Details, Field, FormDialog, Load, Select, Status } from './Ui';

const maxMoney = 999999999999.99;
const moneyInput = { type:'number', min:0, max:maxMoney, step:'0.01', required:true };

function paymentPreview(targets, paidAmount) {
  let remaining = cents(paidAmount);
  const preview = [];
  for (const target of targets) {
    if (remaining <= 0) break;
    const balance = cents(target.balance);
    const applied = Math.min(balance,remaining);
    remaining -= applied;
    preview.push({ id:target.id, amount:amount(applied), date:target.bazaar_date, left:amount(balance - applied) });
  }
  return preview;
}

function BalanceForm({ row, customers, onClose, onSave }) {
  useLanguage();
  const draftKey = useDraftKey('previous-balance',row?.id);
  const previous = useData(listPreviousBazaars);
  const [id] = useState(() => row?.id ?? crypto.randomUUID());
  const [customerId, setCustomerId] = useDraftState('customer-id',row?.customer_id ?? null,{key:draftKey});
  const customer = customers.find((person) => person.id === customerId);
  const [name, setName] = useDraftState('name','',{key:draftKey});
  const [customerMode, setCustomerMode] = useDraftState('customer-mode','existing',{key:draftKey});
  const [previousId, setPreviousId] = useDraftState('bazaar',row?.previous_bazaar_id ?? '',{key:draftKey});
  const [detailed, setDetailed] = useDraftState('detailed',row?.original_amount != null,{key:draftKey});
  const [original, setOriginal] = useDraftState('original',row?.original_amount ?? '',{key:draftKey});
  const [previouslyPaid, setPreviouslyPaid] = useDraftState('previously-paid',row?.previously_paid ?? '0',{key:draftKey});
  const [opening, setOpening] = useDraftState('opening',row?.opening_balance ?? '',{key:draftKey});
  const calculated = amount(cents(original) - cents(previouslyPaid));

  async function submit(form) {
    if (!customer && customerMode !== 'new') throw new Error('Select an existing customer or choose to create one.');
    if (!row && !previous.data?.some((bazaar) => bazaar.id === previousId)) throw new Error('Choose a record from Previous Bazaars.');
    const remaining = detailed ? calculated : Number(opening);
    if (remaining <= 0) throw new Error('The outstanding balance must be greater than zero.');
    await savePreviousBalance({
      p_id:id, p_customer:customer?.id ?? null, p_customer_name:customer ? null : name,
      p_previous:previousId || null, p_original:detailed ? original : null,
      p_previously_paid:detailed ? previouslyPaid : 0, p_opening:remaining,
      p_notes:String(form.get('notes')).trim(), p_items:String(form.get('items')).trim(),
      p_reason:row ? String(form.get('reason')).trim() : null,
    });
    onSave(row ? 'Previous balance updated.' : 'Previous balance saved.');
  }

  return <FormDialog draftKey={draftKey} revision={row?.updated_at} title={row ? t("Edit Previous Balance") : t("Add Previous Balance")} onClose={onClose}
    onSubmit={submit} submit={row ? t("Confirm Correction") : t("Save Previous Balance")}>
    {row ? <p className="notice full">{customer?.name} · {money(row.collected)}{t(" collected since entry")}</p> : <>
      <Select label={t("Customer record")} value={customerMode} options={[[ 'existing',t("Existing customer") ],['new',t("Create new customer")]]}
        onChange={(event) => { setCustomerMode(event.target.value); setCustomerId(null); setName(''); }} />
      {customerMode === 'new' ? <Field label={t("New customer name")}><input value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required /></Field> :
        <CustomerName customers={customers} value={name} onType={(value) => { setName(value); setCustomerId(null); }}
          onSelect={(person) => { setCustomerId(person.id); setName(person.name); }} />}
    </>}
    <div className="full">
      <Load query={previous}>{(bazaars) => <>
        <Select label={t("Previous Bazaar")} empty={row ? t("Keep original bazaar · ") + dateOnly(row.bazaar_date) : t("Select a previous bazaar")}
          options={bazaars.map((bazaar) => [bazaar.id,bazaar.name + ' · ' + dateOnly(bazaar.id === row?.previous_bazaar_id ? row.bazaar_date : bazaar.event_date)])}
          value={previousId} disabled={Number(row?.collected) > 0} required={!row} onChange={(event) => setPreviousId(event.target.value)} />
        {!row && !bazaars.length && <p className="muted">{t("Add a Previous Bazaar in Bazaar History first.")}</p>}
      </>}</Load>
    </div>
    <Select label={t("Amount details")} value={detailed ? 'detailed' : 'opening'}
      options={[[ 'opening',t("Outstanding balance only") ],['detailed',t("Original amount and previously paid")]]}
      onChange={(event) => setDetailed(event.target.value === 'detailed')} />
    {detailed ? <>
      <Field label={t("Original amount (PHP)")}><input {...moneyInput} value={original} onChange={(event) => setOriginal(event.target.value)} /></Field>
      <Field label={t("Previously paid (PHP)")}><input {...moneyInput} value={previouslyPaid} onChange={(event) => setPreviouslyPaid(event.target.value)} /></Field>
      <p className="notice full">{t("Opening receivable ")}<strong>{money(calculated)}</strong></p>
    </> : <Field label={t("Outstanding at entry (PHP)")}><input {...moneyInput} min="0.01" value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>}
    <Field label={t("Private notes (optional)")} full><textarea name="notes" maxLength={500} defaultValue={row?.notes} /></Field>
    <Field label={t("Purchased items shown on Check My Balance (optional)")} full><textarea name="items" maxLength={300} defaultValue={row?.purchased_items} /></Field>
    {row && <Field label={t("Correction reason")} full><textarea name="reason" maxLength={500} required /></Field>}
  </FormDialog>;
}

function PreviousPayment({ row, balances, name, onClose, onSave }) {
  useLanguage();
  const paymentDraft = useDraftKey('previous-balance-payment',row.id);
  const request = useDraftRequest(paymentDraft);
  const [initialTime] = useState(() => localTime());
  const [paidAt, setPaidAt] = useDraftState('paid-at',initialTime,{key:paymentDraft});
  const [paidAmount, setPaidAmount] = useDraftState('payment-amount',row.balance,{key:paymentDraft});
  const [mode, setMode] = useDraftState('payment-mode','single',{key:paymentDraft});
  const oldest = mode === 'oldest';
  const eligible = balances.filter((entry) => entry.customer_id === row.customer_id && !entry.voided_at && Number(entry.balance) > 0
    && entry.bazaar_date <= paidAt.slice(0,10));
  const targets = (oldest ? eligible : eligible.filter((entry) => entry.id === row.id)).sort((a,b) =>
    a.bazaar_date.localeCompare(b.bazaar_date) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const limit = sumMoney(targets, 'balance');
  const preview = paymentPreview(targets,paidAmount);

  async function submit(form) {
    if (!preview.length || Number(paidAmount) > limit) throw new Error('Enter a payment within the outstanding balance and review the allocation.');
    await recordPreviousPayment({ p_request:request(), p_balance:row.id, p_amount:paidAmount, p_method:form.get('method'),
      p_reference:form.get('reference'), p_paid_at:paidAt === initialTime ? null : fromLocal(paidAt),
      p_oldest:oldest, p_expected:preview.map(({ id, amount }) => ({ id, amount })) });
    onSave('Previous balance payment recorded.');
  }

  return <FormDialog draftKey={paymentDraft} title={t("Record Previous Balance Payment")} onClose={onClose} onSubmit={submit} submit={t("Confirm Payment")}>
    <p className="notice full">{name}{t(" · Eligible outstanding balance ")}{money(limit)}</p>
    <Select label={t("Apply payment to")} value={mode} onChange={(event) => setMode(event.target.value)}
      options={[[ 'single',t("Selected previous balance") ],['oldest',t("Oldest imported balances first")]]} />
    <Field label={t("Amount (PHP)")}><input {...moneyInput} min="0.01" max={Math.min(limit,maxMoney)} value={paidAmount} onChange={(event) => setPaidAmount(event.target.value)} /></Field>
    <PaymentDetailsFields>
      <Field label={t("Date and time (Manila)")}><input type="datetime-local" value={paidAt} onChange={(event) => setPaidAt(event.target.value)} max={localTime()} required /></Field>
    </PaymentDetailsFields>
    <div className="full"><h3 className="section-label">{t("Payment allocation preview")}</h3><DataTable rows={preview} empty={t("Enter an amount and payment date")} columns={[
      { key:'date', label:'Original bazaar date', render:(entry) => dateOnly(entry.date) },
      { key:'amount', label:'Apply', render:(entry) => money(entry.amount) },
      { key:'left', label:'Remaining', render:(entry) => money(entry.left) },
    ]} /></div>
  </FormDialog>;
}

export function PreviousBalanceTable({ rows, customers, events, onAction, actionMenu, showPriorPayments = false }) {
  useLanguage();
  const admin = useAuth().profile.role === 'admin';
  const names = indexBy(customers);
  return <DataTable rows={rows} empty={t("No matching imported previous balances")} columns={[
    { key:'customer', label:'Customer', render:(row) => names.get(row.customer_id)?.name },
    { key:'bazaar_date', label:'Original bazaar date', render:(row) => dateOnly(row.bazaar_date) },
    { key:'event', label:'Recorded bazaar', render:(row) => row.previous_bazaar_name || events.find((event) => event.id === row.event_id)?.name || 'Historical date' },
    { key:'created_at', label:'Entered at', render:(row) => dateTime(row.created_at) },
    { key:'opening_balance', label:'Opening receivable', render:(row) => money(row.opening_balance) },
    ...(showPriorPayments ? [{ key:'previously_paid',label:'Previously paid',
      render:(row) => row.original_amount == null ? t('Unknown') : money(row.previously_paid) }] : []),
    { key:'collected', label:'Collected since entry', render:(row) => money(row.collected) },
    { key:'balance', label:'Outstanding', render:(row) => row.voided_at ? '—' : money(row.balance) },
    { key:'status', label:'Status', render:(row) => <Status value={labelFor(row.status)} /> },
    { key:'actions', label:'Actions', render:(row) => {
      const select = (mode) => () => onAction({ mode, id:row.id });
      const actions = [{ label:'View Payment History', onSelect:select('history') }];
      if (admin && !row.voided_at) {
        if (Number(row.balance) > 0) actions.push({ label:'Record Payment', onSelect:select('pay') });
        actions.push({ label:'Edit', onSelect:select('edit') });
        if (Number(row.collected) === 0) actions.push({ label:'Void', onSelect:select('void'), danger:true });
      }
      if (actionMenu) return <RowActions label={t("Actions for ") + (names.get(row.customer_id)?.name ?? t("previous balance")) + ' · ' + dateOnly(row.bazaar_date)} actions={actions} />;
      return <div className="table-actions">{actions.map(({ label,onSelect,danger }) => (
        <button key={label} className={danger ? 'text-button red-text' : 'text-button'} onClick={onSelect}>{t(label)}</button>
      ))}</div>;
    } },
  ]} />;
}

export function PreviousBalanceDialog({ action, data, onClose, onChanged }) {
  useLanguage();
  const [receipt,setReceipt] = useState(null);
  const admin = useAuth().profile.role === 'admin';
  const notify = useToast();
  const row = data.previousBalances.find((entry) => entry.id === action.id);
  const name = data.customers.find((entry) => entry.id === row?.customer_id)?.name;
  const saved = (message) => { notify(message); onClose(); onChanged(); };
  if (admin && (action.mode === 'add' || (action.mode === 'edit' && row))) {
    return <BalanceForm key={row?.id || 'new'} row={row} customers={data.customers} onClose={onClose} onSave={saved} />;
  }
  if (!row) return null;
  if (admin && action.mode === 'pay') return <PreviousPayment row={row} balances={data.previousBalances} name={name} onClose={onClose} onSave={saved} />;
  if (admin && action.mode === 'void') return <FormDialog title={t("Void Previous Balance")} onClose={onClose} submit={t("Confirm Void")} danger
    onSubmit={async (form) => { await voidPreviousBalance(row.id, String(form.get('reason')).trim()); saved('Previous balance voided.'); }}>
    <p className="notice full">{name} · {dateOnly(row.bazaar_date)} · {money(row.balance)}</p>
    <Field label={t("Void reason")} full><textarea name="reason" maxLength={500} required /></Field>
  </FormDialog>;
  if (action.mode !== 'history') return null;
  if (receipt) return <LinkedCustomerPaymentReceipt id={receipt} onClose={() => setReceipt(null)} onChanged={onChanged} />;
  return <Dialog title={t("Previous Balance Payment History")} onClose={onClose} wide>
    <Details entries={[
      ['Customer',name], ...(row.previous_bazaar_name ? [['Previous Bazaar',row.previous_bazaar_name]] : []),
      ['Original bazaar date',dateOnly(row.bazaar_date)], ['Entered at',dateTime(row.created_at)],
      ['Original amount',row.original_amount == null ? 'Unknown' : money(row.original_amount)],
      ['Previously paid',row.original_amount == null ? 'Unknown' : money(row.previously_paid)],
      ['Opening receivable',money(row.opening_balance)], ['Collected since entry',money(row.collected)],
      ['Outstanding',row.voided_at ? '—' : money(row.balance)], ['Status',<Status value={labelFor(row.status)} />],
      ['Purchased items',row.purchased_items || '—'], ['Private notes',row.notes || '—'],
      ['Correction or void reason',row.correction_reason || '—'],
    ]} />
    <DataTable rows={data.previousCollections.filter((entry) => entry.balance_id === row.id)} empty={t("No payments recorded since entry")} columns={[
      { key:'paid_at', label:'Collected at', render:(entry) => dateTime(entry.paid_at) },
      { key:'amount', label:'Amount', render:(entry) => money(entry.amount) },
      { key:'method', label:'Payment method' }, { key:'reference', label:'Reference',render:(entry) => entry.reference || entry.customer_payment_id },
      { key:'receipt',label:'Receipt',render:(entry) => entry.customer_payment_id && <button className="text-button"
        onClick={() => setReceipt(entry.customer_payment_id)}>{t('View receipt')}</button> },
    ]} />
  </Dialog>;
}
