import { translate } from '../localization/language';

function cell(value) {
  if (typeof value === 'number') return String(value);
  const content = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  const first = [...content].find((char) => char > ' ' && char.trim());
  const safe = (first && '=+@-'.includes(first)) || /^[\t\r\n]/.test(content) ? "'" + content : content;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function download(name, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
export function csv(name, rows, columns) {
  const headings = columns || Object.keys(rows[0] || {}).map((key) => [key, key]);
  const lines = [headings.map(([, label]) => cell(columns ? translate(label) : label)).join(','), ...rows.map((row) => headings.map(([key]) => cell(typeof key === 'function' ? key(row) : row[key])).join(','))];
  download(name + '.csv', '\uFEFF' + lines.join('\r\n'));
}
