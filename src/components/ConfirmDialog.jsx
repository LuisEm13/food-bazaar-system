import { translate as t, useLanguage } from '../localization/language';
import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export function Dialog({ title, onClose, children, wide = false, busy = false }) {
  useLanguage();
  const ref = useRef(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={wide ? 'dialog wide' : 'dialog'} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }} aria-labelledby={heading}>
    <div className="dialog-inner"><div className="dialog-head"><h2 id={heading}>{title}</h2><button type="button" className="icon-button" aria-label={t("Close dialog")} onClick={onClose} disabled={busy}><X size={20} /></button></div>{children}</div>
  </dialog>;
}
