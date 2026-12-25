import type { Metadata, Viewport } from 'next';
import { Noto_Sans_TC, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';

const notoSansTc = Noto_Sans_TC({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-noto-sans-tc',
  display: 'swap',
});

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-plus-jakarta',
  display: 'swap',
});

export const metadata: Metadata = {
  title: '微台灣手語｜手語轉文字、即時語音發聲',
  description:
    '跨裝置微台灣手語即時溝通平台：瀏覽器端 0 Token 骨架與臉部表情辨識，支援台灣手語、英文與數字自動組字、即時組句語音發聲與社群詞庫維護。',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0F6B5E',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-Hant-TW" className={`${notoSansTc.variable} ${plusJakarta.variable}`}>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
