import { useCallback, useRef, useState } from 'react';
import { Archive, RotateCcw, Trash2, X } from 'lucide-react';
import { useData } from '../hooks/useData';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { manageCustomers } from '../services/customerService';
import { Dialog } from './ConfirmDialog';
import DataTable from './DataTable';
import { Load } from './Ui';

const pageSize = 15;
const bulkActions = {
  archive: {
    title:'Archive {count} selected customers?',
    singleTitle:'Archive 1 selected customer?',
    description:'They will leave the active customer list. Their transactions, payments, debts, and purchase history will stay available.',
    success:'Customers archived: {count}.',
  },
  restore: {
    title:'Restore {count} selected customers?',
    singleTitle:'Restore 1 selected customer?',
    description:'They will return to the active customer list and New Order. Their existing history will stay available.',
    success:'Customers restored: {count}.',
  },
  remove: {
    title:'Permanently remove {count} selected customers?',
    singleTitle:'Permanently remove 1 selected customer?',
    description:'These customer records cannot be restored after removal.',
    success:'Customers permanently removed: {count}.',
  },
};

function RemovalList({ title, customers }) {
  if (!customers.length) return null;
  return <div>
    <h3>{t(title,{ count:customers.length })}</h3>
    <ul>{customers.map(({id,name}) => <li key={id}>{name}</li>)}</ul>
  </div>;
}

function CustomerBulkDialog({ action, ids, archived, removeLabel, restoreLabel, onClose, onArchive, onSaved }) {
  const removing = action === 'remove';
  const load = useCallback(() => removing ? manageCustomers(ids,'preview_remove',archived) : Promise.resolve([]),[archived,ids,removing]);
  const review = useData(load);
  const lock = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const eligible = (review.data ?? []).filter((customer) => !customer.protected);
  const protectedCustomers = (review.data ?? []).filter((customer) => customer.protected);
  const targets = removing ? eligible.map(({id}) => id) : ids;
  const canConfirm = targets.length > 0 && (!removing || (!review.loading && !review.error));
  const details = bulkActions[action];
  const title = removing && !targets.length ? t('Review customer removal')
    : t(targets.length === 1 ? details.singleTitle : details.title,{ count:targets.length });
  const actionLabel = removing ? removeLabel : action === 'restore' ? restoreLabel : t('Archive');

  async function submit(event) {
    event.preventDefault();
    if (lock.current || !canConfirm) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const count = await manageCustomers(targets,action,archived);
      onSaved(t(details.success,{ count }));
    } catch (problem) {
      setError(problem.message);
      if (removing && problem.cause?.code === 'BZ003') review.reload();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return <Dialog title={title} onClose={onClose} busy={busy}>
    <form onSubmit={submit}>
      {removing && <Load query={review} hideStale>{() => <div className="customer-removal-review">
        <RemovalList title="Eligible for removal ({count})" customers={eligible} />
        <RemovalList title="Protected customers ({count})" customers={protectedCustomers} />
        {protectedCustomers.length > 0 && <p className="muted">{t(archived
          ? 'These customers have financial records and will stay archived.'
          : 'These customers have financial records. You can archive them to retain their history.')}</p>}
      </div>}</Load>}
      {canConfirm && <p>{t(details.description)}</p>}
      {error && <p className="notice error" role="alert">{translateError(error)}</p>}
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={busy}>{t('Cancel')}</button>
        {removing && !archived && protectedCustomers.length > 0 && !review.loading && !review.error &&
          <button type="button" className="button secondary" disabled={busy} onClick={() => onArchive(protectedCustomers.map(({id}) => id))}>
            <Archive size={17} />{t('Archive protected customers')}
          </button>}
        {canConfirm && <button type="submit" className={'button ' + (removing ? 'danger' : 'primary')} disabled={busy}>
          {busy ? t('Saving…') : actionLabel}
        </button>}
      </div>
    </form>
  </Dialog>;
}

function CustomerSelectionPage({ pageRows, table, archived, removeLabel, restoreLabel, onSaved }) {
  useLanguage();
  const [selected,setSelected] = useState(() => new Set());
  const [bulk,setBulk] = useState(null);
  const ids = pageRows.map(({id}) => id);
  const allSelected = ids.length > 0 && ids.length === selected.size;
  const toggleCustomer = (id) => setSelected((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const start = (action) => setBulk({ action,ids:ids.filter((id) => selected.has(id)) });
  const selectionColumn = {
    key:'selected',className:'customer-checkbox-cell',
    renderHeader:() => <label className="customer-select-label" title={t('Select all customers on this page')}>
      <input type="checkbox" aria-label={t('Select all customers on this page')} checked={allSelected}
        ref={(input) => { if (input) input.indeterminate = selected.size > 0 && !allSelected; }}
        onChange={() => setSelected(new Set(allSelected ? [] : ids))} />
      <span>{t('Select All')}</span>
    </label>,
    render:({id,name}) => <label className="customer-select-label">
      <input type="checkbox" aria-label={t('Select {customer}',{ customer:name })} checked={selected.has(id)} onChange={() => toggleCustomer(id)} />
    </label>,
  };

  return <>
    {selected.size > 0 && <div className="customer-selection-toolbar">
      <div role="status"><strong>{t('Selected customers: {count}',{ count:selected.size })}</strong>
        <span className="muted">{t('This page only')}</span></div>
      <div className="actions wrap">
        <button type="button" className="button secondary" disabled={Boolean(bulk)} onClick={() => start(archived ? 'restore' : 'archive')}>
          {archived ? <RotateCcw size={17} /> : <Archive size={17} />}{archived ? restoreLabel : t('Archive')}
        </button>
        <button type="button" className="button danger" disabled={Boolean(bulk)} onClick={() => start('remove')}><Trash2 size={17} />{removeLabel}</button>
        <button type="button" className="button secondary" disabled={Boolean(bulk)} onClick={() => setSelected(new Set())}>
          <X size={17} />{t('Clear Selection')}
        </button>
      </div>
    </div>}
    <DataTable {...table} columns={[selectionColumn,...table.columns]} />
    {bulk && <CustomerBulkDialog key={bulk.action} {...bulk} archived={archived} removeLabel={removeLabel} restoreLabel={restoreLabel}
      onClose={() => setBulk(null)} onArchive={(protectedIds) => setBulk({action:'archive',ids:protectedIds})}
      onSaved={(message) => { setSelected(new Set()); setBulk(null); onSaved(message); }} />}
  </>;
}

export default function CustomerSelectionTable({ admin, rows, columns, empty, ...selectionProps }) {
  const [requestedPage,setPage] = useState(1);
  const page = Math.min(requestedPage,Math.max(1,Math.ceil(rows.length/pageSize)));
  if (page !== requestedPage) setPage(page);
  const table = {rows,columns,empty,pageSize,currentPage:page,onPageChange:setPage};
  if (!admin) return <DataTable {...table} />;
  const pageRows = rows.slice((page-1)*pageSize,page*pageSize);
  return <CustomerSelectionPage key={pageRows.map(({id}) => id).join(',')} pageRows={pageRows} table={table} {...selectionProps} />;
}
