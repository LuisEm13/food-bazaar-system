import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { useData } from '../hooks/useData';
import { save } from '../services/api';
import { listCategories } from '../services/productService';
import { Field, FormDialog, Load, Panel, Status } from './Ui';
import DataTable from './DataTable';

export default function CategoryManager({ kind, onChanged }) {
  const query = useData(listCategories);
  const notify = useToast();
  const [dialog, setDialog] = useState(null);
  const close = () => setDialog(null);
  async function store(values, id) {
    await save('categories', values, id);
    notify('Category updated.');
    close(); query.reload(); onChanged?.();
  }
  return <Panel title={kind === 'product' ? 'Product categories' : 'Expense categories'} action={<button className="button secondary" onClick={() => setDialog({})}><Plus size={17} /> Add category</button>}>
    <Load query={query}>{(rows) => <DataTable rows={rows.filter((item) => item.kind === kind)} empty="No categories yet" columns={[
      { key:'name', label:'Name' }, { key:'active', label:'Status', render:(item) => <Status value={item.active ? 'Active' : 'Archived'} /> },
      { key:'actions', label:'Actions', render:(item) => <div className="table-actions"><button className="text-button" onClick={() => setDialog(item)}>Edit</button><button className="text-button" onClick={() => setDialog({ ...item, confirm:true })}>{item.active ? 'Archive' : 'Restore'}</button></div> },
    ]} />}</Load>
    {dialog && <FormDialog title={dialog.confirm ? (dialog.active ? 'Archive category' : 'Restore category') : dialog.id ? 'Edit category' : 'Add category'} onClose={close} submit={dialog.confirm ? 'Confirm' : 'Save'} onSubmit={(form) => {
      if (dialog.confirm) return store({ active:!dialog.active }, dialog.id);
      const name = String(form.get('name')).trim();
      return store(dialog.id ? { name } : { name, kind }, dialog.id);
    }}>{dialog.confirm ? <p className="full">{dialog.name} will be {dialog.active ? 'hidden from new entries.' : 'available for new entries.'}</p> : <Field label="Category name" full><input name="name" defaultValue={dialog.name} required maxLength={120} /></Field>}</FormDialog>}
  </Panel>;
}
