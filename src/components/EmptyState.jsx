import { Inbox } from 'lucide-react';
export default function EmptyState({ title = 'No records found', children }) {
  return <div className="empty"><Inbox size={25} /><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}
