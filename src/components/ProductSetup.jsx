import { useDraftKey, useDraftRequest, useDraftState } from '../hooks/useDraft';
import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { createEvent, previousLineup } from '../services/bazaarService';
import { importProducts, listCategories, listTemplates, saveTemplate, templateValues } from '../services/productService';
import { rows, signedImage } from '../services/api';
import { useData } from '../hooks/useData';
import { day } from '../utils/formatDate';
import { existingLineupProduct, matches } from '../utils/calculations';
import { money } from '../utils/formatCurrency';
import { readBundlePrices, reusableBundles } from '../utils/bundlePricing';
import { Field, FormDialog, Load, Panel, SearchField, Select, Status } from './Ui';
import { BundlePricingFields } from './BundlePricing';
import { BundlePriceList } from './BundlePrices';
import DataTable from './DataTable';

const choices = [
  ['previous','Same as Last Bazaar'],
  ['default','Use Default Products'],
  ['empty','Start from Scratch'],
];

function ConfigurationFields({ value, onChange, compact = false }) {
  useLanguage();
  const unit = value.unit || 'pieces';
  const ingredients = value.ingredients ?? [];
  const produced = unit === 'cups' || unit === 'servings';
  const change = (key, next) => onChange({ ...value, [key]:next });
  const numberField = (label, key, min = 0, step = '0.01', max = '999999999999.99') => <Field label={label}><input type="number" value={value[key] ?? ''} min={min} max={max} step={step} onChange={(event) => change(key,event.target.value || null)} /></Field>;
  return <>
    {!compact && <Select label={t("Product setup")} className="configuration-kind" value={unit} options={[[ 'pieces',t("Pack-based") ],['cups',t("Ingredient-based cups")],['servings',t("Ingredient-based servings")]]} onChange={(event) => onChange({ unit:event.target.value })} />}
    {!produced ? <>
      {numberField('Pieces per pack','units_per_pack',1,'1',2147483647)}
      {numberField('Pieces per serving','units_per_serving',1,'1',2147483647)}
      {numberField('Reference purchase cost','reference_purchase_cost')}
    </> : <>
      {unit === 'cups' && numberField('Cup size (oz)','cup_size_oz',0.01,'0.01',999.99)}
      {ingredients.map((item,index) => <div className="full template-ingredient-row" key={index}>
        <input aria-label={t("Ingredient ") + (index + 1)} value={item.name} placeholder={t("Ingredient")} maxLength={120} required onChange={(event) => change('ingredients',ingredients.map((entry,i) => i === index ? { ...entry, name:event.target.value } : entry))} />
        <input aria-label={t("Reference cost ") + (index + 1)} type="number" value={item.reference_cost ?? ''} placeholder={t("Reference cost")} min="0" max="999999999999.99" step="0.01" onChange={(event) => change('ingredients',ingredients.map((entry,i) => i === index ? { ...entry, reference_cost:event.target.value || null } : entry))} />
        <button type="button" className="icon-button production-remove" aria-label={t("Remove ingredient ") + (index + 1)} onClick={() => change('ingredients',ingredients.filter((_,i) => i !== index))}><Trash2 size={17} /></button>
      </div>)}
      <button type="button" className="button secondary template-add-ingredient" disabled={ingredients.length >= 100} onClick={() => change('ingredients',[...ingredients,{ name:'', reference_cost:null }])}><Plus size={16} />{t("Add ingredient")}</button>
      {numberField('Other reference costs','reference_additional_cost')}
    </>}
  </>;
}

function ProductPicker({ products, defaultIds, categories, sourceKey }) {
  useLanguage();
  const [draft, setSelected] = useDraftState('lineup:'+sourceKey,() => Object.fromEntries(products.filter((item) => defaultIds.includes(item.id)).map((item) => [item.id,item])));
  const available = new Set(products.map((item) => item.id));
  const selected = Object.fromEntries(Object.entries(draft).filter(([id]) => available.has(id)));
  const [search, setSearch] = useState('');
  const visible = products.filter((item) => matches(search,item.product_name));
  const add = (product) => setSelected((current) => ({ ...current, [product.id]:product }));
  const remove = (id) => setSelected((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
  const update = (product, changes) => add({ ...product, ...changes });
  return <section className="full product-picker">
    <div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Find products")} /><button type="button" className="button secondary" onClick={() => setSelected((current) => ({ ...Object.fromEntries(visible.map((item) => [item.id,item])), ...current }))}>{t("Select all shown")}</button></div>
    <p className="muted">{Object.keys(selected).length}{t(" selected. Stock and expenses start at zero.")}</p>
    {products.filter((item) => selected[item.id] || matches(search,item.product_name)).map((item) => {
      const draft = selected[item.id];
      const shown = matches(search,item.product_name);
      return <div key={item.id} className="configuration-option" hidden={!shown}>
        <label className="configuration-choice"><input type="checkbox" checked={Boolean(draft)} onChange={(event) => event.target.checked ? add(item) : remove(item.id)} /> {draft?.product_name ?? item.product_name}</label>
        {draft && <details onInvalidCapture={(event) => {
          setSearch(''); event.currentTarget.open = true;
        }}><summary>{t("Edit configuration")}</summary><div className="form-grid">
          <Field label={t("Product name")}><input value={draft.product_name} required maxLength={160} onChange={(event) => update(draft,{ product_name:event.target.value })} /></Field>
          <Field label={t("Selling price (₱)")}><input type="number" min="0" max="999999999999.99" step="0.01" value={draft.price} required onChange={(event) => update(draft,{ price:event.target.value })} /></Field>
          <BundlePricingFields rules={reusableBundles(draft)} regular={draft.price} prefix={`lineup_${item.id}`} configurationOnly />
          <Select label={t("Category")} value={draft.category_id ?? ''} empty={t("Uncategorized")} options={categories.filter((category) => category.active || category.id === draft.category_id).map((category) => [category.id,category.name])} onChange={(event) => update(draft,{ category_id:event.target.value })} />
          <Field label={t("Serving size")}><input value={draft.serving_size ?? ''} maxLength={80} onChange={(event) => update(draft,{ serving_size:event.target.value })} /></Field>
          <ConfigurationFields value={draft.configuration ?? {}} onChange={(configuration) => update(draft,{ configuration })} />
        </div></details>}
      </div>;
    })}
    {!visible.length && <p className="muted">{t("No matching saved products.")}</p>}
    <input type="hidden" name="lineup" value={JSON.stringify(Object.values(selected).map((item) => ({ id:item.id, ...templateValues(item) })))} />
  </section>;
}

function ProductSetup({ events, date, source, onSource, importOnly, sourceEventId }) {
  useLanguage();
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
    <fieldset className="full product-setup-options"><legend>{t("Product setup")}</legend>{choices.filter(([key]) => !importOnly || key !== 'empty').map(([key,label]) => <label className="configuration-choice" key={key}><input type="radio" name="setup" value={key} checked={source === key} disabled={key === 'previous' && !prior} onChange={() => onSource(key)} /> {key === 'previous' && sourceEventId ? t("Use products from the selected bazaar") : label}</label>)}
      {!prior && <small className="muted">{previous.loading ? t("Checking completed bazaars…") : previous.error || t("No completed bazaar before this date has a recorded product lineup.")}</small>}
    </fieldset>
    {source !== 'empty' && (source !== 'previous' || prior) && <Load query={templates}>{() => <Load query={categoryQuery}>{(categories) => <ProductPicker key={source + date + (prior?.event.id ?? '')} sourceKey={source + date + (prior?.event.id ?? '')}
      products={sourceProducts} defaultIds={source === 'previous' ? priorProducts.map((item) => item.id) : saved.filter((item) => item.is_default).map((item) => item.id)}
      categories={categories.filter((item) => item.kind === 'product')} />}</Load>}</Load>}
  </>;
}

function readLineup(form) {
  return JSON.parse(form.get('lineup') || '[]').map(({ id,...values }) => ({ ...values, configuration:{
    ...values.configuration, bundle_prices:readBundlePrices(form,`lineup_${id}`),
  } }));
}

export function CreateBazaarDialog({ events, requestId, sourceEventId, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey('create-bazaar',sourceEventId,'general');
  const request = useDraftRequest(key,requestId);
  const [date,setDate] = useDraftState('date',() => day(),{key,persist:true});
  const [source,setSource] = useDraftState('source',sourceEventId ? 'previous' : 'empty',{key,persist:true});
  return <FormDialog draftKey={key} title={t("Create Bazaar")} submit={t("Create Bazaar")} formClassName="create-bazaar-form" onClose={onClose} onSubmit={async (form) => {
    if (events.some((event) => event.event_date === date)) throw new Error('A bazaar already exists for this date.');
    if (source !== 'empty' && !form.has('lineup')) throw new Error('Wait for the product options to load.');
    const id = await createEvent(request(),date,readLineup(form));
    onSaved(id);
  }}>
    <Field label={t("Bazaar date")} full><input type="date" name="event_date" required value={date} onChange={(event) => { setDate(event.target.value); if (!sourceEventId) setSource('empty'); }} /></Field>
    <ProductSetup date={date} source={source} onSource={setSource} events={events} sourceEventId={sourceEventId} />
  </FormDialog>;
}

export function ImportProductsDialog({ event, events, fromPrevious, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey('import-lineup',String(fromPrevious),event.id);
  const [source,setSource] = useDraftState('source',fromPrevious ? 'previous' : 'default',{key});
  return <FormDialog draftKey={key} title={event.name + t(" · Import products")} submit={t("Import selected products")} wide onClose={onClose} onSubmit={async (form) => {
    const lineup = readLineup(form);
    if (!lineup.length) throw new Error('Choose products to import.');
    await importProducts(event.id,lineup);
    onSaved();
  }}><ProductSetup date={event.event_date} source={source} onSource={setSource} events={events} importOnly /></FormDialog>;
}

async function gallery(eventId) {
  const [templates,categories,products] = await Promise.all([listTemplates(),listCategories(),
    eventId ? rows('products','id:id::text,product_name,template_id','created_at',{filter:(query) => query.eq('event_id',eventId)}) : []]);
  const images = await Promise.all(templates.map((item) => signedImage('bazaar-product-images',item.image_path).catch(() => null)));
  return { templates:templates.map((item,index) => ({ ...item, image:images[index] })), categories:categories.filter((item) => item.kind === 'product'),products };
}

function TemplateEditor({ record, categories, duplicate, onClose, onSaved }) {
  useLanguage();
  const key = useDraftKey(duplicate ? 'duplicate-template' : 'template',record?.id,'general');
  const [configuration,setConfiguration] = useDraftState('configuration',record?.configuration ?? {},{key});
  const [price,setPrice] = useDraftState('price',record?.price ?? '',{key});
  return <FormDialog draftKey={key} revision={record?.updated_at} title={duplicate ? t("Duplicate template") : record ? t("Edit template") : t("Add product template")} onClose={onClose} formClassName="template-editor-form" onSubmit={async (form) => {
    const values = {
      product_name:String(form.get('product_name')).trim(), category_id:form.get('category') || null,
      price:form.get('price'), configuration:{ ...configuration,bundle_prices:readBundlePrices(form) },
      serving_size:configuration.unit === 'cups' && configuration.cup_size_oz ? configuration.cup_size_oz + ' oz cup'
        : configuration.units_per_serving ? configuration.units_per_serving + ' pieces' : null,
      is_default:form.has('default'), image_path:record?.image_path ?? null,
    };
    await saveTemplate(values,duplicate ? null : record?.id,form.get('image'));
    onSaved();
  }}>
    <Field label={t("Product name")}><input name="product_name" maxLength={160} required defaultValue={record?.product_name} /></Field>
    <Select label={t("Category")} name="category" empty={t("Uncategorized")} defaultValue={record?.category_id ?? ''} options={categories.filter((item) => item.active || item.id === record?.category_id).map((item) => [item.id,item.name])} />
    <Field label={t("Default selling price (₱)")}><input name="price" required type="number" min="0" max="999999999999.99" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} /></Field>
    <BundlePricingFields rules={reusableBundles(record)} regular={price} configurationOnly />
    <Field label={t("Product picture (optional)")}><input type="file" name="image" accept="image/png,image/jpeg,image/webp" /></Field>
    <ConfigurationFields value={configuration} onChange={setConfiguration} />
    <label className="full configuration-choice"><input type="checkbox" name="default" defaultChecked={!duplicate && record?.is_default} />{t(" Default product")}</label>
    <p className="muted full">{t("Reference costs don’t affect stock or expenses.")}</p>
  </FormDialog>;
}

export function ProductMasterList({ event, notify, onImported, onRestock }) {
  useLanguage();
  const usableEvent = event?.inventory_isolated && ['active','upcoming'].includes(event.status);
  const eventId = usableEvent ? event.id : null;
  const load = useCallback(() => gallery(eventId),[eventId]);
  const query = useData(load,'templates catalog');
  const [dialog,setDialog] = useState(null);
  const [search,setSearch] = useState('');
  const [archived,setArchived] = useState(false);
  const close = () => setDialog(null);
  const saved = (message) => { close(); query.reload(); notify(message); };
  return <Panel title={t("Product Master List")} action={<button className="button primary" onClick={() => setDialog({ mode:'edit' })}><Plus size={17} />{t(" Add product template")}</button>}>
    <div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder={t("Search templates")} /><label className="configuration-choice template-archive-toggle"><input type="checkbox" checked={archived} onChange={(action) => setArchived(action.target.checked)} />{t(" Show archived templates")}</label></div>
    <Load query={query}>{({ templates,categories,products }) => <>
      <DataTable rows={templates.filter((item) => matches(search,item.product_name) && (archived || !item.archived))} empty={t("No reusable products yet")} columns={[
        { key:'product_name', label:'Product', render:(item) => <div className="table-product">{item.image && <img src={item.image} alt="" loading="lazy" />}<strong>{item.product_name}</strong></div> },
        { key:'price', label:'Default price', render:(item) => <>{money(item.price)}<BundlePriceList bundles={reusableBundles(item)} /></> },
        { key:'status', label:'Status', render:(item) => <Status value={item.archived ? 'Archived' : item.is_default ? 'Default' : 'Active'} /> },
        { key:'actions', label:'Actions', render:(item) => {
          const existing = existingLineupProduct(products,item.id,item.product_name);
          return <div className="table-actions">
          <button className="text-button" onClick={() => setDialog({ mode:'edit', item })}>{t("Edit")}</button>
          <button className="text-button" onClick={() => setDialog({ mode:'duplicate', item })}>{t("Duplicate")}</button>
          {!item.archived && usableEvent && (existing
            ? <button className="text-button" onClick={() => onRestock(existing.id)}>{t("Add stock")}</button>
            : <button className="text-button" onClick={() => setDialog({ mode:'import', item })}>{t("Add to selected bazaar")}</button>)}
          {!item.archived && <button className="text-button" onClick={() => setDialog({ mode:'default', item })}>{item.is_default ? t("Remove from defaults") : t("Set as default")}</button>}
          <button className="text-button" onClick={() => setDialog({ mode:'archive', item })}>{item.archived ? t("Restore") : t("Archive")}</button>
        </div>;
        } },
      ]} />
      {(dialog?.mode === 'edit' || dialog?.mode === 'duplicate') && <TemplateEditor record={dialog.item} categories={categories} duplicate={dialog.mode === 'duplicate'} onClose={close} onSaved={() => saved('Template saved.')} />}
      {dialog?.mode === 'import' && <FormDialog title={t("Add to selected bazaar")} onClose={close} onSubmit={async () => {
        await importProducts(event.id,[templateValues(dialog.item,dialog.item.id)]);
        saved('Product added to the bazaar lineup.'); onImported();
      }}><p className="full">{dialog.item.product_name}{t(" will be added to ")}{event.name}{t(" with zero stock.")}</p></FormDialog>}
      {['archive','default'].includes(dialog?.mode) && <FormDialog title={t("Update template")} onClose={close} onSubmit={async () => {
        const item = dialog.item;
        await saveTemplate(dialog.mode === 'archive' ? { archived:!item.archived, is_default:false } : { is_default:!item.is_default },item.id);
        saved('Template updated.');
      }}><p className="full">{dialog.item.product_name}</p></FormDialog>}
    </>}</Load>
  </Panel>;
}
