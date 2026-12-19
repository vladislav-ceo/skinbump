import type { ReactNode } from 'react';
import Link from 'next/link';

export function Panel({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return <section className="box" id={id}><h2>{title}</h2>{children}</section>;
}

export function Table({ headings, children }: { headings: readonly string[]; children: ReactNode }) {
  return <div className="table-frame"><table><thead><tr>{headings.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
    <tbody>{children}</tbody></table></div>;
}

export function pageNumber(query: URLSearchParams) {
  return Math.max(1, Math.min(1000, Math.floor(Number(query.get('page')) || 1)));
}

export function Pager({ path, query, page, next }: { path: string; query: URLSearchParams; page: number; next: boolean }) {
  if (page <= 1 && !next) return null;
  const href = (value: number) => `${path}?${new URLSearchParams({ ...Object.fromEntries(query), page: String(value) })}`;
  return <nav className="pager" aria-label="Страницы журнала">
    {page > 1 && <Link href={href(page - 1)}>Назад</Link>} <span>Страница {page}</span>
    {next && page < 1000 && <Link href={href(page + 1)}>Дальше</Link>}
  </nav>;
}
