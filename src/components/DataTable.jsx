import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import EmptyState from './EmptyState';

export default function DataTable({ columns, rows, pageSize = 15, empty = 'No records found', rowKey = (row) => row.id }) {
  const [requestedPage, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(requestedPage, pages);
  if (!rows.length) return <EmptyState title={empty} />;
  return <div className="table-card">
    <div className="table-wrap"><table><thead><tr>{columns.map((column) => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{rows.slice((page - 1) * pageSize, page * pageSize).map((row) => <tr key={rowKey(row)}>{columns.map((column) => <td key={column.key}>{column.render ? column.render(row) : row[column.key] ?? '—'}</td>)}</tr>)}</tbody>
    </table></div>
    {pages > 1 && <div className="pagination"><span>Page {page} of {pages} · {rows.length} records</span><button className="icon-button" aria-label="Previous page" onClick={() => setPage(page - 1)} disabled={page === 1}><ChevronLeft size={17} /></button><button className="icon-button" aria-label="Next page" onClick={() => setPage(page + 1)} disabled={page === pages}><ChevronRight size={17} /></button></div>}
  </div>;
}
