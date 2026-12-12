import { useDraftKey, useDraftState } from '../hooks/useDraft';
import { translate as t, useLanguage } from '../localization/language';
import { Dialog } from './ConfirmDialog';
import { Details, Field, FormDialog } from './Ui';
import { cents, amount } from '../utils/calculations';
import { dateOnly, day } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';

const limit = '999999999999.99';
const fields = [
  ['capital','Capital / Puhunan (₱, optional)'],
  ['sales','Total Sales (₱)'],
  ['cost_of_goods','Cost of Goods Sold (₱)'],
  ['operating_expenses','Operating Expenses (₱)'],
];

export function PreviousBazaarForm({ record, onClose, onSave }) {
  useLanguage();
  const key = useDraftKey('previous-bazaar',record?.id,'general');
  const [method, setMethod] = useDraftState('method',record?.recording_method || 'profit_only',{key});
  const [values, setValues] = useDraftState('values',() => ({
    reported_profit:record?.reported_profit ?? '',
    ...Object.fromEntries(fields.map(([name]) => [name,record?.[name] ?? ''])),
  }),{key});
  const latestDate = (record?.profit_deposits ?? []).reduce((latest, deposit) =>
    deposit.movement_date < latest ? deposit.movement_date : latest,day());
  const complete = method === 'complete';
  const profit = amount(complete
    ? cents(values.sales) - cents(values.cost_of_goods) - cents(values.operating_expenses)
    : cents(values.reported_profit));
  const change = (event) => {
    const { name, value } = event.target;
    setValues((before) => ({ ...before, [name]:value }));
  };

  async function submit(form) {
    const eventDate = form.get('event_date');
    await onSave({
      name:record?.name && record.name !== record.event_date ? record.name : eventDate,
      event_date:eventDate, recording_method:method, notes:String(form.get('notes')).trim(),
      reported_profit:complete ? null : values.reported_profit,
      available_cash:form.get('available_cash') || null,
      available_gcash:form.get('available_gcash') || null,
      ...Object.fromEntries(fields.map(([key]) => [key,complete && values[key] !== '' ? values[key] : null])),
    });
  }

  return <FormDialog draftKey={key} revision={record?.updated_at} title={record ? t("Edit Previous Bazaar") : t("Import Previous Bazaar")} submit={record ? t("Save changes") : t("Save previous bazaar")} formClassName="previous-bazaar-form" onClose={onClose} onSubmit={submit}>
    <p className="full previous-bazaar-intro">{t("Record financial results from previous bazaar events.")}</p>
    <Field label="Bazaar date" full><input name="event_date" type="date" defaultValue={record?.event_date ?? latestDate} max={latestDate} required /></Field>
    <fieldset className="full previous-bazaar-method">
      <legend>{t("Recording Method")}</legend>
      {[['profit_only','Total Profit Only'],['complete','Complete Financial Summary']].map(([value,label]) => <label key={value}>
        <input type="radio" name="recording_method" value={value} checked={method === value} onChange={() => setMethod(value)} />{t(label)}
      </label>)}
    </fieldset>
    {complete ? fields.map(([name,label]) => <Field key={name} label={label} full>
      <input type="number" name={name} min="0" max={limit} step="0.01" placeholder="0.00" value={values[name]} onChange={change} required={name !== 'capital'} />
    </Field>) : <Field label={t("Total Net Profit / Tubo (₱)")} full>
      <input type="number" name="reported_profit" min={`-${limit}`} max={limit} step="0.01" placeholder="0.00" value={values.reported_profit} onChange={change} required />
    </Field>}
    <Field label={t("Notes (Optional)")} full><textarea name="notes" maxLength={500} rows={3} defaultValue={record?.notes} placeholder={t("Additional information about the previous bazaar...")} /></Field>
    <div className="full purchase-summary previous-bazaar-profit">
      <span>{t("Total Net Profit")}</span><output className={profit < 0 ? 'red-text' : 'previous-profit-positive'}>{money(profit)}</output>
    </div>
    <Field label={t("Cash available for transfer (optional)")} full><input name="available_cash" type="number" min="0" max={limit} step="0.01" defaultValue={record?.available_cash} /></Field>
    <Field label={t("GCash available for transfer (optional)")} full><input name="available_gcash" type="number" min="0" max={limit} step="0.01" defaultValue={record?.available_gcash} /></Field>
  </FormDialog>;
}

export function PreviousBazaarDetails({ record, onClose }) {
  return <Dialog title={dateOnly(record.event_date)} onClose={onClose}>
    <Details entries={[[ 'Recording method',record.recording_method === 'complete' ? 'Complete Financial Summary' : 'Total Profit Only'],
      ...(record.recording_method === 'complete' ? [
        ['Capital / Puhunan',record.capital == null ? '—' : money(record.capital)],['Sales',money(record.sales)],
        ['Cost of goods sold',money(record.cost_of_goods)],['Operating expenses',money(record.operating_expenses)],
      ] : []),['Total Net Profit',money(record.net_profit)],
      ['Cash available for transfer',record.available_cash == null ? '—' : money(record.available_cash)],
      ['GCash available for transfer',record.available_gcash == null ? '—' : money(record.available_gcash)],
      ['Notes',record.notes || '—']]} />
  </Dialog>;
}

export function PreviousProfitForm({ record, onClose, onSave }) {
  useLanguage();
  const profit = cents(record.net_profit);
  const hasSplit = cents(record.available_cash) + cents(record.available_gcash) === profit;
  return <FormDialog title={t("Add to Available Funds")} submit={t("Add net profit")} onClose={onClose} onSubmit={async (form) => {
    const cash = form.get('cash') || '0';
    const gcash = form.get('gcash') || '0';
    if (cents(cash) + cents(gcash) !== profit) throw new Error('Cash and GCash must add up to ' + money(record.net_profit) + '.');
    await onSave(cash,gcash);
  }}>
    <p className="full"><strong>{dateOnly(record.event_date)}</strong>{t(" has ")}<strong>{money(record.net_profit)}</strong>{t(" in net profit.")}</p>
    <p className="muted full">{t("Enter the Cash and GCash amounts from this profit that are available separately from the current balance.")}</p>
    <Field label="Cash (₱)"><input name="cash" type="number" min="0" max={record.net_profit} step="0.01" defaultValue={hasSplit ? record.available_cash : ''} placeholder="0.00" /></Field>
    <Field label="GCash (₱)"><input name="gcash" type="number" min="0" max={record.net_profit} step="0.01" defaultValue={hasSplit ? record.available_gcash : ''} placeholder="0.00" /></Field>
  </FormDialog>;
}
