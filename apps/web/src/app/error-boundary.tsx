import { Component, type ReactNode } from 'react';
import { Button } from '@/ui';

/** 区域级错误隔离：一个面板出错不影响其他区域和草稿 */
export class ErrorBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidCatch(error: Error) { console.error(`[${this.props.name}]`, error); }
  override render() {
    if (!this.state.error) return this.props.children;
    return <div className="ui-empty" role="alert"><div>{this.props.name}出现问题，草稿不受影响</div><Button size="s" onClick={() => this.setState({ error: null })}>重新加载</Button></div>;
  }
}
