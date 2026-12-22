import { AlertTriangle, Check, Copy, Home, RefreshCw } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  fallback?: ReactNode
  /** The route: when it changes (a link, Back, Forward), the page that failed is left behind and the app renders again. */
  resetKey?: string
}

interface State {
  hasError: boolean
  error: Error | null
  stack: string | null
  copied: boolean
}

/** A lazily loaded file of an older build that the server no longer has (the site was updated while this tab was open). */
export function isStaleChunkError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e ?? '')
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i.test(m)
}

const RELOAD_KEY = 'veiled_stale_reload_at'

/** Reloads once for a stale build (not again within a minute, so a real outage cannot loop). True when it reloads. */
export function reloadForStaleBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0)
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    return false
  }
  window.location.reload()
  return true
}

/** What a report needs, and nothing about the wallet: the message, the top of the stack and the page. */
export function errorDetails(error: Error | null, stack: string | null, path: string): string {
  const top = (error?.stack ?? '').split('\n').slice(0, 6).join('\n')
  const comp = (stack ?? '').trim().split('\n').slice(0, 6).map((l) => l.trim()).join('\n')
  return [`${error?.name ?? 'Error'}: ${error?.message ?? 'unknown'}`, `page: ${path}`, top && `stack:\n${top}`, comp && `components:\n${comp}`].filter(Boolean).join('\n')
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null, stack: null, copied: false }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary] Caught:', error, info)
    this.setState({ stack: info.componentStack ?? null })
    if (isStaleChunkError(error)) reloadForStaleBuild()
  }

  componentDidUpdate(prev: Props) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) this.handleReset()
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, stack: null, copied: false })
  }

  handleCopy = async () => {
    const text = errorDetails(this.state.error, this.state.stack, window.location.pathname)
    try {
      await navigator.clipboard.writeText(text)
      this.setState({ copied: true })
    } catch {
      /* the details stay visible to copy by hand */
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children
    if (this.props.fallback) return this.props.fallback
    const stale = isStaleChunkError(this.state.error)

    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-950 p-4" role="alert">
        <div className="glass-card w-full max-w-md p-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-no-500/10">
            <AlertTriangle className="h-8 w-8 text-no-400" />
          </div>
          <h2 className="mb-2 text-xl font-bold text-white">{stale ? 'The site was updated' : 'Something went wrong'}</h2>
          <p className="mb-4 text-sm text-muted">
            {stale
              ? 'This tab still runs the previous version. Reload the page to continue. Nothing you hold is affected.'
              : 'This page hit an error. Nothing you hold is affected: your orders and shares are on chain, not in this page. Go back, reload, or copy the details for us.'}
          </p>
          {this.state.error && (
            <details className="mb-4 text-left" data-testid="error-details">
              <summary className="cursor-pointer text-xs text-muted hover:text-white">Error details</summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-800/50 p-3 text-xs text-no-400/80">{this.state.error.message}</pre>
              <button type="button" onClick={this.handleCopy} className="mt-2 inline-flex items-center gap-1.5 text-xs text-brand-400 hover:text-brand-300">
                {this.state.copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {this.state.copied ? 'Details copied' : 'Copy details'}
              </button>
            </details>
          )}
          <div className="flex gap-3">
            <button onClick={() => window.location.reload()} className="btn-secondary flex flex-1 items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4" />
              Reload page
            </button>
            <a href="/markets" className="btn-primary flex flex-1 items-center justify-center gap-2">
              <Home className="h-4 w-4" />
              Markets
            </a>
          </div>
        </div>
      </div>
    )
  }
}
