import { translate as t, useLanguage } from '../localization/language';
import { useId, useState } from 'react';
import { Field } from './Ui';

import { normalizedName } from '../utils/calculations';

export default function CustomerName({ customers, value, onType, onSelect }) {
  useLanguage();
  const optionsId = useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const term = normalizedName(value);
  const hits = term ? customers.filter((customer) => normalizedName(customer.name).startsWith(term)) : [];
  const options = [...hits.filter((customer) => normalizedName(customer.name) === term),
    ...hits.filter((customer) => normalizedName(customer.name) !== term)].slice(0,8);
  const expanded = open && options.length > 0;

  function choose(customer) {
    onSelect(customer);
    setOpen(false);
    setHighlight(-1);
  }

  function handleKey(event) {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      setOpen(false);
      setHighlight(-1);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) {
      event.preventDefault();
      setOpen(true);
      setHighlight((index) => event.key === 'ArrowDown'
        ? (index + 1) % options.length
        : index <= 0 ? options.length - 1 : index - 1);
    } else if (event.key === 'Enter' && expanded && options[highlight]) {
      event.preventDefault();
      choose(options[highlight]);
    }
  }

  return <div className="order-customer" data-keyboard-autocomplete>
    <Field label={t("Customer name")}><input data-draft-managed name="name" value={value} placeholder={t("Enter customer name")} autoComplete="off" maxLength={160} required
      role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? optionsId : undefined}
      aria-activedescendant={expanded && options[highlight] ? optionsId + '-' + options[highlight].id : undefined}
      onFocus={() => setOpen(true)} onBlur={() => { setOpen(false); setHighlight(-1); }} onKeyDown={handleKey}
      onChange={(event) => { onType(event.target.value); setOpen(true); setHighlight(-1); }} /></Field>
    {expanded && <ul id={optionsId} role="listbox" aria-label={t("Matching customers")} className="order-customer-options">
      {options.map((customer, index) => <li key={customer.id} role="presentation">
        <button type="button" tabIndex={-1} role="option" id={optionsId + '-' + customer.id} aria-selected={index === highlight}
          onPointerDown={(event) => event.preventDefault()} onClick={() => choose(customer)}>
          <span>{customer.name}</span>{customer.contact && <small>{customer.contact}</small>}
        </button>
      </li>)}
    </ul>}
  </div>;
}
