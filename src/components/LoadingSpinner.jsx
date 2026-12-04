import { translate as t, useLanguage } from '../localization/language';

export default function LoadingSpinner({ label = 'Loading records' }) {
  useLanguage();
  return <div role="status" aria-label={t(label)} className="skeleton-grid"><span /><span /><span /><span /></div>;
}
