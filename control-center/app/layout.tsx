import type { Metadata } from 'next';
import './control.css';

export const metadata: Metadata = {
  title: 'GameLab — Панель контроля данных проектов',
  description: 'Проекты, конверсии и платежи',
  icons: { icon: { url: '/brand/gamelab-favicon.png', type: 'image/png', sizes: '512x512' } },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ru"><body>{children}</body></html>;
}
