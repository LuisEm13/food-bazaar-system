import { translate as t, translateError, useLanguage } from '../localization/language';
import { useRef, useState } from 'react';
import { AlertCircle, CalendarDays, Search } from 'lucide-react';
import { Dialog } from './ConfirmDialog';
import LoadingSpinner from './LoadingSpinner';
import { useBazaar } from '../hooks/useBazaar';
import { clearDraft, DraftContext, hadDraftUpload, hasDraft, readDraft, useDraftKey, writeDraft } from '../hooks/useDraft';
import { useDraftFields } from '../hooks/useDraftFields';

export function Header({ title, subtitle, children }) {
  return <div className="page-heading"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{children && <div className="actions">{children}</div>}</div>;
}
export function Panel({ title, children, action, className = '' }) {
  return <section className={'panel ' + className}>{title && <div className="panel-head"><h2>{title}</h2>{action}</div>}{children}</section>;
}
export function Load({ query, children, hideStale = false }) {
  useLanguage();
  if (query.loading && !query.data) return <LoadingSpinner />;
  return <>{query.error && <div className="notice error" role="alert"><AlertCircle size={18} /><span>{translateError(query.error)}</span><button className="button secondary" onClick={query.reload}>{t("Retry")}</button></div>}{query.data && (!hideStale || !query.error) ? children(query.data) : null}</>;
}
export function Status({ value }) {
  useLanguage();
  const label = String(value || 'unknown').replaceAll('_', ' ');
  return <span className={'status status-' + String(value).replaceAll(' ', '-').toLowerCase()}>{t(label)}</span>;
}
export function Tabs({ items, value, onChange }) {
  useLanguage();
  return <div className="tabs" aria-label={t("View options")}>{items.map((item) => {
    const [id, text] = typeof item === 'string' ? [item, item] : item;
    return <button type="button" aria-pressed={value === id} key={id} onClick={() => onChange(id)}>{t(text)}</button>;
  })}</div>;
}
export function Field({ label, children, full = false }) {
  useLanguage();
  return <label className={'field' + (full ? ' full' : '')}><span>{t(label)}</span>{children}</label>;
}
export function SearchField({ value, onChange, placeholder = 'Search records' }) {
  useLanguage();
  return <label className="search"><Search size={17} /><input aria-label={t(placeholder)} placeholder={t(placeholder)} type="search" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} /></label>;
}
export function Select({ label, options, empty, translateOptions = false, ...props }) {
  useLanguage();
  return <Field label={label}><select {...props}>{empty !== undefined && <option value="">{t(empty)}</option>}{options.map((item) => {
    const [value, text] = Array.isArray(item) ? item : [item, item];
    return <option key={value} value={value}>{translateOptions ? t(text) : text}</option>;
  })}</select></Field>;
}
export function DateRange({ filters, setFilters }) {
  useLanguage();
  return <><Field label={t("From")}><input aria-label={t("From date")} type="date" value={filters.from || ''} max={filters.to || undefined} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></Field><Field label={t("To")}><input aria-label={t("To date")} type="date" value={filters.to || ''} min={filters.from || undefined} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></Field></>;
}
export function EventSelect({ events, empty = 'All bazaars', ...props }) {
  useLanguage();
  return <Select label={t("Bazaar date")} options={events.map((event) => [event.id, event.name])} empty={empty} {...props} />;
}
export function BazaarSelect({ value, onChange, modes = [] }) {
  useLanguage();
  const { selectableEvents, selected, selectEvent } = useBazaar();
  const scope = value === undefined ? selected?.id : value;
  return <Select label={t("Bazaar date")} value={scope ?? 'unselected'} options={[
    ...(scope == null ? [['unselected',t("Choose a bazaar")]] : []),
    ...selectableEvents.map((event) => [event.id, event.name + ' · ' + t(event.status)]),
    ...modes.map(([id,label]) => [id,t(label)]),
  ]} onChange={(event) => (onChange ?? selectEvent)(event.target.value)} />;
}
export function ActiveNotice({ event }) {
  useLanguage();
  return <div className="notice"><CalendarDays size={19} />{event ? <span>{t("Active bazaar ")}<strong>{event.name}</strong></span> : t("No active bazaar. An administrator can start one in Bazaar History.")}</div>;
}
export function FormDialog({ title, onClose, onSubmit, submit = 'Save', pendingLabel = 'Saving…', children, wide, formClassName, danger = false, showCancel = true,
  draft, draftKey, record, eventId, revision, sessionFields, protectRevision = false }) {
  useLanguage();
  const localDraftKey = useDraftKey(draft,record,eventId);
  const key = draftKey ?? localDraftKey;
  const fields = useDraftFields(key,sessionFields);
  const [restored, setRestored] = useState(() => hasDraft(key));
  const [closing, setClosing] = useState(false);
  const [recordRevision,setRecordRevision] = useState(() => readDraft(key,'$revision') ?? revision);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function handleSubmit(event) {
    event.preventDefault();
    if (lock.current) return;
    if (protectRevision && recordRevision != null && recordRevision !== revision) {
      setError('This record changed while you were editing. Review the latest information before saving.');
      return;
    }
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const saved = await onSubmit(new FormData(event.currentTarget));
      if (saved !== false) clearDraft(key);
    }
    catch (problem) { setError(problem.message); }
    finally { lock.current = false; setBusy(false); }
  }
  function close() {
    if (hasDraft(key)) setClosing(true);
    else onClose();
  }
  function captureRevision() {
    if (recordRevision != null && readDraft(key,'$revision') === undefined) writeDraft(key,'$revision',recordRevision);
  }
  const changed = recordRevision != null && recordRevision !== revision;
  return <Dialog title={title} onClose={close} wide={wide} busy={busy}>
    <form {...fields} className={formClassName} onSubmit={handleSubmit} onChangeCapture={captureRevision} autoComplete="off">
      {restored && !closing && <div className="notice draft-notice" role="status"><span>{t('Your unsaved draft has been restored.')}{hadDraftUpload(key) && t(' Select any upload files again before saving.')}</span>
        <button type="button" className="text-button" onClick={() => setRestored(false)}>{t('Continue Editing')}</button>
        <button type="button" className="text-button" onClick={() => { clearDraft(key); onClose(); }}>{t('Discard Draft')}</button></div>}
      {changed && <div className="notice draft-notice" role="status">{t('This record changed while you were editing. Review the latest information before saving.')}
        {protectRevision && <button type="button" className="text-button" onClick={() => {
          setRecordRevision(revision); writeDraft(key,'$revision',revision); setError('');
        }}>{t('Confirm latest version')}</button>}</div>}
      <div className="form-grid"><DraftContext.Provider value={key}>{children}</DraftContext.Provider></div>{error && <p className="notice error" role="alert">{translateError(error)}</p>}
      {closing ? <div className="form-actions"><span>{t('Keep your draft for later?')}</span>
        <button type="button" className="button secondary" onClick={onClose}>{t('Keep Draft')}</button>
        <button type="button" className="button secondary" onClick={() => { clearDraft(key); onClose(); }}>{t('Discard Draft')}</button>
        <button type="button" className="text-button" onClick={() => setClosing(false)}>{t('Continue Editing')}</button>
      </div> : <div className="form-actions">{showCancel && <button type="button" className="button secondary" onClick={close} disabled={busy}>{t("Cancel")}</button>}<button className={danger ? 'button danger' : 'button primary'} disabled={busy}>{t(busy ? pendingLabel : submit)}</button></div>}
    </form>
  </Dialog>;
}
export function Details({ entries }) {
  useLanguage();
  return <dl className="details">{entries.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value ?? '—'}</dd></div>)}</dl>;
}
