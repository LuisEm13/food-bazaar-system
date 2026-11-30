export default function StatCard({ label, value, icon: Icon, tone = 'gold', detail }) {
  return <article className="stat"><div className={'stat-icon ' + tone}>{Icon && <Icon size={20} />}</div><div><p>{label}</p><strong>{value}</strong>{detail && <small>{detail}</small>}</div></article>;
}
