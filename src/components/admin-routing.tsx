'use client';

import { createContext, useContext, type ComponentProps } from 'react';
import Link from 'next/link';

export const AdminRouting = createContext({ base: '/admin', api: '/api/admin', assets: '' });
export const useAdminRouting = () => useContext(AdminRouting);

export function AdminLink({ href, ...props }: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const { base } = useAdminRouting();
  return <Link href={href === '/admin' || href.startsWith('/admin/') ? base + href.slice('/admin'.length) : href} {...props} />;
}
