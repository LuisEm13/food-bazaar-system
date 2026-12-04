import { useEffect, useState } from 'react';
import { Maximize, Minimize } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import { translate as t, useLanguage } from '../localization/language';

const activeElement = () => document.fullscreenElement ?? document.webkitFullscreenElement;
const unavailable = 'Fullscreen is unavailable in this browser or window.';

export default function FullscreenButton() {
  useLanguage();
  const notify = useToast();
  const [fullscreen, setFullscreen] = useState(() => Boolean(activeElement()));
  const root = document.documentElement;
  const standard = typeof root.requestFullscreen === 'function' && typeof document.exitFullscreen === 'function';
  const supported = standard ? document.fullscreenEnabled !== false
    : typeof root.webkitRequestFullscreen === 'function' && typeof document.webkitExitFullscreen === 'function'
      && document.webkitFullscreenEnabled !== false;

  useEffect(() => {
    const sync = () => setFullscreen(Boolean(activeElement()));
    const reportError = () => notify(unavailable,'error');
    document.addEventListener('fullscreenchange',sync);
    document.addEventListener('webkitfullscreenchange',sync);
    if (!standard && supported) document.addEventListener('webkitfullscreenerror',reportError);
    return () => {
      document.removeEventListener('fullscreenchange',sync);
      document.removeEventListener('webkitfullscreenchange',sync);
      document.removeEventListener('webkitfullscreenerror',reportError);
    };
  },[notify,standard,supported]);

  if (!supported) return null;

  async function toggle() {
    try {
      if (activeElement()) {
        if (standard) await document.exitFullscreen();
        else await document.webkitExitFullscreen();
      } else if (standard) {
        await root.requestFullscreen({ navigationUI:'hide' });
      } else {
        await root.webkitRequestFullscreen();
      }
    } catch {
      notify(unavailable,'error');
    }
  }

  const label = t(fullscreen ? 'Exit fullscreen' : 'Enter fullscreen');
  const Icon = fullscreen ? Minimize : Maximize;
  return <button type="button" className="icon-button" aria-label={label} title={label} onClick={toggle}>
    <Icon size={20} aria-hidden="true" />
  </button>;
}
