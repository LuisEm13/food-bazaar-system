import { useState } from 'react';
import { Download } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useBazaar } from '../hooks/useBazaar';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { deleteUser, listUsers, setProfileEmail, updateAccount, updateName } from '../services/authService';
import { rows } from '../services/api';
import { removeBrandingImage, saveSettings } from '../services/settingsService';
import { productCosts } from '../services/productService';
import { Dialog } from '../components/ConfirmDialog';
import { Details, Field, FormDialog, Header, Load, Panel, SearchField, Status, Tabs } from '../components/Ui';
import CategoryManager from '../components/CategoryManager';
import DataTable from '../components/DataTable';
import { dateTime } from '../utils/formatDate';
import { matches } from '../utils/calculations';
import { download } from '../utils/exportCsv';

const loadLogs = () => rows('audit_logs');
const brandingAssets = { logo:'Logo', banner:'Original bazaar banner', menu:'Original menu poster' };
const exportTables = [
  'profiles','bazaar_events','previous_bazaar_summaries','categories','products','bazaar_product_templates','customers','sales','bazaar_admin_sale_items','payments','capital_contributions','expenses','bazaar_reimbursement_payments','bazaar_opening_funds','bazaar_funds_adjustments','bazaar_available_funds_ledger','inventory_movements','inventory_purchase_batches','audit_logs','system_settings',
];
const exportFields = {
  products:'id:id::text,product_name,price,stock,created_at,category_id,description,image_path,serving_size,low_stock_threshold,is_active,updated_at,event_id,template_id,configuration,closing_stock',
  inventory_movements:'id,event_id,from_event_id,sale_id,kind,quantity,delta,stock_after,reason,recorded_by,created_at,allocated_cost,related_movement_id,product_id:product_id::text',
};
export default function Settings() {
  const { profile,user,reloadProfile } = useAuth();
  const { settingsQuery, active } = useBazaar();
  const admin = profile.role === 'admin';
  const [tab,setTab] = useState(admin ? 'General' : 'Account');
  return <><Header title="Settings" subtitle="Manage your account and bazaar preferences." />
    <Tabs items={admin ? ['General','Account','Users','Product Settings','Bazaar Settings','Data Management'] : ['Account']} value={tab} onChange={setTab} />
    {tab === 'Account' && <Account profile={profile} user={user} reload={reloadProfile} />}
    {admin && tab === 'Users' && <Users self={user.id} />}
    {admin && tab === 'Product Settings' && <><Load query={settingsQuery}>{(settings) => <Preferences type="stock" settings={settings} reload={settingsQuery.reload} />}</Load><CategoryManager kind="product" /><CategoryManager kind="expense" /></>}
    {admin && ['General','Bazaar Settings'].includes(tab) && <Load query={settingsQuery}>{(settings) => <Preferences key={tab} type={tab === 'General' ? 'general' : 'bazaar'} active={active} settings={settings} reload={settingsQuery.reload} />}</Load>}
    {admin && tab === 'Data Management' && <DataManagement />}
  </>;
}

function Account({ profile,user,reload }) {
  const notify = useToast();
  const [mode,setMode] = useState(null);
  const close = () => setMode(null);
  return <Panel title="Your account">
    <Details entries={[[ 'Name',profile.display_name ],['Email address',user.email],['Joined',dateTime(profile.created_at)]]} />
    <div className="actions wrap"><button className="button secondary" onClick={() => setMode('profile')}>Edit display name</button><button className="button secondary" onClick={() => setMode('email')}>Change email</button><button className="button secondary" onClick={() => setMode('password')}>Change password</button></div>
    {mode && <FormDialog title={mode === 'password' ? 'Change password' : mode === 'email' ? 'Change email' : 'Edit display name'} onClose={close} onSubmit={async (form) => {
      if (mode === 'password') {
        if (form.get('password') !== form.get('confirm')) throw new Error('The passwords must match.');
        await updateAccount({ password:form.get('password') }); notify('Password updated.');
      } else if (mode === 'email') {
        await setProfileEmail(String(form.get('email')).trim()); notify('Check your email to confirm the change.');
      } else {
        await updateName(String(form.get('name')).trim()); notify('Display name updated.');
      }
      reload(); close();
    }}>
      {mode === 'password' ? <><Field full label="New password"><input type="password" name="password" required minLength={8} /></Field><Field full label="Confirm new password"><input type="password" name="confirm" required minLength={8} /></Field></> :
        mode === 'email' ? <Field full label="New email address"><input type="email" name="email" defaultValue={user.email} required /></Field> : <Field full label="Display name"><input name="name" defaultValue={profile.display_name} maxLength={120} required /></Field>}
    </FormDialog>}
  </Panel>;
}

function Preferences({ type,settings,active,reload }) {
  const [edit,setEdit] = useState(false);
  const [removal,setRemoval] = useState(null);
  const notify = useToast();
  const title = type === 'general' ? 'General settings' : type === 'bazaar' ? 'Bazaar preferences' : 'Inventory defaults';
  const removalName = removal && brandingAssets[removal.asset].toLowerCase();
  async function submit(form) {
    const text = (key) => String(form.get(key)).trim();
    const values = type === 'general' ? { system_name:text('system_name'),organization:text('organization'),receipt_footer:text('receipt_footer'),
      ...(settings.public_balance_checker_enabled != null && { public_balance_checker_enabled:form.has('public_balance_checker_enabled') }) } : type === 'bazaar'
      ? { default_location:text('location') }
      : { default_threshold:Number(form.get('threshold')) };
    await saveSettings(values,type === 'general' ? form : null);
    notify('Settings saved.'); setEdit(false); reload();
  }
  return <Panel title={title} action={<button className="button secondary" onClick={() => setEdit(true)}>Edit settings</button>}>
    <Details entries={type === 'general' ? [[ 'System name',settings.system_name ],['Organization',settings.organization],['Currency','Philippine peso (PHP)'],['Timezone','Asia/Manila'],['Receipt footer',settings.receipt_footer || '—']] : type === 'bazaar'
      ? [[ 'Active bazaar',active?.name || 'None' ],['Default location',settings.default_location || '—']]
      : [['Default low-stock threshold',settings.default_threshold]]} />
    {type === 'general' && <div className="branding-previews">{Object.keys(brandingAssets).map((asset) => {
      const path = settings[`${asset}_path`];
      if (!path) return null;
      return <figure key={asset}>
        {settings[asset] ? <img src={settings[asset]} alt={'Current ' + asset} /> : <span className="muted">Preview unavailable</span>}
        <figcaption>{asset}<button type="button" className="text-button" aria-label={'Remove ' + brandingAssets[asset].toLowerCase()} onClick={() => setRemoval({ asset, path })}>Remove</button></figcaption>
      </figure>;
    })}</div>}
    {type === 'bazaar' && <Link className="button secondary" to="/bazaars">Manage bazaar events</Link>}
    {type === 'general' && settings.public_balance_checker_enabled != null && <Details entries={[
      ['Public customer balance checker',settings.public_balance_checker_enabled ? 'Enabled' : 'Disabled'],
    ]} />}
    {edit && <FormDialog title={title} onClose={() => setEdit(false)} onSubmit={submit}>{type === 'general' ? <>
      <Field label="System name"><input name="system_name" maxLength={120} defaultValue={settings.system_name} required /></Field><Field label="Organization"><input name="organization" maxLength={120} defaultValue={settings.organization} required /></Field>
      <Field label="Receipt footer" full><textarea name="receipt_footer" defaultValue={settings.receipt_footer} maxLength={500} /></Field>
      {settings.public_balance_checker_enabled != null && <div className="full">
        <label className="remember-me"><input type="checkbox" name="public_balance_checker_enabled" defaultChecked={settings.public_balance_checker_enabled} aria-describedby="balance-privacy" /> Enable public customer balance checking</label>
        <p className="muted" id="balance-privacy">Anyone who searches a customer name can view matching purchase and payment history. The checker does not verify identity.</p>
      </div>}
      {Object.entries(brandingAssets).map(([key,label]) => <Field key={key} label={label}><input type="file" name={key} accept="image/png,image/jpeg,image/webp" /></Field>)}
    </> : type === 'bazaar'
      ? <Field label="Default location" full><input name="location" defaultValue={settings.default_location} maxLength={200} /></Field>
      : <Field label="Default low-stock threshold (servings)" full><input type="number" min="0" step="1" name="threshold" required defaultValue={settings.default_threshold} /></Field>}</FormDialog>}
    {removal && <FormDialog title={'Remove ' + removalName} submit="Remove" danger onClose={() => setRemoval(null)} onSubmit={async () => {
      await removeBrandingImage(removal.asset,removal.path);
      setRemoval(null);
      reload();
      notify('Image removed.');
    }}><p className="full">The {removalName} will be removed from the bazaar. You can upload a replacement in Edit settings.</p></FormDialog>}
  </Panel>;
}

function Users({ self }) {
  const query = useData(listUsers);
  const notify = useToast();
  const [search,setSearch] = useState('');
  const [selected,setSelected] = useState(null);
  async function confirmDeletion() {
    await deleteUser(selected.id);
    setSelected(null);
    query.reload();
    notify('User deleted.');
  }
  return <Panel title="User management">
    <div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder="Search name or email" /></div>
    <Load query={query}>{(users) => <DataTable rows={users.filter((user) => matches(search,user.display_name,user.account_email))} columns={[
      { key:'display_name',label:'Name' },{ key:'account_email',label:'Email' },
      { key:'active',label:'Status',render:(row) => <Status value={row.active ? 'Active' : 'Inactive'} /> },
      { key:'role',label:'Access',render:(row) => row.id === self ? `Your ${row.role} account` : row.active ? row.role : 'Pending verification or inactive' },
      { key:'actions',label:'Actions',render:(row) => row.id !== self && <button type="button" className="button danger" onClick={() => setSelected(row)}>Delete user</button> },
    ]} />}</Load>
    {selected && <FormDialog title="Delete user" submit="Delete user" danger onClose={() => setSelected(null)} onSubmit={confirmDeletion}>
      <p className="full"><strong>{selected.display_name}</strong>{selected.account_email && <> ({selected.account_email})</>} will lose access to this account. Their sales, payments, and audit history will be kept. This action cannot be undone.</p>
    </FormDialog>}
  </Panel>;
}

function DataManagement() {
  const query = useData(loadLogs);
  const [search,setSearch] = useState('');
  const [record,setRecord] = useState(null);
  const [confirm,setConfirm] = useState(false);
  const notify = useToast();
  async function exportData() {
    const records = await Promise.all(exportTables.map((table) => rows(table,exportFields[table] || '*')));
    const costs = await productCosts();
    const data = Object.fromEntries(exportTables.map((table,index) => [table,records[index]]));
    const costMap = new Map(costs.map((row) => [row.id,row.cost_per_serving]));
    data.products = data.products.map((row) => ({ ...row,cost_per_serving:costMap.get(row.id) }));
    data.sale_items = data.bazaar_admin_sale_items;
    delete data.bazaar_admin_sale_items;
    download('kkc-bazaar-records.json',JSON.stringify({ exported_at:new Date().toISOString(),data },null,2),'application/json');
    setConfirm(false); notify('Database records exported.');
  }
  return <><Panel title="Data export"><div className="actions wrap"><button className="button secondary" onClick={() => setConfirm(true)}><Download size={17} /> Export database records</button><Link className="button secondary" to="/reports">Export financial reports</Link></div></Panel>
    <Panel title="Audit history"><div className="toolbar"><SearchField value={search} onChange={setSearch} placeholder="Table name, record ID, or action" /></div><Load query={query}>{(records) => <DataTable rows={records.filter((row) => matches(search,row.table_name,row.record_id,row.action))} columns={[
      { key:'created_at',label:'Date',render:(row) => dateTime(row.created_at) },{ key:'table_name',label:'Table' },{ key:'record_id',label:'Record ID' },{ key:'action',label:'Action' },{ key:'actor_id',label:'Actor' },
      { key:'actions',label:'Details',render:(row) => <button className="text-button" onClick={() => setRecord(row)}>View audit record</button> },
    ]} />}</Load></Panel>
    {record && <Dialog title={record.action + ' · ' + record.table_name} onClose={() => setRecord(null)} wide><Details entries={[[ 'Record ID',record.record_id ],['Actor',record.actor_id],['Date',dateTime(record.created_at)]]} />
      <div className="audit-values"><div><h3>Before</h3><pre>{JSON.stringify(record.before_values,null,2)}</pre></div><div><h3>After</h3><pre>{JSON.stringify(record.after_values,null,2)}</pre></div></div>
    </Dialog>}
    {confirm && <FormDialog title="Export database records" submit="Confirm export" onClose={() => setConfirm(false)} onSubmit={exportData}><p className="full">This file contains private customer, staff, and financial information. Save it in a location authorized for bazaar records.</p></FormDialog>}
  </>;
}
