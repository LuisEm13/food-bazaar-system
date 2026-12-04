import { Suspense, useEffect, useRef, useState } from 'react';
import { translate as t } from '../localization/language';
import { lazyPage } from '../utils/lazyPage';
import EmptyState from './EmptyState';
import ErrorBoundary from './ErrorBoundary';

const Series = lazyPage(() => import('./Charts').then(({ SeriesChart }) => ({ default:SeriesChart })));
const BreakdownChart = lazyPage(() => import('./Charts').then(({ Breakdown }) => ({ default:Breakdown })));

function DeferredChart({ component: Chart, defer, height, ...props }) {
  const container = useRef(null);
  const [visible, setVisible] = useState(!defer || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    }, {rootMargin:'160px'});
    observer.observe(container.current);
    return () => observer.disconnect();
  },[visible]);

  return <div ref={container} style={{minHeight:height}}>
    {visible && <ErrorBoundary page><Suspense fallback={<p className="muted" role="status">{t('Loading records')}</p>}>
      <Chart height={height} {...props} />
    </Suspense></ErrorBoundary>}
  </div>;
}

export function SeriesChart({ height = 255, ...props }) {
  if (!props.data.length) return <EmptyState title="No data for this period" />;
  return <DeferredChart component={Series} height={height} {...props} />;
}

export function Breakdown(props) {
  if (!props.data.some((item) => item.value > 0)) return <EmptyState title="No data for this period" />;
  return <DeferredChart component={BreakdownChart} height={150} {...props} />;
}
