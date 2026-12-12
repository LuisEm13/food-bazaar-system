import { translate as t, useLanguage } from '../localization/language';
import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { useData } from '../hooks/useData';
import { save } from '../services/api';
import { listCategories } from '../services/productService';
import { Field, FormDialog, Load, Panel, Status } from './Ui';
import DataTable from './DataTable';

export default function CategoryManager({ kind, onChanged }) {
  useLanguage();
  const query = useData(listCategories);
  const notify = useToast();
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  async function store(values, id) {
    await save('categories', values, id);
    notify('Category updated.');
    close(); query.reload(); onChanged?.();
  }
  return <Panel title={kind === 'product' ? t("Product categories") : t("Expense categories")} action={<button className="button secondary" onClick={() => setDialog({})}><Plus size={17} />{t(" Add category")}</button>}>
    <Load query={query}>{(rows) => <DataTable rows={rows.filter((item) => item.kind === kind)} empty={t("No categories yet")} columns={[
      { key:'name', label:'Name' }, { key:'active', label:'Status', render:(item) => <Status value={item.active ? 'Active' : 'Archived'} /> },
      { key:'actions', label:'Actions', render:(item) => <div className="table-actions"><button className="text-button" onClick={() => setDialog(item)}>{t("Edit")}</button><button className="text-button" onClick={() => setDialog({ ...item, confirm:true })}>{item.active ? t("Archive") : t("Restore")}</button></div> },
    ]} />}</Load>
    {dialog && <FormDialog draft={dialog.confirm ? undefined : 'category'} record={dialog.id ?? kind} eventId="general"
      title={dialog.confirm ? (dialog.active ? t("Archive category") : t("Restore category")) : dialog.id ? t("Edit category") : t("Add category")} onClose={close} submit={dialog.confirm ? t("Confirm") : t("Save")} onSubmit={(form) => {
      if (dialog.confirm) return store({ active:!dialog.active }, dialog.id);
      const name = String(form.get('name')).trim();
      return store(dialog.id ? { name } : { name, kind }, dialog.id);
    }}>{dialog.confirm ? <p className="full">{dialog.name}{t(" will be ")}{dialog.active ? t("hidden from new entries.") : t("available for new entries.")}</p> : <Field label={t("Category name")} full><input name="name" defaultValue={dialog.name} required maxLength={120} /></Field>}</FormDialog>}
  </Panel>;
}
