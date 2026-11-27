import { Component, type ReactNode } from 'react';

/** If a page crashes while rendering, show a way back instead of a blank screen. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-ground p-4">
        <section className="clv-card max-w-md gap-3" role="alert">
          <h1 className="text-title text-ink">This page hit a problem</h1>
          <p className="text-[13px] text-ink-muted">Your work is saved on the server. Reload to carry on.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="clv-btn clv-btn-primary" onClick={() => window.location.reload()}>
              Reload
            </button>
            <a href="/" className="clv-btn clv-btn-secondary bg-ground">Go to projects</a>
          </div>
        </section>
      </div>
    );
  }
}
