import { useState } from 'react';
import { Field, Select } from './Ui';
import { day } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { methods } from '../utils/calculations';

export function AdvanceDetails({ record, purchase = false }) {
  return <>
    <Field label="Contributor name"><input name="advance_contributor" defaultValue={record?.advance_contributor} maxLength={160} required /></Field>
    {purchase && <>
      <Field label="Date of purchase"><input type="date" name="advance_date" defaultValue={day()} max={day()} required /></Field>
      <Field label="Product or purchase description (optional)" full><input name="advance_description" maxLength={500} placeholder="Defaults to the product name" /></Field>
    </>}
    <Field label="Abono notes (optional)" full><textarea name="advance_notes" maxLength={500} defaultValue={record?.advance_notes} /></Field>
  </>;
}

export default function PurchaseFunding({ total, events, eventId, showEvent = false, requiresEvent = false, lockedEvent = false }) {
  const [funding,setFunding] = useState('bazaar');
  const personal = funding === 'personal';
  return <>
    <Select label="Funding source" name="purchase_funding" value={funding} options={[
      ['bazaar','Bazaar Funds'],...(!lockedEvent || eventId ? [['personal','Personal Advance / Abono']] : []),
    ]} onChange={(event) => setFunding(event.target.value)} />
    {lockedEvent ? <input type="hidden" name="purchase_event" value={eventId || ''} /> : (personal || showEvent) && <Select label="Bazaar date" name="purchase_event" empty="Choose bazaar" options={events.map((event) => [event.id,event.name])} defaultValue={eventId || ''} required={personal || requiresEvent} />}
    {!personal && <>
      <Select label="Purchase payment method" name="purchase_method" options={methods} defaultValue="Cash" required />
      <Field label="Purchase date"><input type="date" name="purchase_date" defaultValue={day()} max={day()} required /></Field>
    </>}
    {personal && <>
      <Field label="Total amount advanced" full><input value={total == null ? '—' : money(total)} readOnly /></Field>
      <AdvanceDetails purchase />
      <Field label="Receipt (optional)" full><input name="advance_receipt" type="file" accept="image/png,image/jpeg,image/webp" /></Field>
    </>}
  </>;
}
