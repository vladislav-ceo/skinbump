import type { Metadata, Viewport } from 'next';
import './globals.css';
import './site.css';

export const metadata: Metadata = {
  title: 'SkinBump · Апгрейд предметов Rust',
  description: 'Тестовая платформа апгрейда виртуальных предметов.',
  icons: { icon: [{ url: '/brand/favicon-64.png', sizes: '64x64', type: 'image/png' },
    { url: '/brand/favicon.png', sizes: '512x512', type: 'image/png' }], apple: '/brand/favicon.png' },
};

export const viewport: Viewport = { viewportFit: 'cover', themeColor: '#171819' };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru"><body>{children}</body></html>;
}
