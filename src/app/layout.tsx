import type { Metadata } from 'next';
import InitColorSchemeScript from '@mui/material/InitColorSchemeScript';
import type { ReactNode } from 'react';
import '../index.css';

export const metadata: Metadata = {
  title: 'pcap-reader',
  description: 'tcpdump / Wireshark 抓包信令数据分析及可视化工具',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body>
        <InitColorSchemeScript defaultMode="dark" />
        <div id="root">{children}</div>
      </body>
    </html>
  );
}
