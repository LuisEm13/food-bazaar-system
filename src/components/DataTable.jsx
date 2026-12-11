import { translate as t, useLanguage } from '../localization/language';
import { Fragment, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import EmptyState from './EmptyState';

export default function DataTable({ columns, rows, pageSize = 15, empty = 'No records found', rowKey = (row) => row.id,
  expandedId, renderExpanded, currentPage, onPageChange }) {
  useLanguage();
  const [requestedPage, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(currentPage ?? requestedPage, pages);
  const changePage = onPageChange ?? setPage;
  if (!rows.length) return <EmptyState title={empty} />;
  return <div className="table-card">
    <div className="table-wrap"><table><thead><tr>{columns.map((column) => <th className={column.className} key={column.key} scope="col">{column.renderHeader ? column.renderHeader() : t(column.label)}</th>)}</tr></thead>
      <tbody>{rows.slice((page - 1) * pageSize, page * pageSize).map((row) => <Fragment key={rowKey(row)}>
        <tr>{columns.map((column) => <td className={column.className} key={column.key}>{column.render ? column.render(row) : row[column.key] ?? '—'}</td>)}</tr>
        {renderExpanded && expandedId === rowKey(row) && <tr><td colSpan={columns.length}>{renderExpanded(row)}</td></tr>}
      </Fragment>)}</tbody>
    </table></div>
    {pages > 1 && <div className="pagination"><span>Page {page}{t(" of ")}{pages} · {rows.length}{t(" records")}</span><button className="icon-button" aria-label={t("Previous page")} onClick={() => changePage(page - 1)} disabled={page === 1}><ChevronLeft size={17} /></button><button className="icon-button" aria-label={t("Next page")} onClick={() => changePage(page + 1)} disabled={page === pages}><ChevronRight size={17} /></button></div>}
  </div>;
}
