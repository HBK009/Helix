import { Component, type ReactNode } from 'react'

// If one page hits a bug, show that on the page instead of blanking the whole Desktop.
export class PageBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="card boundary" role="alert">
        <h3>This page hit a problem.</h3>
        <p>The rest of Helix is fine. You can try the page again or go to another one.</p>
        <pre>{String(this.state.error.message || this.state.error).slice(0, 300)}</pre>
        <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    )
  }
}
