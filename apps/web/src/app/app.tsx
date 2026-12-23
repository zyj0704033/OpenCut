import { ContextMenuHost, DialogHost, Spinner, ToastHost } from '@/ui';
import { appStore } from './app-store.ts';
import { ErrorBoundary } from './error-boundary.tsx';
import { region } from './registry.ts';
import { EditorShell } from './shell.tsx';

export function App() {
  const view = appStore((s) => s.view);
  const Home = region('home');
  return (
    <div style={{ height: '100%' }} onContextMenu={(e) => { if (!(e.target as HTMLElement).matches('input, textarea, [contenteditable=true]')) e.preventDefault(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      {view === 'home' && <ErrorBoundary name="首页"><Home /></ErrorBoundary>}
      {view === 'editor' && <EditorShell />}
      {view === 'loading' && <div className="ui-empty"><Spinner /></div>}
      <ContextMenuHost /><DialogHost /><ToastHost />
    </div>
  );
}
