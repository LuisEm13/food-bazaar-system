import { Inbox } from 'lucide-react';
import { translate as t, useLanguage } from '../localization/language';
export default function EmptyState({ title = 'No records found', children }) {
  useLanguage();
  return <div className="empty"><Inbox size={25} /><strong>{t(title)}</strong>{children && <p>{t(children)}</p>}</div>;
}
