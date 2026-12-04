import { translate as t, useLanguage } from '../localization/language';
import { useCallback, useState } from 'react';
import { CircleCheck, CircleX, Clock, PauseCircle, Users } from 'lucide-react';
import { Dialog } from '../components/ConfirmDialog';
import DataTable from '../components/DataTable';
import RowActions from '../components/RowActions';
import StatCard from '../components/StatCard';
import { Details, Field, FormDialog, Header, Load, Panel, SearchField, Select, Status } from '../components/Ui';
import { useAuth } from '../hooks/useAuth';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { listUsers } from '../services/authService';
import { manageRegistration, registrationDelivery, removeRegistrationAccount } from '../services/registrationService';
import { matches } from '../utils/calculations';
import { dateTime } from '../utils/formatDate';

const statuses = [['pending','Pending'],['approved','Approved'],['rejected','Rejected'],['suspended','Suspended'],['deletion_incomplete','Deletion incomplete']];
const roles = [['staff','Staff'],['admin','Administrator'],['super_admin','Super administrator']];
const roleValue = (user) => user.is_super_admin ? 'super_admin' : user.role;
const roleLabel = (user) => t(roles.find(([role]) => role === roleValue(user))?.[1]);
const statusValue = (user) => user.deleted_at ? 'deletion_incomplete' : user.approval_status;
const actionLabels = {
  approve:'Approve Account', reject:'Reject Account', suspend:'Suspend Account', reactivate:'Reactivate Account',
  role:'Change User Role', resend:'Resend Approval Email', details:'View Account Details', delete:'Delete user',
};
const success = {
  approve:'Account approved. The notification email was queued.', reject:'Registration rejected. The notification email was queued.',
  suspend:'Account suspended and sessions revoked.', reactivate:'Account reactivated.', role:'User role updated.',
  resend:'Approval email queued.',
};
const statusActions = {
  pending:['approve','reject','resend'],
  approved:['suspend','role','resend'],
  rejected:['resend'],
  suspended:['reactivate'],
};

function UserActions({ account, self, onAction }) {
  useLanguage();
  const actions = ['details',...(statusActions[statusValue(account)] ?? [])];
  if (account.id !== self && !account.is_super_admin) actions.push('delete');
  return <RowActions label={t("Actions for ") + account.display_name} actions={actions.map((action) => ({
    label:action === 'delete' && account.deleted_at ? 'Finish deletion' : actionLabels[action],
    danger:action === 'delete',
    onSelect:() => onAction({ account,action }),
  }))} />;
}

function UserDetails({ account, users, close }) {
  useLanguage();
  const load = useCallback(() => registrationDelivery(account.id),[account.id]);
  const delivery = useData(load);
  const actor = (id) => users.find((user) => user.id === id)?.display_name ?? id;
  return <Dialog title={t("Account details")} onClose={close} wide>
    <Details entries={[
      ['Full name',account.display_name],['Email',account.account_email],['Role',roleLabel(account)],
      ['Account status',<Status value={statusValue(account)} />],['Registered',dateTime(account.created_at)],
      ['Approved',dateTime(account.approved_at)],['Approved by',actor(account.approved_by)],
      ['Rejected',dateTime(account.rejected_at)],['Rejected by',actor(account.rejected_by)],['Rejection reason',account.rejection_reason],
    ]} />
    <h3 className="section-label">{t("Email delivery")}</h3>
    <Load query={delivery}>{(records) => <DataTable rows={records} rowKey={(record) => record.kind} empty={t("No approval emails have been queued")} columns={[
      { key:'kind',label:'Email',render:(record) => t(({ request:'Approval request', approved:'Approval notification', rejected:'Rejection notification' })[record.kind]) },
      { key:'state',label:'Delivery',render:(record) => <Status value={record.state} /> },
      { key:'attempted_at',label:'Last attempt',render:(record) => dateTime(record.attempted_at) },
      { key:'sent_at',label:'Accepted by mail server',render:(record) => dateTime(record.sent_at) },
    ]} />}</Load>
  </Dialog>;
}

export default function UserManagement() {
  useLanguage();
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
      if (action === 'delete') {
        const deletion = await removeRegistrationAccount(account.id);
        notify(deletion.profile_retained ? 'Account deleted. An anonymized record was kept for history.' : 'Account and profile deleted.');
      } else {
        await manageRegistration(action,{ id:account.id, reason:form.get('reason'), role:form.get('role') });
        notify(success[action]);
      }
    } catch (error) {
      notify(error.message,'error');
      throw error;
    }
    close();
    query.reload();
    if (account.id === user.id) reloadProfile();
  }

  return <><Header title={t("User Management")} subtitle={t("Review registrations and manage account access.")} />
    <Load query={query}>{(users) => {
      const activeAccounts = users.filter((account) => !account.deleted_at);
      const count = (value) => activeAccounts.filter((account) => account.approval_status === value).length;
      const shown = users.filter((account) => matches(search,account.display_name,account.account_email)
        && (!status || statusValue(account) === status) && (!role || roleValue(account) === role));
      return <>
        <div className="stat-grid">
          <StatCard label={t("Total Users")} value={activeAccounts.length} icon={Users} />
          <StatCard label={t("Pending Requests")} value={count('pending')} icon={Clock} />
          <StatCard label={t("Approved Users")} value={count('approved')} icon={CircleCheck} />
          <StatCard label={t("Rejected Users")} value={count('rejected')} icon={CircleX} tone="red" />
          <StatCard label={t("Suspended Users")} value={count('suspended')} icon={PauseCircle} tone="red" />
        </div>
        <Panel title={t("Accounts")}>
          <div className="toolbar">
            <SearchField value={search} onChange={setSearch} placeholder={t("Search name or email")} />
            <Select label={t("Account status")} empty={t("All statuses")} translateOptions options={statuses} value={status} onChange={(event) => setStatus(event.target.value)} />
            <Select label="Role" empty={t("All roles")} translateOptions options={roles} value={role} onChange={(event) => setRole(event.target.value)} />
          </div>
          <DataTable rows={shown} empty={t("No accounts match these filters")} columns={[
            { key:'display_name',label:'Full name' },{ key:'account_email',label:'Email' },
            { key:'role',label:'Role',render:roleLabel },
            { key:'created_at',label:'Registered',render:(account) => dateTime(account.created_at) },
            { key:'approval_status',label:'Status',render:(account) => <Status value={statusValue(account)} /> },
            { key:'actions',label:'Actions',render:(account) => <UserActions account={account} self={user.id} onAction={setDialog} /> },
          ]} />
        </Panel>
        {dialog?.action === 'details' && <UserDetails account={dialog.account} users={users} close={close} />}
        {dialog && dialog.action !== 'details' && <FormDialog title={t(actionLabels[dialog.action])} submit={actionLabels[dialog.action]} onClose={close} onSubmit={save}
          pendingLabel={dialog.action === 'delete' ? t("Deleting…") : undefined}
          danger={['reject','suspend','delete'].includes(dialog.action)}>
          <p className="full"><strong>{dialog.account.display_name}</strong>{dialog.account.account_email && <> · {dialog.account.account_email}</>}</p>
          {dialog.action === 'reject' && <Field label={t("Rejection reason (optional)")} full><textarea name="reason" maxLength={500} rows={3} /></Field>}
          {dialog.action === 'role' && <Select label={t("New role")} translateOptions options={roles} name="role" defaultValue={roleValue(dialog.account)} />}
          {dialog.action === 'approve' && <p className="full">{t("The account will be approved as Staff and a notification email will be queued.")}</p>}
          {dialog.action === 'suspend' && <p className="full">{t("This account will lose access and its existing sessions will be revoked.")}</p>}
          {dialog.action === 'resend' && <p className="full">{dialog.account.approval_status === 'pending'
            ? t("A new request will be sent to the designated super administrator. Previous approval links will expire immediately.")
            : t("The account decision notification will be sent again.")}</p>}
          {dialog.action === 'delete' && <p className="notice danger-note full">{t("This permanently deletes the sign-in account. Sales, payments, and audit history are kept. An anonymized profile is retained only if records still reference it.")}</p>}
        </FormDialog>}
      </>;
    }}</Load>
  </>;
}
