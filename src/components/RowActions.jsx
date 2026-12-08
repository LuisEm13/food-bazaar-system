import { useEffect, useId, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { translate as t, useLanguage } from '../localization/language';

export default function RowActions({ label, actions }) {
  useLanguage();
  const id = useId();
  const popover = useRef(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const menu = popover.current;
    const close = () => menu.hidePopover();
    const onScroll = (event) => {
      if (!(event.target instanceof Node) || !menu.contains(event.target)) close();
    };
    window.addEventListener('scroll',onScroll,true);
    window.addEventListener('resize',close);
    return () => {
      window.removeEventListener('scroll',onScroll,true);
      window.removeEventListener('resize',close);
    };
  },[open]);

  function position(event) {
    const { right,top,bottom } = event.currentTarget.getBoundingClientRect();
    const above = top - 14;
    const below = window.innerHeight - bottom - 14;
    const openBelow = below >= actions.length * 40 + 12 || below >= above;
    const { style } = popover.current;
    style.setProperty('--action-anchor-right',right + 'px');
    style.top = openBelow ? (bottom + 6) + 'px' : 'auto';
    style.bottom = openBelow ? 'auto' : (window.innerHeight - top + 6) + 'px';
    style.maxHeight = Math.max(0,openBelow ? below : above) + 'px';
  }

  return <>
    <button type="button" className="icon-button" aria-label={label} popoverTarget={id} onClick={position}>
      <Ellipsis size={19} aria-hidden="true" />
    </button>
    <div id={id} ref={popover} className="row-action-menu" popover="auto" onToggle={(event) => setOpen(event.newState === 'open')}>
      {actions.map(({ label, icon:Icon, danger, onSelect }) => (
        <button type="button" key={label} className={danger ? 'row-action-danger' : undefined} onClick={() => {
          popover.current.hidePopover();
          onSelect();
        }}>{Icon ? <span className="row-action-label"><Icon size={16} aria-hidden="true" />{t(label)}</span> : t(label)}</button>
      ))}
    </div>
  </>;
}
