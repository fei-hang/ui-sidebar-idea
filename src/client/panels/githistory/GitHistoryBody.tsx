/**
 * The git-history body: ask the Host to scan, then draw what it answered with.
 *
 * The scan runs git in every repository below the workspace, so the request
 * takes a moment to answer. That is the whole wait: the reply already carries
 * the history, so there is no second read to poll for and no cache on disk to
 * go stale between one panel opening and the next.
 *
 * The two branch routes are separate from the scan on purpose. Drawing another
 * branch is a read of one repository, and checking one out is the only thing
 * here that changes the working tree, so they are handed to the panel rather
 * than merged into the scan.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { GitHistoryPanel, type GitAction, type GitActionResult, type GitSnapshot } from './GitHistoryPanel.tsx'
import type { GitIndex, GitRepository } from './snapshot.ts'

/** What the body is given by the module that owns the Host routes. */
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
  /**
   * Read one branch's history without checking it out.
   * @param sessionId - the Session whose workspace holds the repository.
   * @param repo - repository path relative to the workspace.
   * @param rev - branch to read.
   * @returns that branch's snapshot.
   */
  readonly loadBranch: (sessionId: SessionId, repo: string, rev: string) => Promise<GitSnapshot>
  /**
   * Run one branch operation in a repository.
   * @param sessionId - the Session whose workspace holds the repository.
   * @param repo - repository path relative to the workspace.
   * @param action - the operation to run.
   * @param branch - branch to act on, or the new branch's name.
   * @param base - branch a new branch starts from; the checked-out one when omitted.
   * @returns whether it worked, with the line to show.
   */
  readonly runAction: (
    sessionId: SessionId, repo: string, action: GitAction, branch: string, base?: string,
  ) => Promise<GitActionResult>
}

/**
 * Draw the git-history body.
 * @param props - the Session and the Host routes to call.
 * @returns the panel, or the state that replaces it.
 */
export function GitHistoryBody({ sessionId, scan, loadBranch, runAction }: GitHistoryBodyProps): ReactNode {
  const [index, setIndex] = useState<GitIndex | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])

  useEffect(() => {
    if (sessionId === undefined) {
      setLoading(false)
      setIndex(undefined)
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
      const next = await scan(sessionId, attempt > 0)
      if (abort.signal.aborted) return
      setIndex(next)
      setLoading(false)
    })().catch((reason: unknown) => {
      if (abort.signal.aborted) return
      setError(reason instanceof Error ? reason.message : String(reason))
      setIndex(undefined)
      setLoading(false)
    })

    return () => { abort.abort() }
  }, [sessionId, scan, attempt])

  const repos: readonly GitRepository[] = index?.repos ?? []
  return (
    <GitHistoryPanel
      repos={repos}
      loading={loading}
      error={error}
      onRefresh={reload}
      loadBranch={(repo, rev) => loadBranch(sessionId as SessionId, repo, rev)}
      runAction={(repo, action, branch, base) => runAction(sessionId as SessionId, repo, action, branch, base)}
    />
  )
}
