import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Send,
  Plus,
  BarChart3,
  FileText,
  Database,
  X,
  ExternalLink,
  Maximize2,
  Minimize2,
} from 'lucide-react'
import './App.css'

type CitationMetadata = {
  filename: string
  title: string | null
  subtitle: string | null
  publication_date: string | null
  publication_series: string | null
  region: string | null
  asset_classes: string[]
  tickers: string[]
  authors: string[]
  house_view: string | null
  one_line_abstract: string | null
}

type Citation = {
  title: string
  url: string
  metadata?: CitationMetadata
}
type Chunk = { text: string; citations: number[] }
type AskResponse = {
  chunks: Chunk[]
  citations: Citation[]
  sources_used: boolean
}

type Turn = {
  id: string
  user: string
  status: 'sending' | 'done' | 'error'
  response?: AskResponse
  errorText?: string
}

const SUGGESTED_PROMPTS = [
  'What is the latest period average forecast for Gold in 2025 and 2026? How has this changed from the prior forecast?',
  'Summarize the key macro themes from the most recent research note.',
  'List the commodities with the largest upward forecast revisions this quarter.',
  'What are the consensus and house views on Brent crude through 2026?',
]

const COVERAGE_TICKERS: { sym: string; name: string; chg: string; pos: boolean }[] = [
  { sym: 'XAU',   name: 'Gold (spot)',     chg: '+1.4%', pos: true },
  { sym: 'BRENT', name: 'Brent crude',     chg: '-0.6%', pos: false },
  { sym: 'CU',    name: 'LME copper',      chg: '+0.9%', pos: true },
  { sym: 'AGG',   name: 'US IG credit',    chg: '+0.2%', pos: true },
  { sym: 'DXY',   name: 'US dollar index', chg: '-0.3%', pos: false },
]

function uid() {
  return Math.random().toString(36).slice(2, 10)
}

type ViewerState = { citation: Citation; hint: string }

export default function App() {
  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [viewer, setViewer] = useState<ViewerState | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  function openCitation(c: Citation, hint: string) {
    setViewer({ citation: c, hint })
  }
  function closeViewer() {
    setViewer(null)
  }

  // Esc closes the viewer
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setViewer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    threadRef.current?.scrollTo({
      top: threadRef.current.scrollHeight,
      behavior: 'smooth',
    })
  }, [turns])

  async function ask(question: string) {
    const q = question.trim()
    if (!q || busy) return
    const turnId = uid()
    setBusy(true)
    setTurns(prev => [...prev, { id: turnId, user: q, status: 'sending' }])
    setInput('')

    // Build chat history from prior completed turns
    const history: { role: 'user' | 'assistant'; content: string }[] = []
    for (const t of turns) {
      history.push({ role: 'user', content: t.user })
      if (t.response) {
        history.push({
          role: 'assistant',
          content: t.response.chunks.map(c => c.text).join(''),
        })
      }
    }

    try {
      const r = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, history }),
      })
      if (!r.ok) {
        const text = await r.text()
        throw new Error(text || `HTTP ${r.status}`)
      }
      const response: AskResponse = await r.json()
      setTurns(prev =>
        prev.map(t =>
          t.id === turnId ? { ...t, status: 'done', response } : t,
        ),
      )
    } catch (err: any) {
      setTurns(prev =>
        prev.map(t =>
          t.id === turnId
            ? { ...t, status: 'error', errorText: String(err?.message || err) }
            : t,
        ),
      )
    } finally {
      setBusy(false)
      composerRef.current?.focus()
    }
  }

  function newThread() {
    setTurns([])
    setInput('')
    composerRef.current?.focus()
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      ask(input)
    }
  }

  const empty = turns.length === 0

  return (
    <div className={`app ${viewer ? 'app--viewer-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">GM</div>
          <div className="brand-text">
            <h1>Global Markets</h1>
            <p>Research Desk</p>
          </div>
        </div>

        <button className="new-thread" onClick={newThread}>
          <Plus size={14} />
          New research thread
        </button>

        <div className="sidebar-section">
          <h2>Suggested Prompts</h2>
          <div className="suggested">
            {SUGGESTED_PROMPTS.map((p, i) => (
              <button key={i} disabled={busy} onClick={() => ask(p)}>
                {p}
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-section">
          <h2>Coverage Snapshot</h2>
          <div className="coverage">
            {COVERAGE_TICKERS.map(t => (
              <div className="row" key={t.sym}>
                <span>
                  <strong>{t.sym}</strong>{' '}
                  <span style={{ color: 'var(--text-faint)' }}>· {t.name}</span>
                </span>
                <span className={t.pos ? 'pos' : 'neg'}>{t.chg}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="sidebar-footer">
          Powered by Agent Bricks Knowledge Assistant ·{' '}
          <span style={{ color: 'var(--text-dim)' }}>internal use only</span>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <h2>Securities Research Document Insights</h2>
          <div className="meta">
            <span>
              <span className="dot" />
              Live
            </span>
            <span>
              {turns.length} turn{turns.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div className="thread" ref={threadRef}>
          <div className="thread-inner">
            {empty ? <EmptyState onPrompt={ask} /> : null}
            {turns.map(t => (
              <TurnView
                key={t.id}
                turn={t}
                onCite={openCitation}
              />
            ))}
          </div>
        </div>

        <div className="composer">
          <div className="composer-inner">
            <textarea
              ref={composerRef}
              placeholder="Ask a question about a research note, forecast, or commodity outlook…"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              rows={1}
              disabled={busy}
            />
            <button
              className="send-btn"
              onClick={() => ask(input)}
              disabled={busy || !input.trim()}
              aria-label="Send"
            >
              <Send size={16} />
            </button>
          </div>
          <div className="composer-hint">
            Press <kbd>Enter</kbd> to send · <kbd>Shift+Enter</kbd> for newline. Answers are grounded in the indexed research library and cite the underlying note.
          </div>
        </div>
      </main>

      {viewer ? (
        <Viewer
          citation={viewer.citation}
          hint={viewer.hint}
          onClose={closeViewer}
        />
      ) : null}
    </div>
  )
}

function EmptyState({ onPrompt }: { onPrompt: (q: string) => void }) {
  const tiles = useMemo(
    () => [
      {
        label: 'Forecast',
        body: 'What is the latest period average forecast for Gold in 2025 and 2026? How has this changed from the prior forecast?',
        icon: <BarChart3 size={16} />,
      },
      {
        label: 'Summary',
        body: 'Summarize the key risks and themes from the most recent commodity outlook note.',
        icon: <FileText size={16} />,
      },
      {
        label: 'Lookup',
        body: 'Which research notes mention copper supply constraints?',
        icon: <Database size={16} />,
      },
      {
        label: 'Compare',
        body: 'Compare the house view to consensus on Brent crude through year-end 2026.',
        icon: <BarChart3 size={16} />,
      },
    ],
    [],
  )
  return (
    <div className="empty-state">
      <h3>Ask anything across the research library.</h3>
      <p>
        Securities, commodities, FX, credit. Powered by a curated index of internal
        research PDFs. Every answer cites the underlying note so you can verify before
        quoting.
      </p>
      <div className="empty-prompts">
        {tiles.map((t, i) => (
          <button key={i} onClick={() => onPrompt(t.body)}>
            <span className="label">
              <span style={{ verticalAlign: '-2px', marginRight: 6 }}>{t.icon}</span>
              {t.label}
            </span>
            {t.body}
          </button>
        ))}
      </div>
    </div>
  )
}

function TurnView({
  turn,
  onCite,
}: {
  turn: Turn
  onCite: (c: Citation, hint: string) => void
}) {
  const { user, status, response, errorText } = turn
  return (
    <>
      <div className="msg msg-user">
        <div className="bubble">{user}</div>
      </div>
      <div className="msg msg-assistant">
        <div className="role">
          <span className="dot" />
          Knowledge Assistant · Research Desk
        </div>
        <div className="bubble">
          {status === 'sending' ? (
            <div className="loading-row">
              <span /> <span /> <span />
            </div>
          ) : null}

          {status === 'error' ? (
            <div className="error-banner">
              {errorText || 'Something went wrong. Please try again.'}
            </div>
          ) : null}

          {status === 'done' && response ? (
            <AssistantBody response={response} onCite={onCite} />
          ) : null}
        </div>
      </div>
    </>
  )
}

function hintForCitation(response: AskResponse, citationIdx: number): string {
  // Concatenate the prose of every chunk that references this citation. That
  // text is what the model wrote about this source — perfect signal for picking
  // the most relevant cell on the cited PDF page.
  const texts = response.chunks
    .filter(ch => ch.citations.includes(citationIdx))
    .map(ch => ch.text.trim())
    .filter(Boolean)
  if (texts.length > 0) return texts.join(' ')
  // Fallback: full answer text.
  return response.chunks.map(c => c.text).join(' ')
}

function AssistantBody({
  response,
  onCite,
}: {
  response: AskResponse
  onCite: (c: Citation, hint: string) => void
}) {
  // Concatenate chunks into a single markdown string so prose flows naturally.
  // Citation markers go inline as a tiny markdown link with a sentinel href that
  // we intercept in the `a` component override below.
  const combined = useMemo(() => {
    return response.chunks
      .map(chunk => {
        const cites = chunk.citations
          .map(idx => `[${idx + 1}](#cite:${idx})`)
          .join('')
        return chunk.text + cites
      })
      .join('')
  }, [response])

  return (
    <>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a({ href, children, ...rest }) {
            if (typeof href === 'string' && href.startsWith('#cite:')) {
              const idx = parseInt(href.slice('#cite:'.length), 10)
              const c = response.citations[idx]
              if (!c) return <>{children}</>
              return (
                <button
                  className="cite-marker"
                  onClick={() => onCite(c, hintForCitation(response, idx))}
                  title={`Open ${c.title}`}
                  type="button"
                >
                  {children}
                </button>
              )
            }
            return (
              <a href={href} target="_blank" rel="noreferrer" {...rest}>
                {children}
              </a>
            )
          },
        }}
      >
        {combined}
      </ReactMarkdown>

      {response.citations.length > 0 ? (
        <div className="sources">
          <div className="sources-label">Sources</div>
          <ol className="sources-list">
            {response.citations.map((c, i) => (
              <li key={i}>
                <SourceCard
                  citation={c}
                  index={i}
                  onCite={() => onCite(c, hintForCitation(response, i))}
                />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </>
  )
}

const VIEWER_DEFAULT_WIDTH = 820
const VIEWER_MIN_WIDTH = 360

function SourceCard({
  citation,
  index,
  onCite,
}: {
  citation: Citation
  index: number
  onCite: () => void
}) {
  const md = citation.metadata
  const headline = (md?.title || md?.subtitle || citation.title).trim()
  const fallbackToFilename = !md?.title && !md?.subtitle
  const subline = [
    md?.publication_series,
    md?.region,
    md?.publication_date && formatDate(md.publication_date),
  ]
    .filter(Boolean)
    .join(' · ')
  const summary = md?.one_line_abstract || md?.house_view
  const authors = (md?.authors || []).slice(0, 3)
  const moreAuthors = Math.max(0, (md?.authors?.length || 0) - authors.length)

  return (
    <button
      type="button"
      className="source-card"
      onClick={onCite}
      title={`Open ${citation.title}`}
    >
      <span className="source-num">{index + 1}</span>
      <div className="source-body">
        <div className={`source-title ${fallbackToFilename ? 'mono' : ''}`}>
          {headline}
        </div>
        {subline ? <div className="source-subline">{subline}</div> : null}
        {summary ? <div className="source-summary">{summary}</div> : null}
        {(md?.asset_classes?.length || md?.tickers?.length || authors.length) ? (
          <div className="source-meta">
            {(md?.asset_classes || []).map(a => (
              <span className="badge badge-asset" key={`a-${a}`}>{a}</span>
            ))}
            {(md?.tickers || []).slice(0, 4).map(t => (
              <span className="badge badge-ticker" key={`t-${t}`}>{t}</span>
            ))}
            {authors.length ? (
              <span className="byline">
                {authors.join(', ')}
                {moreAuthors ? ` +${moreAuthors} more` : ''}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="source-filename">{citation.title}</div>
      </div>
    </button>
  )
}

function formatDate(iso: string): string {
  // YYYY-MM-DD → "Mar 26, 2025"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

function Viewer({
  citation,
  hint,
  onClose,
}: {
  citation: Citation
  hint: string
  onClose: () => void
}) {
  const src = useMemo(() => buildViewerSrc(citation.url, hint), [citation.url, hint])
  const [expanded, setExpanded] = useState(false)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const draggingRef = useRef(false)

  // While dragging, intercept mouse moves on the document so we keep tracking
  // even if the cursor flies past our handle.
  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!draggingRef.current) return
      const w = Math.max(
        VIEWER_MIN_WIDTH,
        Math.min(window.innerWidth - 80, window.innerWidth - e.clientX),
      )
      setDragWidth(w)
    }
    function onUp() {
      draggingRef.current = false
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  function startDrag(e: React.MouseEvent) {
    e.preventDefault()
    draggingRef.current = true
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    if (expanded) setExpanded(false)
  }

  // Effective width: drag wins if active, else expanded (~95 vw), else default.
  const widthStyle = dragWidth
    ? { width: `${dragWidth}px` }
    : expanded
      ? { width: '95vw' }
      : { width: `${VIEWER_DEFAULT_WIDTH}px` }

  return (
    <>
      <div className="viewer-backdrop" onClick={onClose} />
      <aside
        className="viewer"
        role="dialog"
        aria-label={citation.title}
        style={widthStyle}
      >
        <div
          className="viewer-resize-handle"
          onMouseDown={startDrag}
          title="Drag to resize"
          role="separator"
          aria-orientation="vertical"
        />
        <div className="viewer-header">
          <div className="viewer-title">
            <FileText size={14} />
            <span>{citation.title}</span>
          </div>
          <div className="viewer-actions">
            <button
              className="viewer-btn"
              onClick={() => {
                setDragWidth(null)
                setExpanded(v => !v)
              }}
              title={expanded ? 'Restore' : 'Expand'}
              aria-label={expanded ? 'Restore size' : 'Expand'}
              type="button"
            >
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <a
              className="viewer-btn"
              href={src}
              target="_blank"
              rel="noreferrer"
              title="Open in new tab"
            >
              <ExternalLink size={14} />
            </a>
            <button
              className="viewer-btn"
              onClick={onClose}
              title="Close"
              aria-label="Close"
              type="button"
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <iframe
          className="viewer-frame"
          src={src}
          title={citation.title}
        />
      </aside>
    </>
  )
}

/**
 * Convert a KA citation URL into a same-origin /api/file URL.
 *
 * KA citation URLs look like:
 *   https://workspace.../ajax-api/2.0/fs/files/Volumes/.../foo.pdf#page=1:~:text=ENCODED
 *
 * We parse out:
 *   - volume path
 *   - page number (#page=N)
 *   - text-fragment (the part after `:~:text=`)
 *
 * and forward them as query params so the backend can inject a highlight
 * annotation. The hash `#page=N` is preserved so the browser PDF viewer
 * scrolls to the right page.
 */
function buildViewerSrc(url: string, hint: string): string {
  const hashIdx = url.indexOf('#')
  const baseUrl = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const fragment = hashIdx >= 0 ? url.slice(hashIdx + 1) : ''

  const m = baseUrl.match(/\/(?:ajax-api|api)\/2\.0\/fs\/files(\/Volumes\/[^?]+)/)
  const volumePath = m ? m[1] : baseUrl

  let pageNum = 1
  let highlight = ''
  const pgMatch = fragment.match(/page=(\d+)/)
  if (pgMatch) pageNum = parseInt(pgMatch[1], 10)
  const tfIdx = fragment.indexOf(':~:text=')
  if (tfIdx >= 0) {
    const raw = fragment.slice(tfIdx + ':~:text='.length)
    const decoded = decodeURIComponent(raw)
    // Strip prefix-, / ,-suffix anchor markers if the fragment used that form.
    highlight = decoded
      .replace(/^[^,]*-,/, '')
      .replace(/,-[^,]*$/, '')
      .trim()
  }

  const params = new URLSearchParams({ path: volumePath })
  if (pageNum > 0) params.set('page', String(pageNum))
  if (highlight) params.set('highlight', highlight)
  if (hint) params.set('hint', hint)
  return `/api/file?${params.toString()}#page=${pageNum}`
}
