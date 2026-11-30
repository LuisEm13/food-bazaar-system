export default function LoadingSpinner({ label = 'Loading records' }) {
  return <div role="status" aria-label={label} className="skeleton-grid"><span /><span /><span /><span /></div>;
}
