import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { btn } from './ui';

/**
 * Catches a crash in one page so the rest of the app keeps working.
 * Without it React unmounts everything and leaves a white screen with no way back.
 * `resetKey` is the current path: going to another page clears the error. Something that lies over the
 * page (the command bar) is `over`: when it breaks it goes away, and the page under it stays.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string; over?: boolean }, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: { resetKey: string }, state: { error: Error | null; key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[t-cap] page crashed', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.over) return null;
    return (
      <div className="grid h-full place-items-center p-6" role="alert">
        <div className="max-w-lg space-y-4 bg-sheet p-7 shadow-lift">
          <h1 className="text-[24px] leading-8">This page broke</h1>
          <p className="text-ink-2">Nothing is lost: your chats are in your tools, and your rules are saved. Reload to try again.</p>
          <pre className="max-h-32 overflow-auto bg-well p-3 font-mono text-[13px] whitespace-pre-wrap">{error.message}</pre>
          <div className="flex gap-2">
            <button onClick={() => location.reload()} className={btn('primary')}>
              Reload
            </button>
            <Link to="/" className={btn()}>
              Back to Tasks
            </Link>
          </div>
        </div>
      </div>
    );
  }
}

export function NotFound() {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="space-y-4 bg-sheet p-7 shadow-lift">
        <h1 className="text-[24px] leading-8">There’s no page at this address</h1>
        <Link to="/" className={btn('primary')}>
          Go to Tasks
        </Link>
      </div>
    </div>
  );
}
