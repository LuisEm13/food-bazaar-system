import { translate as t, useLanguage } from '../localization/language';

export default function StatCard({ label, value, icon: Icon, tone = 'gold', detail }) {
  useLanguage();
  return <article className="stat"><div className={'stat-icon ' + tone}>{Icon && <Icon size={20} />}</div><div><p>{t(label)}</p><strong>{t(value)}</strong>{detail && <small>{t(detail)}</small>}</div></article>;
}
