import { ContextMenuHost, DialogHost, Spinner, ToastHost } from '@/ui';
import { appStore } from './app-store.ts';
import { embed } from './embed.ts';
import { ErrorBoundary } from './error-boundary.tsx';
import { region } from './registry.ts';
import { EditorShell } from './shell.tsx';

export function App() {
  const view = appStore((s) => s.view);
  const Home = region('home'), Arena = region('arena');
  return (
    <div style={{ height: '100%' }} onContextMenu={(e) => { if (!(e.target as HTMLElement).matches('input, textarea, [contenteditable=true]')) e.preventDefault(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      {view === 'home' && embed && <div className="ui-empty">这份草稿没有打开</div>}
      {view === 'home' && !embed && <ErrorBoundary name="首页"><Home /></ErrorBoundary>}
      {view === 'editor' && <EditorShell />}
      {view === 'arena' && <ErrorBoundary name="评测"><Arena /></ErrorBoundary>}
      {view === 'loading' && <div className="ui-empty"><Spinner /></div>}
      <ContextMenuHost /><DialogHost /><ToastHost />
    </div>
  );
}
