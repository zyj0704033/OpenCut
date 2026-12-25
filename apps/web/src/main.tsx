import '@/app/embed.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/tokens.css';
import '@/ui/ui.css';
import { App } from '@/app/app.tsx';
import { bootstrap } from '@/app/bootstrap.ts';

const root = createRoot(document.getElementById('root')!);
bootstrap().then(
  () => root.render(<StrictMode><App /></StrictMode>),
  (error: unknown) => {
    console.error(error);
    root.render(<div className="ui-empty" role="alert">启动失败：{error instanceof Error ? error.message : String(error)}<br />请使用最新版 Chrome 打开</div>);
  },
);
