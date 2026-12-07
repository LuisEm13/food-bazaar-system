import { translate as t, useLanguage } from '../localization/language';
import { Info } from 'lucide-react';

export default function StatCard({ label, value, icon: Icon, tone = 'gold', detail, help, valueTone }) {
  useLanguage();
  return <article className="stat"><div className={'stat-icon ' + tone}>{Icon && <Icon size={20} />}</div><div>
    {help ? <div className="stat-label"><p>{t(label)}</p><details className="stat-help">
      <summary aria-label={t('About this metric')}><Info size={16} aria-hidden="true" /></summary>
      <div className="stat-help-text">{t(help)}</div>
    </details></div> : <p>{t(label)}</p>}
    <strong className={valueTone ? 'stat-value-' + valueTone : undefined}>{t(value)}</strong>{detail && <small>{t(detail)}</small>}
  </div></article>;
}
