/**
 * The git-history body: ask the Host to scan, then draw what it answered with.
 *
 * The scan runs git in every repository below the workspace, so the request
 * takes a moment to answer. That is the whole wait: the reply already carries
 * the history, so there is no second read to poll for and no cache on disk to
 * go stale between one panel opening and the next.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { GitHistoryPanel } from './GitHistoryPanel.tsx'
import type { GitIndex, GitRepository } from './snapshot.ts'

/** What the body is given by the module that owns the Host route. */
export interface GitHistoryBodyProps {
  /** Session whose workspace is drawn, or undefined while none is open. */
  readonly sessionId: SessionId | undefined
  /**
   * Ask the Host to scan a Session's workspace.
   * @param sessionId - the Session whose workspace is scanned.
   * @param force - scan again even when the Host still holds a fresh answer.
   * @returns the repositories found, with their history.
   */
  readonly scan: (sessionId: SessionId, force: boolean) => Promise<GitIndex>
}

/**
 * Draw the git-history body.
 * @param props - the Session and the Host scan to call.
 * @returns the panel, or the state that replaces it.
 */
export function GitHistoryBody({ sessionId, scan }: GitHistoryBodyProps): ReactNode {
  const [repos, setRepos] = useState<readonly GitRepository[]>([])
  const [error, setError] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    if (sessionId === undefined) {
      setLoading(false)
      setRepos([])
      setError(undefined)
      return undefined
    }
    const abort = new AbortController()
    setLoading(true)
    setError(undefined)
    // The answer of the previous scan stays on screen while the new one runs,
    // so reopening the panel never flashes an empty graph.
    void (async () => {
      // A retry asks the Host to walk the tree again; opening the panel is
      // happy with the answer it cached a moment ago.
      const index = await scan(sessionId, attempt > 0)
      if (abort.signal.aborted) return
      setRepos(index.repos)
      setLoading(false)
    })().catch((reason: unknown) => {
      if (abort.signal.aborted) return
      setError(reason instanceof Error ? reason.message : String(reason))
      setRepos([])
      setLoading(false)
    })

    return () => { abort.abort() }
  }, [sessionId, scan, attempt])

  return <GitHistoryPanel repos={repos} loading={loading} error={error} onRefresh={reload} />
}
