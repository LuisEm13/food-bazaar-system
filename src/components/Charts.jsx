import { translate as t, useLanguage } from '../localization/language';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import EmptyState from './EmptyState';
import { money, number } from '../utils/formatCurrency';

const palette = ['#AD1014','#F5BB0C','#A12D2D','#d57941','#88604d','#c68a1d','#79585a'];
const axis = { fontSize:12, fill:'#74645b' };
export function SeriesChart({ data, series, type = 'bar', currency = true, nameKey = 'label', height = 255 }) {
  useLanguage();
  if (!data.length) return <EmptyState title={t("No data for this period")} />;
  const format = currency ? money : number;
  const Chart = type === 'area' ? AreaChart : BarChart;
  const Plot = type === 'area' ? Area : Bar;
  return <div className="chart" role="group" aria-label={series.map((item) => t(item.name)).join(', ') + t(" chart")} style={{ height }}>
    <ResponsiveContainer width="100%" height="100%" minWidth={1} minHeight={1}>
      <Chart data={data} margin={{ top:10, right:12, bottom:0, left:4 }} accessibilityLayer>
        <CartesianGrid stroke="#f0e8df" vertical={false} strokeDasharray="4 4" /><XAxis dataKey={nameKey} tick={axis} axisLine={false} tickLine={false} minTickGap={12} /><YAxis allowDecimals={currency} width={64} tick={axis} tickLine={false} axisLine={false} tickFormatter={(value) => currency ? '₱' + Intl.NumberFormat('en-PH',{ notation:'compact' }).format(value) : value} />
        <Tooltip formatter={format} contentStyle={{ border:'1px solid #eadfd5',borderRadius:10 }} />{series.length > 1 && <Legend />}
        {series.map((item,i) => <Plot key={item.key} type="monotone" name={t(item.name)} dataKey={item.key} fill={item.color || palette[i % palette.length]} stroke={type === 'area' ? item.color || palette[i % palette.length] : 'none'} strokeWidth={2} fillOpacity={type === 'area' ? 0.15 : 1} radius={[5,5,0,0]} isAnimationActive={false} />)}
      </Chart>
    </ResponsiveContainer>
  </div>;
}
export function Breakdown({ data, currency = false }) {
  useLanguage();
  const slices = data.filter((item) => item.value > 0);
  const format = currency ? money : number;
  if (!slices.length) return <EmptyState title={t("No data for this period")} />;
  return <div className="breakdown"><div className="donut" role="group" aria-label={t("Breakdown chart")}>
    <ResponsiveContainer width="100%" height="100%" minWidth={1} minHeight={1}><PieChart accessibilityLayer>
      <Pie data={slices} dataKey="value" nameKey="name" innerRadius={42} outerRadius={64} paddingAngle={3} stroke="none" isAnimationActive={false}>{slices.map((item,i) => <Cell key={item.name} fill={item.color || palette[i % palette.length]} />)}</Pie><Tooltip formatter={format} />
    </PieChart></ResponsiveContainer>
  </div><ul className="chart-legend">{slices.map((item,i) => <li key={item.name}><i style={{ background:item.color || palette[i % palette.length] }} /><span>{item.name}</span><strong>{format(item.value)}</strong></li>)}</ul></div>;
}
