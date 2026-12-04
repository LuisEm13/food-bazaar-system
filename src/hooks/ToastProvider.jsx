import { translate as t, translateError, useLanguage } from '../localization/language';
import { useState } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { ToastContext } from './useToast';

export default function ToastProvider({ children }) {
  useLanguage();
  const [items, setItems] = useState([]);
  const dismiss = (id) => setItems((current) => current.filter((item) => item.id !== id));
  function notify(message, type = 'success') {
    const id = crypto.randomUUID();
    setItems((old) => [...old.slice(-3), { id, message, type }]);
    setTimeout(() => dismiss(id), 5500);
  }
  return <ToastContext.Provider value={notify}>{children}<div className="toasts" aria-live="polite">{items.map((item) => <div key={item.id} className={'toast ' + item.type}>{item.type === 'error' ? <CircleAlert size={20} /> : <CircleCheck size={20} />}<span>{item.type === 'error' ? translateError(item.message) : t(item.message)}</span><button className="icon-button" aria-label={t("Dismiss message")} onClick={() => dismiss(item.id)}><X size={15} /></button></div>)}</div></ToastContext.Provider>;
}
