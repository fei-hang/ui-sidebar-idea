/**
 * The git-history body: load the published snapshot, then draw it.
 *
 * The Host collects the history; this component only asks for it and holds the
 * three states the panel can be in — loading, loaded, and unable to read.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { GitHistoryPanel, type GitSnapshot } from './GitHistoryPanel.tsx'
import { loadSnapshot, type SnapshotReader } from './snapshot.ts'

/** What the body is given by the module that owns the Remote. */
export interface GitHistoryBodyProps {
  /** Session whose workspace is drawn, or undefined while none is open. */
  readonly sessionId: SessionId | undefined
  /** The Remote read to use. */
  readonly reader: SnapshotReader
  /** Request a fresh collection from the Host. */
  readonly refresh: (sessionId: SessionId) => void
}

/**
 * Draw the git-history body.
 * @param props - the Session, its Remote reader, and the Host refresh request.
 * @returns the panel, or the state that replaces it.
 */
export function GitHistoryBody({ sessionId, reader, refresh }: GitHistoryBodyProps): ReactNode {
  const [snapshot, setSnapshot] = useState<GitSnapshot | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    if (sessionId === undefined) {
      setLoading(false)
      setSnapshot(undefined)
      setError(undefined)
      return undefined
    }
    const abort = new AbortController()
    setLoading(true)
    setError(undefined)
    // Ask the Host to collect first, then read whatever it published. The ask
    // is fire-and-forget: an uncollected workspace simply has no file to read.
    refresh(sessionId)
    const timer = window.setTimeout(() => {
      void loadSnapshot(reader, sessionId, abort.signal).then((result) => {
        if (abort.signal.aborted) return
        setSnapshot(result.snapshot)
        setError(result.error)
        setLoading(false)
      }).catch((reason: unknown) => {
        if (abort.signal.aborted) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      })
    }, 300)
    return () => {
      window.clearTimeout(timer)
      abort.abort()
    }
  }, [sessionId, reader, refresh, attempt])

  return <GitHistoryPanel snapshot={snapshot} loading={loading} error={error} onRefresh={reload} />
}
