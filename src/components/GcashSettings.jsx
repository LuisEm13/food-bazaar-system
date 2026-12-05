import { useState } from 'react';
import { translate as t, translateError, useLanguage } from '../localization/language';
import { useData } from '../hooks/useData';
import { useToast } from '../hooks/useToast';
import { getPaymentSettings, paymentImage, savePaymentSettings } from '../services/gcashService';
import { Details, Field, FormDialog, Load, Panel } from './Ui';

export default function GcashSettings() {
  useLanguage();
  const query=useData(getPaymentSettings,'');
  const [editing,setEditing]=useState(false);
  const [image,setImage]=useState(null);
  const [error,setError]=useState('');
  const notify=useToast();
  return <Load query={query}>{(settings) => <Panel title={t('Payment Settings')} action={
    <button className="button primary" onClick={() => setEditing(true)}>{t('Edit')}</button>
  }>
    <Details entries={[
      ['Online payment submission',t(settings.enabled?'Enabled':'Disabled')],['GCash account name',settings.account_name || '—'],
      ['Payment email notifications',t(settings.email_enabled?'Enabled':'Disabled')],
      ['Notification recipient',settings.recipient || '—'],
    ]} />
    {settings.email_enabled && !settings.recipient && <p className="notice">{t('Configure payment notification email in Payment Settings.')}</p>}
    {settings.qr_path && <div>
      <button className="button secondary" onClick={async () => {
        setError('');
        try { setImage((await paymentImage('admin-qr')).url); }
        catch (problem) { setError(problem.message); }
      }}>{t('Preview QR Code')}</button>
      {image && <img className="payment-proof-preview" src={image} referrerPolicy="no-referrer" alt={t('Official GCash QR code')} />}
      {error && <p className="notice error" role="alert">{translateError(error)}</p>}
    </div>}
    {editing && <FormDialog title={t('Payment Settings')} onClose={() => setEditing(false)} onSubmit={async (form) => {
      const file=form.get('qr');
      const remove=form.has('remove_qr');
      if (file.size && remove) throw new Error('Choose either a replacement QR code or removal.');
      if (form.has('enabled') && !remove && !String(form.get('account')).trim()) throw new Error('Enter the official GCash account name.');
      if (form.has('enabled') && !remove && !file.size && !settings.qr_path) throw new Error('Upload the official GCash QR image first.');
      const qr=file.size ? {qr_path:(await paymentImage('admin-upload-qr',{file})).path} : remove ? {qr_path:null} : {};
      await savePaymentSettings({
        ...qr, account_name:form.get('account'),instructions:form.get('instructions'),recipient:form.get('recipient'),
        enabled:form.has('enabled') && !remove,email_enabled:form.has('email'),
      });
      setEditing(false);
      setImage(null);
      notify('Payment settings saved.');
      query.reload();
    }}>
      <Field label={t('Official GCash QR code')} full><input name="qr" type="file" accept="image/jpeg,image/png,image/webp" /></Field>
      {settings.qr_path && <label className="configuration-choice full"><input name="remove_qr" type="checkbox" />{t('Remove QR code')}</label>}
      <Field label={t('GCash account name')} full><input name="account" defaultValue={settings.account_name} maxLength={160} /></Field>
      <label className="configuration-choice full"><input name="enabled" type="checkbox" defaultChecked={settings.enabled} />{t('Enable online payment submissions')}</label>
      <Field label={t('Payment instructions')} full><textarea name="instructions" maxLength={1500} defaultValue={settings.instructions} /></Field>
      <label className="configuration-choice full"><input name="email" type="checkbox" defaultChecked={settings.email_enabled} />{t('Enable payment email notifications')}</label>
      <Field label={t('Notification recipient')} full><input name="recipient" type="email" maxLength={254} defaultValue={settings.recipient ?? ''} /></Field>
    </FormDialog>}
  </Panel>}</Load>;
}
