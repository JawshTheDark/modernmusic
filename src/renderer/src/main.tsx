import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Mini } from './components/Mini'
import './styles.css'

// Lets the stylesheet adapt to how each system draws its window buttons.
document.documentElement.classList.add('platform-' + window.api.platform)

class RootBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI render error:', error, info)
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="app gate-layout">
        <div className="gate">
          <h1>Something went wrong in the interface</h1>
          <p className="gate-note">{this.state.error.message}</p>
          <div className="gate-actions">
            <button className="btn primary big" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </div>
      </div>
    )
  }
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <RootBoundary>{location.search === '?mini' ? <Mini /> : <App />}</RootBoundary>
)
