import { useDraftState } from '../hooks/useDraft';
import { translate as t, useLanguage } from '../localization/language';
import { purchaseFundingLabel, purchaseFundingSources } from '../services/inventoryService';
import { dateTime } from '../utils/formatDate';
import { money } from '../utils/formatCurrency';
import { AdvanceDetails } from './AdvanceFields';
import { Select } from './Ui';

export default function PurchaseFundingFields({ batches }) {
  useLanguage();
  const [batchId,setBatchId] = useDraftState('funding-batch',batches[0].id);
  const batch = batches.find((item) => item.id === batchId) ?? batches[0];
  const [draft,setDraft] = useDraftState('funding-correction',null);
  const funding = draft?.batchId === batch.id ? draft.source : batch.expense.funding_source ?? '';
  return <>
    {batches.length > 1 ? <Select label="Purchase batch" aria-label={t('Purchase batch')} data-draft-managed name="funding_batch" value={batch.id}
      onChange={(event) => { setBatchId(event.target.value); setDraft(null); }}
      options={batches.map((item) => [item.id,`${dateTime(item.created_at)} · ${money(Number(item.purchase_cost) + Number(item.production_cost))} · ${t(purchaseFundingLabel(item))}`])} /> :
      <input type="hidden" data-draft-managed name="funding_batch" value={batch.id} />}
    <Select label="Funding source" aria-label={t('Funding source')} data-draft-managed name="recorded_funding_source" value={funding}
      onChange={(event) => setDraft({batchId:batch.id,source:event.target.value})}
      empty={batch.expense.funding_source ? undefined : 'Bazaar Funds'}
      translateOptions options={batch.expense.event_id ? purchaseFundingSources : purchaseFundingSources.slice(0,2)} />
    {funding === 'personal' && <AdvanceDetails key={batch.id} record={batch.expense} productAdvance />}
  </>;
}
