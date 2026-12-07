import { translate as t, translateError, useLanguage } from '../localization/language';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, RefreshCw, Search, Wallet, X } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import logo from '../assets/branding/logo.webp';
import { Details } from '../components/Ui';
import { BundleBreakdown } from '../components/BundlePrices';
import { getCustomerBalance, getPaymentSubmissions, rememberPayment, searchCustomerBalances } from '../services/publicBalanceService';
import { money, number } from '../utils/formatCurrency';
import { dateOnly, dateTime } from '../utils/formatDate';
import { rejectionReasons } from '../utils/gcashStatus';

const statuses = { paid:'Fully Paid', partial:'Partially Paid', unpaid:'Unpaid' };
const GcashDialog = lazy(() => import('../components/CustomerGcashDialog'));
const submissionStates = { pending:'Pending Verification',approved:'Payment Confirmed',rejected:'Payment Not Confirmed' };
const submissionDescriptions = {
  pending:'We received your screenshot. Wait for administrator confirmation before your balance changes.',
  approved:'Your payment was confirmed and deducted from your balance. Thank you!',
};
const filters = [
  ['all','All Events'],
  ['outstanding','Outstanding Balances'],
  ['paid','Fully Paid'],
];

function PaymentStatus({ status }) {
  useLanguage();
  return <span className={'customer-payment-status ' + status}>{t(statuses[status])}</span>;
}

function Totals({ record }) {
  return <Details entries={[
    ['Total purchases',money(record.total)],
    ['Amount paid',money(record.paid)],
    ['Remaining balance',money(record.balance)],
  ]} />;
}

function HistoryTable({ caption, columns, rows }) {
  useLanguage();
  return <table className="customer-history-table" aria-label={caption}>
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{t(column)}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>
      {row.map((cell, column) => <td key={column}><span aria-hidden="true" className="customer-cell-label">{t(columns[column])}</span>{cell}</td>)}
    </tr>)}</tbody>
  </table>;
}

function SubmittedPayments({ rows }) {
  const [limit,setLimit] = useState(5);
  if (!rows.length) return null;
  return <section className="customer-history submitted-payments" aria-labelledby="submitted-payments">
    <h2 id="submitted-payments">{t('Submitted Payment Status')}</h2>
    <ul className="customer-submissions">{rows.slice(0,limit).map((row,index) => <li key={row.submitted_at+':'+index} className="customer-event">
      <div className="customer-summary-head"><strong>{row.method} · {money(row.amount)}</strong>
        <span className={'customer-payment-status '+row.status}>{t(submissionStates[row.status])}</span></div>
      <small className="muted">{t('Submitted at')} {dateTime(row.submitted_at)}</small>
      {row.confirmed_at && <small className="muted">{t('Confirmed at')} {dateTime(row.confirmed_at)}</small>}
      <p>{t(submissionDescriptions[row.status] ?? rejectionReasons[row.rejection_reason] ?? rejectionReasons.unverified)}</p>
      {row.status==='rejected' && <small>{t('Submit a corrected screenshot using Click Here to Pay if needed.')}</small>}
    </li>)}</ul>
    {rows.length>limit && <button type="button" className="text-button" onClick={() => setLimit(limit+5)}>{t('View more submissions')}</button>}
  </section>;
}

function BalanceDetails({ balance, submissions, feedback, onRefresh, onClear, onPay }) {
  useLanguage();
  const [filter, setFilter] = useState('all');
  const visible = (event) => filter === 'all' || (filter === 'paid' ? event.status === 'paid' : event.status !== 'paid');
  const events = balance.events.filter(visible);
  const historical = balance.previous_balances ?? [];
  return <>
    <section className="customer-summary" aria-labelledby="customer-summary-name">
      <div className="customer-summary-head">
        <h2 id="customer-summary-name">{balance.name}</h2>
        <PaymentStatus status={balance.status} />
      </div>
      <div className="customer-balance-amount"><span><Wallet size={18} aria-hidden="true" />{t(" Remaining balance")}</span><strong>{money(balance.balance)}</strong></div>
      <Details entries={[[ 'Total recorded purchases',money(balance.total) ],[ 'Paid on recorded purchases',money(balance.paid) ]]} />
      {balance.status === 'paid' && <p className="notice success">{t("You have no outstanding balance. Thank you for supporting our food bazaar!")}</p>}
      <div className="actions wrap">
        {Number(balance.balance)>0 && <button type="button" className="button primary" onClick={onPay}>{t('Click Here to Pay')}</button>}
        <button type="button" className="button secondary" onClick={onRefresh}><RefreshCw size={16} aria-hidden="true" />{t(" Refresh Balance")}</button>
        <button type="button" className="button secondary" onClick={onClear}><Search size={16} aria-hidden="true" />{t(" Search Another Name")}</button>
      </div>
    </section>
    {feedback}
    <SubmittedPayments rows={submissions} />
    {historical.length > 0 && <section className="customer-history" aria-labelledby="previous-balances">
      <h2 id="previous-balances">{t("Previous Bazaar Balances")}</h2>
      {historical.some(visible) ? historical.filter(visible).map((entry, index) => (
        <details className="customer-event" key={entry.event_date + ':' + index} open={index === 0 || undefined}>
          <summary><strong>{dateOnly(entry.event_date)}</strong><PaymentStatus status={entry.status} /><ChevronDown size={18} aria-hidden="true" /></summary>
          <div className="customer-event-body">
            <Details entries={[
              ...(entry.original_amount == null ? [['Balance at entry',money(entry.opening_balance)]] :
                [['Original amount',money(entry.original_amount)], ['Previously paid',money(entry.previously_paid)]]),
              ['Paid since entry',money(entry.collected)], ['Remaining balance',money(entry.balance)],
              ...(entry.items ? [['Purchased items',entry.items]] : []),
            ]} />
          </div>
        </details>
      )) : <p className="customer-empty">{t("No previous balances match this filter.")}</p>}
    </section>}
    <section className="customer-history" aria-labelledby="purchase-history">
      <div className="customer-history-heading">
        <h2 id="purchase-history">{t("Purchase History")}</h2>
        <select aria-label={t("Filter bazaar events")} value={filter} onChange={(event) => setFilter(event.target.value)}>
          {filters.map(([value,label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
      </div>
      {events.length ? events.map((event, index) => <details className="customer-event" key={event.event_date + ':' + index} open={index === 0 || undefined}>
        <summary><strong>{dateOnly(event.event_date)}</strong><PaymentStatus status={event.status} /><ChevronDown size={18} aria-hidden="true" /></summary>
        <div className="customer-event-body">
          <Totals record={event} />
          {event.items.length ? <HistoryTable caption={t('Items purchased at the {date} bazaar',{ date:dateOnly(event.event_date) })}
            columns={['Product','Quantity',event.items.some((item) => item.pricing_snapshot) ? 'Pricing' : 'Unit price','Subtotal']}
            rows={event.items.map((item) => [item.product_name,number(item.quantity),
              item.pricing_snapshot ? <BundleBreakdown pricing={item.pricing_snapshot} /> : money(item.unit_price),money(item.subtotal)])} />
            : <p className="muted">{t("No item details were recorded for this bazaar.")}</p>}
        </div>
      </details>) : <p className="customer-empty">{balance.events.length ? t("No bazaar events match this filter.") : t("No purchases have been recorded.")}</p>}
    </section>
    <section className="customer-history" aria-labelledby="payment-history">
      <h2 id="payment-history">{t("Payment History")}</h2>
      {balance.payments.length ? <HistoryTable caption="Recorded payments and refunds"
        columns={['Payment date','Bazaar date','Amount','Method']}
        rows={balance.payments.map((payment) => [dateTime(payment.paid_at),dateOnly(payment.event_date) + (payment.historical ? ' (' + t('previous balance') + ')' : ''),
          money(payment.amount) + (payment.amount < 0 ? ' (' + t('refund') + ')' : ''),payment.method || '—'])} />
        : <p className="customer-empty">{t("No payments have been recorded.")}</p>}
    </section>
  </>;
}

function Skeleton({ message, detail = false }) {
  return <div className={'customer-skeleton' + (detail ? ' customer-skeleton-detail' : '')} role="status">
    <span>{t(message)}</span><i aria-hidden="true" /><i aria-hidden="true" />
  </div>;
}

export default function CustomerBalance() {
  const {hash}=useLocation();
  const [entered, setEntered] = useState(() => /(?:^#|&)(?:gcash_code|payment_status)=/.test(hash));
  if (entered) return <BalanceChecker hash={hash} />;

  return <main className="balance-welcome" aria-labelledby="balance-welcome-title">
    <div className="balance-welcome-content">
      <h1 id="balance-welcome-title" aria-label="Maligayang pagdating sa KKC Food Bazaar">
        <span className="balance-welcome-greeting" aria-hidden="true">Maligayang pagdating sa</span>
        <span className="balance-welcome-name" aria-hidden="true">KKC’S</span>
        <span className="balance-welcome-food" aria-hidden="true">FOOD</span>
        <span className="balance-welcome-bazaar" aria-hidden="true">Bazaar</span>
      </h1>
      <div className="balance-welcome-actions">
        <button type="button" className="balance-welcome-enter" onClick={() => setEntered(true)}>Pumasok <ArrowRight size={20} aria-hidden="true" /></button>
      </div>
    </div>
  </main>;
}

function BalanceChecker({ hash }) {
  useLanguage();
  const navigate = useNavigate();
  const heading = useRef(null);
  const input = useRef(null);
  const [name, setName] = useState('');
  const [search, setSearch] = useState(null);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [selection, setSelection] = useState(null);
  const [result, setResult] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [suggestionsOpen, setSuggestionsOpen] = useState(true);
  const [paymentDialog,setPaymentDialog] = useState(false);
  const [submissions,setSubmissions] = useState([]);
  const [paymentNotice,setPaymentNotice] = useState(null);
  const [linkNotice,setLinkNotice] = useState('');
  const [retrying,setRetrying] = useState(false);
  const hasPending = submissions.some((submission) => submission.status==='pending');
  const term = name.trim();
  const canSearch = term !== '' && !selection;
  const matches = search?.matches;

  useEffect(() => heading.current?.focus({ preventScroll:true }),[]);

  useEffect(() => {
    const key = new URLSearchParams(hash.slice(1)).get('payment_status');
    if (!key) return;
    const request = new AbortController();
    rememberPayment(key,request.signal).then(() => {
      if (!request.signal.aborted) setRefresh((attempt) => attempt+1);
    }).catch((error) => {
      if (!request.signal.aborted) setLinkNotice(error.message);
    }).finally(() => {
      if (!request.signal.aborted) navigate({hash:''},{replace:true,preventScrollReset:true});
    });
    return () => request.abort();
  },[hash,navigate]);

  useEffect(() => {
    if (!canSearch) return;
    const request = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const matches = await searchCustomerBalances(term,request.signal);
        if (!request.signal.aborted) setSearch({ matches });
      } catch (error) {
        if (!request.signal.aborted) setSearch({ error:error.message });
      }
    },400);
    return () => { window.clearTimeout(timer); request.abort(); };
  },[term,canSearch,searchAttempt]);

  useEffect(() => {
    if (!selection) return;
    const request = new AbortController();
    async function loadBalance() {
      const history = await getPaymentSubmissions(selection,request.signal).catch(() => null);
      if (request.signal.aborted) return;
      try {
        const balance = await getCustomerBalance(selection,request.signal);
        if (request.signal.aborted) return;
        setResult({ balance });
        if (history) setSubmissions(history.rows);
      } catch (error) {
        if (!request.signal.aborted) setResult({ error:error.message });
      }
    }
    loadBalance();
    return () => request.abort();
  },[selection,refresh]);

  useEffect(() => {
    if (!selection || !hasPending || result?.error) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState==='visible') setRefresh((attempt) => attempt+1);
    },45000);
    return () => window.clearInterval(timer);
  },[selection,hasPending,result?.error]);

  function updateName(value) {
    if (value.trim() !== term || selection) setSearch(null);
    setName(value);
    setSelection(null);
    setResult(null);
    setSubmissions([]);
    setPaymentNotice(null);
    setSuggestionsOpen(true);
  }

  function clear() {
    updateName('');
    input.current?.focus();
  }

  function select(match) {
    setName(match.name);
    setSelection(match.selection);
    setResult(null);
    setSubmissions([]);
    setPaymentNotice(null);
    setSuggestionsOpen(false);
  }

  function reloadBalance() {
    setRefresh((attempt) => attempt + 1);
  }

  async function saveReceipt(key) {
    try {
      await rememberPayment(key);
      setPaymentNotice({});
    } catch {
      setPaymentNotice({key});
    }
    reloadBalance();
  }

  async function submitted(key) {
    await saveReceipt(key);
    setPaymentDialog(false);
  }

  const feedback = paymentNotice && <div className="customer-submission-feedback">
    <p className="notice success" role="status">{t('We received your payment proof. An administrator will verify it before your balance changes.')}</p>
    {paymentNotice.key && <><p className="notice error" role="alert">{t('Your payment was submitted. Try saving its status on this device again.')}</p>
      <button type="button" className="text-button" disabled={retrying} onClick={async () => {
        setRetrying(true);
        try { await saveReceipt(paymentNotice.key); }
        finally { setRetrying(false); }
      }}>{t('Try again')}</button></>}
  </div>;

  return <main className="auth-page customer-balance-page">
    <section className="auth-form-side customer-balance-card">
      <Link className="back-link" to="/login"><ArrowLeft size={16} aria-hidden="true" />{t(" Back to Login")}</Link>
      <header className="customer-balance-header">
        <div className="auth-brand"><span className="brand-mark"><img src={logo} width="400" height="267" alt={t("KKC Food Bazaar logo")} /></span></div>
        <h1 ref={heading} tabIndex={-1}>{t("Check Your Balance")}</h1>
        <p className="auth-description">{t("Search your name to view your purchases and remaining balance.")}</p>
      </header>
      <section className="customer-search" aria-label={t("Customer search")} data-keyboard-autocomplete>
        <label htmlFor="customer-name">{t("Your name")}</label>
        <div className="input-icon customer-search-input">
          <Search size={18} aria-hidden="true" />
          <input ref={input} id="customer-name" value={name} maxLength={160} autoComplete="off"
            placeholder={t("Search your name...")} onChange={(event) => updateName(event.target.value)}
            onFocus={() => setSuggestionsOpen(true)} onKeyDown={(event) => {
              if (event.key === 'Escape') setSuggestionsOpen(false);
              if (event.key === 'ArrowDown' && canSearch && suggestionsOpen && matches?.length) {
                event.preventDefault();
                document.getElementById('customer-suggestion-first')?.focus();
              }
            }} />
          {name && <button type="button" className="icon-button" aria-label={t("Clear search")} onClick={clear}><X size={18} aria-hidden="true" /></button>}
        </div>
        {canSearch && suggestionsOpen && (!search ? <Skeleton message={t("Searching for customers…")} /> : search.error ?
          <div className="customer-search-feedback"><p className="notice error" role="alert">{translateError(search.error)}</p>
            <button type="button" className="text-button" onClick={() => { setSearch(null); setSearchAttempt((attempt) => attempt + 1); }}>{t("Try again")}</button>
          </div> : matches.length ? <ul className="customer-suggestions" aria-label={t("Matching customers")} onKeyDown={(event) => {
            if (event.key === 'Escape') { input.current?.focus(); setSuggestionsOpen(false); }
          }}>{matches.map((match,index) => <li key={match.selection}>
            <button type="button" id={index === 0 ? 'customer-suggestion-first' : undefined} onClick={() => select(match)}>
              <span>{match.name}</span>{match.name_number && <small>Record {match.name_number}</small>}
            </button>
          </li>)}</ul> : <p className="customer-empty" role="status">{t("No customer found. Please check your spelling and try again.")}</p>)}
      </section>
      {linkNotice && <p className="notice error" role="alert">{translateError(linkNotice)}</p>}
      {selection && (!result ? <Skeleton message={t("Loading balance…")} detail /> : result.error ?
        <div className="customer-search-feedback"><p className="notice error" role="alert">{translateError(result.error)}</p>
          <div className="actions wrap">
            <button type="button" className="button secondary" onClick={reloadBalance}>{t("Refresh Balance")}</button>
            <button type="button" className="button secondary" onClick={clear}>{t("Search Another Name")}</button>
          </div>
        </div> : <BalanceDetails key={selection} balance={result.balance} submissions={submissions} feedback={feedback}
          onRefresh={reloadBalance} onClear={clear} onPay={() => setPaymentDialog(true)} />)}
      {paymentDialog && <Suspense fallback={<Skeleton message={t('Loading…')} />}>
        <GcashDialog key={selection} selection={selection} onClose={() => setPaymentDialog(false)} onSubmitted={submitted} />
      </Suspense>}
      <footer className="customer-balance-footer">{t("For payment concerns or balance discrepancies, please contact the bazaar administrator.")}</footer>
    </section>
  </main>;
}
