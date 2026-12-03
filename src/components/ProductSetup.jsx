import { useCallback, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { createEvent, previousLineup } from '../services/bazaarService';
import { importProducts, listCategories, listTemplates, saveTemplate, templateValues } from '../services/productService';
import { signedImage } from '../services/api';
import { useData } from '../hooks/useData';
import { day } from '../utils/formatDate';
import { matches } from '../utils/calculations';
import { money } from '../utils/formatCurrency';
import { Field, FormDialog, Load, Panel, SearchField, Select, Status } from './Ui';
import DataTable from './DataTable';

const choices = [
  ['previous','Same as Last Bazaar'],
  ['default','Use Default Products'],
  ['empty','Start from Scratch'],
];

function ConfigurationFields({ value, onChange, compact = false }) {
  const unit = value.unit || 'pieces';
  const ingredients = value.ingredients ?? [];
  const produced = unit === 'cups' || unit === 'servings';
  const change = (key, next) => onChange({ ...value, [key]:next });
  const numberField = (label, key, min = 0, step = '0.01', max = '999999999999.99') => <Field label={label}><input type="number" value={value[key] ?? ''} min={min} max={max} step={step} onChange={(event) => change(key,event.target.value || null)} /></Field>;
  return <>
    {!compact && <Select label="Product setup" className="configuration-kind" value={unit} options={[[ 'pieces','Pack-based' ],['cups','Ingredient-based cups'],['servings','Ingredient-based servings']]} onChange={(event) => onChange({ unit:event.target.value })} />}
    {!produced ? <>
      {numberField('Pieces per pack','units_per_pack',1,'1',2147483647)}
      {numberField('Pieces per serving','units_per_serving',1,'1',2147483647)}
      {numberField('Reference purchase cost','reference_purchase_cost')}
    </> : <>
      {unit === 'cups' && numberField('Cup size (oz)','cup_size_oz',0.01,'0.01',999.99)}
      {ingredients.map((item,index) => <div className="full template-ingredient-row" key={index}>
        <input aria-label={'Ingredient ' + (index + 1)} value={item.name} placeholder="Ingredient" maxLength={120} required onChange={(event) => change('ingredients',ingredients.map((entry,i) => i === index ? { ...entry, name:event.target.value } : entry))} />
        <input aria-label={'Reference cost ' + (index + 1)} type="number" value={item.reference_cost ?? ''} placeholder="Reference cost" min="0" max="999999999999.99" step="0.01" onChange={(event) => change('ingredients',ingredients.map((entry,i) => i === index ? { ...entry, reference_cost:event.target.value || null } : entry))} />
        <button type="button" className="icon-button production-remove" aria-label={'Remove ingredient ' + (index + 1)} onClick={() => change('ingredients',ingredients.filter((_,i) => i !== index))}><Trash2 size={17} /></button>
      </div>)}
      <button type="button" className="button secondary template-add-ingredient" disabled={ingredients.length >= 100} onClick={() => change('ingredients',[...ingredients,{ name:'', reference_cost:null }])}><Plus size={16} />Add ingredient</button>
      {numberField('Other reference costs','reference_additional_cost')}
    </>}
  </>;
}

function ProductPicker({ products, defaultIds, categories }) {
  const [selected, setSelected] = useState(() => Object.fromEntries(products.filter((item) => defaultIds.includes(item.id)).map((item) => [item.id,item])));
  const [search, setSearch] = useState('');
  const visible = products.filter((item) => matches(search,item.product_name));
  const add = (product) => setSelected((current) => ({ ...current, [product.id]:product }));
  const remove = (id) => setSelected((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
  const update = (product, changes) => add({ ...product, ...changes });
  return <section className="full product-picker">
    <div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder="Find products" /><button type="button" className="button secondary" onClick={() => setSelected((current) => ({ ...Object.fromEntries(visible.map((item) => [item.id,item])), ...current }))}>Select all shown</button></div>
    <p className="muted">{Object.keys(selected).length} selected. Stock and expenses start at zero.</p>
    {visible.map((item) => {
      const draft = selected[item.id];
      return <div key={item.id} className="configuration-option">
        <label className="configuration-choice"><input type="checkbox" checked={Boolean(draft)} onChange={(event) => event.target.checked ? add(item) : remove(item.id)} /> {draft?.product_name ?? item.product_name}</label>
        {draft && <details><summary>Edit configuration</summary><div className="form-grid">
          <Field label="Product name"><input value={draft.product_name} required maxLength={160} onChange={(event) => update(draft,{ product_name:event.target.value })} /></Field>
          <Field label="Selling price (₱)"><input type="number" min="0" max="999999999999.99" step="0.01" value={draft.price} required onChange={(event) => update(draft,{ price:event.target.value })} /></Field>
          <Select label="Category" value={draft.category_id ?? ''} empty="Uncategorized" options={categories.filter((category) => category.active || category.id === draft.category_id).map((category) => [category.id,category.name])} onChange={(event) => update(draft,{ category_id:event.target.value })} />
          <Field label="Serving size"><input value={draft.serving_size ?? ''} maxLength={80} onChange={(event) => update(draft,{ serving_size:event.target.value })} /></Field>
          <ConfigurationFields value={draft.configuration ?? {}} onChange={(configuration) => update(draft,{ configuration })} />
        </div></details>}
      </div>;
    })}
    {!visible.length && <p className="muted">No matching saved products.</p>}
    <input type="hidden" name="lineup" value={JSON.stringify(Object.values(selected).map((item) => templateValues(item)))} />
  </section>;
}

function ProductSetup({ events, date, source, onSource, importOnly, sourceEventId }) {
  const loadPrior = useCallback(() => previousLineup(events,date,sourceEventId),[events,date,sourceEventId]);
  const templates = useData(listTemplates,'templates');
  const categoryQuery = useData(listCategories,'catalog');
  const previous = useData(loadPrior,'catalog inventory');
  const prior = previous.data;
  const saved = (templates.data ?? []).filter((item) => !item.archived).map((item) => ({ ...item, template_id:item.id }));
  const priorProducts = prior?.products ?? [];
  const templateIds = new Set(priorProducts.map((item) => item.template_id).filter(Boolean));
  const sourceProducts = source === 'previous'
    ? [...priorProducts,...saved.filter((item) => !templateIds.has(item.id))]
    : saved;
  return <>
    <fieldset className="full product-setup-options"><legend>Product setup</legend>{choices.filter(([key]) => !importOnly || key !== 'empty').map(([key,label]) => <label className="configuration-choice" key={key}><input type="radio" name="setup" value={key} checked={source === key} disabled={key === 'previous' && !prior} onChange={() => onSource(key)} /> {key === 'previous' && sourceEventId ? 'Use products from the selected bazaar' : label}</label>)}
      {!prior && <small className="muted">{previous.loading ? 'Checking completed bazaars…' : previous.error || 'No completed bazaar before this date has a recorded product lineup.'}</small>}
    </fieldset>
    {source !== 'empty' && (source !== 'previous' || prior) && <Load query={templates}>{() => <Load query={categoryQuery}>{(categories) => <ProductPicker key={source + date + (prior?.event.id ?? '')}
      products={sourceProducts} defaultIds={source === 'previous' ? priorProducts.map((item) => item.id) : saved.filter((item) => item.is_default).map((item) => item.id)}
      categories={categories.filter((item) => item.kind === 'product')} />}</Load>}</Load>}
  </>;
}

function readLineup(form) {
  return JSON.parse(form.get('lineup') || '[]');
}

export function CreateBazaarDialog({ events, requestId, sourceEventId, onClose, onSaved }) {
  const [date,setDate] = useState(() => day());
  const [source,setSource] = useState(sourceEventId ? 'previous' : 'empty');
  return <FormDialog title="Create Bazaar" submit="Create Bazaar" formClassName="create-bazaar-form" onClose={onClose} onSubmit={async (form) => {
    if (events.some((event) => event.event_date === date)) throw new Error('A bazaar already exists for this date.');
    if (source !== 'empty' && !form.has('lineup')) throw new Error('Wait for the product options to load.');
    await createEvent(requestId,date,readLineup(form));
    onSaved();
  }}>
    <Field label="Bazaar date" full><input type="date" name="event_date" required value={date} onChange={(event) => { setDate(event.target.value); if (!sourceEventId) setSource('empty'); }} /></Field>
    <ProductSetup date={date} source={source} onSource={setSource} events={events} sourceEventId={sourceEventId} />
  </FormDialog>;
}

export function ImportProductsDialog({ event, events, fromPrevious, onClose, onSaved }) {
  const [source,setSource] = useState(fromPrevious ? 'previous' : 'default');
  return <FormDialog title={event.name + ' · Import products'} submit="Import selected products" wide onClose={onClose} onSubmit={async (form) => {
    const lineup = readLineup(form);
    if (!lineup.length) throw new Error('Choose products to import.');
    await importProducts(event.id,lineup);
    onSaved();
  }}><ProductSetup date={event.event_date} source={source} onSource={setSource} events={events} importOnly /></FormDialog>;
}

async function gallery() {
  const [templates,categories] = await Promise.all([listTemplates(),listCategories()]);
  const images = await Promise.all(templates.map((item) => signedImage('bazaar-product-images',item.image_path).catch(() => null)));
  return { templates:templates.map((item,index) => ({ ...item, image:images[index] })), categories:categories.filter((item) => item.kind === 'product') };
}

function TemplateEditor({ record, categories, duplicate, onClose, onSaved }) {
  const [configuration,setConfiguration] = useState(record?.configuration ?? {});
  return <FormDialog title={duplicate ? 'Duplicate template' : record ? 'Edit template' : 'Add product template'} onClose={onClose} formClassName="template-editor-form" onSubmit={async (form) => {
    const values = {
      product_name:String(form.get('product_name')).trim(), category_id:form.get('category') || null,
      price:form.get('price'), configuration,
      serving_size:configuration.unit === 'cups' && configuration.cup_size_oz ? configuration.cup_size_oz + ' oz cup'
        : configuration.units_per_serving ? configuration.units_per_serving + ' pieces' : null,
      is_default:form.has('default'), image_path:record?.image_path ?? null,
    };
    await saveTemplate(values,duplicate ? null : record?.id,form.get('image'));
    onSaved();
  }}>
    <Field label="Product name"><input name="product_name" maxLength={160} required defaultValue={record?.product_name} /></Field>
    <Select label="Category" name="category" empty="Uncategorized" defaultValue={record?.category_id ?? ''} options={categories.filter((item) => item.active || item.id === record?.category_id).map((item) => [item.id,item.name])} />
    <Field label="Default selling price (₱)"><input name="price" required type="number" min="0" max="999999999999.99" step="0.01" defaultValue={record?.price} /></Field>
    <Field label="Product picture (optional)"><input type="file" name="image" accept="image/png,image/jpeg,image/webp" /></Field>
    <ConfigurationFields value={configuration} onChange={setConfiguration} />
    <label className="full configuration-choice"><input type="checkbox" name="default" defaultChecked={!duplicate && record?.is_default} /> Default product</label>
    <p className="muted full">Reference costs don’t affect stock or expenses.</p>
  </FormDialog>;
}

export function ProductMasterList({ event, notify, onImported }) {
  const query = useData(gallery,'templates catalog');
  const [dialog,setDialog] = useState(null);
  const [search,setSearch] = useState('');
  const [archived,setArchived] = useState(false);
  const usableEvent = event?.inventory_isolated && ['active','upcoming'].includes(event.status);
  const close = () => setDialog(null);
  const saved = (message) => { close(); query.reload(); notify(message); };
  return <Panel title="Product Master List" action={<button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} /> Add product template</button>}>
    <div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder="Search templates" /><label className="configuration-choice template-archive-toggle"><input type="checkbox" checked={archived} onChange={(action) => setArchived(action.target.checked)} /> Show archived templates</label></div>
    <Load query={query}>{({ templates,categories }) => <>
      <DataTable rows={templates.filter((item) => matches(search,item.product_name) && (archived || !item.archived))} empty="No reusable products yet" columns={[
        { key:'product_name', label:'Product', render:(item) => <div className="table-product">{item.image && <img src={item.image} alt="" loading="lazy" />}<strong>{item.product_name}</strong></div> },
        { key:'price', label:'Default price', render:(item) => money(item.price) },
        { key:'status', label:'Status', render:(item) => <Status value={item.archived ? 'Archived' : item.is_default ? 'Default' : 'Active'} /> },
        { key:'actions', label:'Actions', render:(item) => <div className="table-actions">
          <button className="text-button" onClick={() => setDialog({ mode:'edit', item })}>Edit</button>
          <button className="text-button" onClick={() => setDialog({ mode:'duplicate', item })}>Duplicate</button>
          {!item.archived && usableEvent && <button className="text-button" onClick={() => setDialog({ mode:'import', item })}>Add to selected bazaar</button>}
          {!item.archived && <button className="text-button" onClick={() => setDialog({ mode:'default', item })}>{item.is_default ? 'Remove from defaults' : 'Set as default'}</button>}
          <button className="text-button" onClick={() => setDialog({ mode:'archive', item })}>{item.archived ? 'Restore' : 'Archive'}</button>
        </div> },
      ]} />
      {(dialog?.mode === 'edit' || dialog?.mode === 'duplicate') && <TemplateEditor record={dialog.item} categories={categories} duplicate={dialog.mode === 'duplicate'} onClose={close} onSaved={() => saved('Template saved.')} />}
      {dialog?.mode === 'import' && <FormDialog title="Add to selected bazaar" onClose={close} onSubmit={async () => {
        await importProducts(event.id,[templateValues(dialog.item,dialog.item.id)]);
        saved('Product added to the bazaar lineup.'); onImported();
      }}><p className="full">{dialog.item.product_name} will be added to {event.name} with zero stock.</p></FormDialog>}
      {['archive','default'].includes(dialog?.mode) && <FormDialog title="Update template" onClose={close} onSubmit={async () => {
        const item = dialog.item;
        await saveTemplate(dialog.mode === 'archive' ? { archived:!item.archived, is_default:false } : { is_default:!item.is_default },item.id);
        saved('Template updated.');
      }}><p className="full">{dialog.item.product_name}</p></FormDialog>}
    </>}</Load>
  </Panel>;
}
