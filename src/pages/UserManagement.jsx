import { useCallback, useState } from 'react';
import { CircleCheck, CircleX, Clock, PauseCircle, Users } from 'lucide-react';
import { Dialog } from '../components/ConfirmDialog';
import DataTable from '../components/DataTable';
import StatCard from '../components/StatCard';
import { Details, Field, FormDialog, Header, Load, Panel, SearchField, Select, Status } from '../components/Ui';
import { useAuth } from '../hooks/useAuth';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { listUsers } from '../services/authService';
import { manageRegistration, registrationDelivery, removeRegistrationAccount } from '../services/registrationService';
import { matches } from '../utils/calculations';
import { dateTime } from '../utils/formatDate';

const statuses = [['pending','Pending'],['approved','Approved'],['rejected','Rejected'],['suspended','Suspended']];
const roles = [['staff','Staff'],['admin','Administrator'],['super_admin','Super administrator']];
const roleValue = (user) => user.is_super_admin ? 'super_admin' : user.role;
const roleLabel = (user) => roles.find(([role]) => role === roleValue(user))?.[1];
const actionLabels = {
  approve:'Approve Account', reject:'Reject Account', suspend:'Suspend Account', reactivate:'Reactivate Account',
  role:'Change User Role', resend:'Resend Approval Email', details:'View Account Details', delete:'Delete user',
};
const success = {
  approve:'Account approved. The notification email was queued.', reject:'Registration rejected. The notification email was queued.',
  suspend:'Account suspended and sessions revoked.', reactivate:'Account reactivated.', role:'User role updated.',
  resend:'Approval email queued.', delete:'User deleted.',
};

function UserDetails({ account, users, close }) {
  const load = useCallback(() => registrationDelivery(account.id),[account.id]);
  const delivery = useData(load);
  const actor = (id) => users.find((user) => user.id === id)?.display_name ?? id;
  return <Dialog title="Account details" onClose={close} wide>
    <Details entries={[
      ['Full name',account.display_name],['Email',account.account_email],['Role',roleLabel(account)],
      ['Account status',<Status value={account.approval_status} />],['Registered',dateTime(account.created_at)],
      ['Approved',dateTime(account.approved_at)],['Approved by',actor(account.approved_by)],
      ['Rejected',dateTime(account.rejected_at)],['Rejected by',actor(account.rejected_by)],['Rejection reason',account.rejection_reason],
    ]} />
    <h3 className="section-label">Email delivery</h3>
    <Load query={delivery}>{(records) => <DataTable rows={records} rowKey={(record) => record.kind} empty="No approval emails have been queued" columns={[
      { key:'kind',label:'Email',render:(record) => ({ request:'Approval request', approved:'Approval notification', rejected:'Rejection notification' })[record.kind] },
      { key:'state',label:'Delivery',render:(record) => <Status value={record.state} /> },
      { key:'attempted_at',label:'Last attempt',render:(record) => dateTime(record.attempted_at) },
      { key:'sent_at',label:'Accepted by mail server',render:(record) => dateTime(record.sent_at) },
    ]} />}</Load>
  </Dialog>;
}

export default function UserManagement() {
  const query = useData(listUsers);
  const { user, reloadProfile } = useAuth();
  const notify = useToast();
  const [search,setSearch] = useState('');
  const [status,setStatus] = useState('');
  const [role,setRole] = useState('');
  const [dialog,setDialog] = useState(null);
  const close = () => setDialog(null);

  async function save(form) {
    const { account, action } = dialog;
    try {
      if (action === 'delete') await removeRegistrationAccount(account.id);
      else await manageRegistration(action,{ id:account.id, reason:form.get('reason'), role:form.get('role') });
    } catch (error) {
      notify(error.message,'error');
      throw error;
    }
    notify(success[action]);
    close();
    query.reload();
    if (account.id === user.id) reloadProfile();
  }

  return <><Header title="User Management" subtitle="Review registrations and manage account access." />
    <Load query={query}>{(users) => {
      const count = (value) => users.filter((account) => account.approval_status === value).length;
      const shown = users.filter((account) => matches(search,account.display_name,account.account_email)
        && (!status || account.approval_status === status) && (!role || roleValue(account) === role));
      return <>
        <div className="stat-grid">
          <StatCard label="Total Users" value={users.length} icon={Users} />
          <StatCard label="Pending Requests" value={count('pending')} icon={Clock} />
          <StatCard label="Approved Users" value={count('approved')} icon={CircleCheck} />
          <StatCard label="Rejected Users" value={count('rejected')} icon={CircleX} tone="red" />
          <StatCard label="Suspended Users" value={count('suspended')} icon={PauseCircle} tone="red" />
        </div>
        <Panel title="Accounts">
          <div className="toolbar">
            <SearchField value={search} onChange={setSearch} placeholder="Search name or email" />
            <Select label="Account status" empty="All statuses" options={statuses} value={status} onChange={(event) => setStatus(event.target.value)} />
            <Select label="Role" empty="All roles" options={roles} value={role} onChange={(event) => setRole(event.target.value)} />
          </div>
          <DataTable rows={shown} empty="No accounts match these filters" columns={[
            { key:'display_name',label:'Full name' },{ key:'account_email',label:'Email' },
            { key:'role',label:'Role',render:roleLabel },
            { key:'created_at',label:'Registered',render:(account) => dateTime(account.created_at) },
            { key:'approval_status',label:'Status',render:(account) => <Status value={account.approval_status} /> },
            { key:'approved_at',label:'Approved',render:(account) => dateTime(account.approved_at) },
            { key:'actions',label:'Actions',render:(account) => {
              const statusActions = {
                pending:['approve','reject','resend'],
                approved:['suspend','role','resend'],
                rejected:['resend'],
                suspended:['reactivate'],
              };
              const actions = ['details',...(statusActions[account.approval_status] ?? [])];
              if (account.id !== user.id) actions.push('delete');
              return <div className="table-actions user-actions">{actions.map((action) =>
                <button type="button" key={action} className="text-button" onClick={() => setDialog({ account,action })}>{actionLabels[action]}</button>
              )}</div>;
            } },
          ]} />
        </Panel>
        {dialog?.action === 'details' && <UserDetails account={dialog.account} users={users} close={close} />}
        {dialog && dialog.action !== 'details' && <FormDialog title={actionLabels[dialog.action]} submit={actionLabels[dialog.action]} onClose={close} onSubmit={save}
          danger={['reject','suspend','delete'].includes(dialog.action)}>
          <p className="full"><strong>{dialog.account.display_name}</strong>{dialog.account.account_email && <> · {dialog.account.account_email}</>}</p>
          {dialog.action === 'reject' && <Field label="Rejection reason (optional)" full><textarea name="reason" maxLength={500} rows={3} /></Field>}
          {dialog.action === 'role' && <Select label="New role" options={roles} name="role" defaultValue={roleValue(dialog.account)} />}
          {dialog.action === 'approve' && <p className="full">The account will be approved as Staff and a notification email will be queued.</p>}
          {dialog.action === 'suspend' && <p className="full">This account will lose access and its existing sessions will be revoked.</p>}
          {dialog.action === 'resend' && <p className="full">{dialog.account.approval_status === 'pending'
            ? 'A new request will be sent to the designated super administrator. Previous approval links will expire immediately.'
            : 'The account decision notification will be sent again.'}</p>}
          {dialog.action === 'delete' && <p className="notice danger-note full">This account will lose access permanently. Its sales, payments, and audit history will be kept.</p>}
        </FormDialog>}
      </>;
    }}</Load>
  </>;
}
