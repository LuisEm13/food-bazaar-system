import { translate as t, useLanguage } from '../localization/language';
import { useDraftState } from '../hooks/useDraft';
import { Field, Select } from './Ui';
import { day } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { methods } from '../utils/calculations';

export function AdvanceDetails({ record, purchase = false, productAdvance = false }) {
  useLanguage();
  return <>
    <Field label={t(productAdvance ? 'Name of person who advanced funds' : 'Contributor name')}><input name="advance_contributor" defaultValue={record?.advance_contributor} maxLength={160} required /></Field>
    {purchase && <>
      <Field label={t("Date of purchase")}><input type="date" name="advance_date" defaultValue={day()} max={day()} required /></Field>
      <Field label={t("Product or purchase description (optional)")} full><input name="advance_description" maxLength={500} placeholder={t("Defaults to the product name")} /></Field>
    </>}
    <Field label={t("Abono notes (optional)")} full><textarea name="advance_notes" maxLength={500} defaultValue={record?.advance_notes} /></Field>
  </>;
}

export default function PurchaseFunding({ total, events, eventId, showEvent = false, requiresEvent = false, lockedEvent = false,
  initialFunding = 'bazaar', initialMethod = 'Cash', initialBazaarFunding }) {
  useLanguage();
  const [funding,setFunding] = useDraftState('purchase-funding',initialFunding);
  const [percentage,setPercentage] = useDraftState('purchase-share','0');
  const [selectedEvent,setSelectedEvent] = useDraftState('purchase-event',null);
  const personal = funding === 'personal';
  const canShare = events.some((event) => event.id === (selectedEvent ?? eventId) && event.inventory_isolated);
  const rate = Number(percentage);
  return <>
    <Select label={t("Funding source")} data-draft-managed name="purchase_funding" value={funding} options={[
      ['bazaar',t("Bazaar Funds")],...(!lockedEvent || eventId ? [['personal',t("Personal Advance / Abono")]] : []),
    ]} onChange={(event) => setFunding(event.target.value)} />
    {lockedEvent ? <input type="hidden" name="purchase_event" value={eventId || ''} /> : (personal || showEvent) && <Select label={t("Bazaar date")} data-draft-managed name="purchase_event" empty={t("Choose bazaar")} options={events.map((event) => [event.id,event.name])} value={selectedEvent ?? eventId ?? ''} onChange={(event) => { setSelectedEvent(event.target.value); setPercentage('0'); }} required={personal || requiresEvent} />}
    {!personal && <>
      {initialBazaarFunding && <Select label={t("Bazaar funds used")} name="bazaar_funding" translateOptions
        options={[[ 'capital','Capital / Puhunan' ],[ 'sales','Collected sales' ]]} defaultValue={initialBazaarFunding} />}
      <Select label={t("Purchase payment method")} name="purchase_method" translateOptions options={methods} defaultValue={initialMethod} required />
      <Field label={t("Purchase date")}><input type="date" name="purchase_date" defaultValue={day()} max={day()} required /></Field>
    </>}
    {personal && <>
      <Field label={t("Original advance")} full><input value={total == null ? '—' : money(total)} readOnly /></Field>
      <AdvanceDetails purchase productAdvance />
      {canShare && <div className="purchase-summary full">
        <Field label={t("Contributor profit share (%)")}><input data-draft-managed name="profit_share_percentage" type="number" min="0" max="100" step="0.01" value={percentage} onChange={(event) => setPercentage(event.target.value)} required /></Field>
        {rate >= 0 && rate <= 100 && <p>{t('Profit split')} · {t('Contributor share')} {rate}% · {t('Bazaar share')} {Math.round((100-rate)*100)/100}%</p>}
        {rate > 0 && <label className="configuration-choice"><input type="checkbox" name="confirm_product_share" required />{t('Apply this share to the actual profit of this product for this bazaar.')}</label>}
      </div>}
      <Field label={t("Receipt (optional)")} full><input name="advance_receipt" type="file" accept="image/png,image/jpeg,image/webp" /></Field>
    </>}
  </>;
}
