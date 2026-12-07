/**
 * The git-history body: ask the Host to scan, wait for the index it publishes,
 * then draw every repository it found.
 *
 * The scan runs git in every repository below the workspace, so it finishes long
 * after the request returns. Reading once on a fixed timer therefore showed an
 * empty panel whenever the scan was slower than the timer — which it is on any
 * workspace with more than one repository. The body polls instead, and keeps the
 * newest index it sees so a slow scan still ends with something to draw.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { GitHistoryPanel, type GitSnapshot } from './GitHistoryPanel.tsx'
import { loadIndex, loadSnapshot, type GitRepository, type SnapshotReader } from './snapshot.ts'

/** How long the body waits for the Host's scan before it draws what it has, in milliseconds. */
const SCAN_TIMEOUT = 12000

/** How often the body asks whether the scan has published a newer index, in milliseconds. */
const POLL_INTERVAL = 400

/** One repository, with the snapshot that was read for it. */
export interface LoadedRepository {
  /** What the index says about it. */
  readonly repo: GitRepository
  /** Its history, or undefined when the snapshot could not be read. */
  readonly snapshot: GitSnapshot | undefined
}

/** What the body is given by the module that owns the Remote. */
export interface GitHistoryBodyProps {
  /** Session whose workspace is drawn, or undefined while none is open. */
  readonly sessionId: SessionId | undefined
  /** The Remote read to use. */
  readonly reader: SnapshotReader
  /** Request a fresh scan from the Host; the scan itself runs there. */
  readonly refresh: (sessionId: SessionId) => Promise<void> | void
}

/**
 * Wait until it is time to look again.
 * @param ms - how long to wait.
 * @param signal - aborts the wait.
 * @returns nothing.
 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) {
      done()
      return
    }
    const timer = window.setTimeout(done, ms)
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer)
      done()
    }, { once: true })
  })
}

/**
 * Draw the git-history body.
 * @param props - the Session, its Remote reader, and the Host scan request.
 * @returns the panel, or the state that replaces it.
 */
export function GitHistoryBody({ sessionId, reader, refresh }: GitHistoryBodyProps): ReactNode {
  const [repos, setRepos] = useState<readonly LoadedRepository[]>([])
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
    // The index the previous scan published stays readable while the new one
    // runs, so it is kept as the fallback answer rather than cleared here.
    const startedAt = new Date().toISOString()

    void (async () => {
      // Ask the Host to scan and wait for it to finish: the route answers with
      // the index it just wrote, so the poll below normally succeeds at once.
      try {
        await refresh(sessionId)
      } catch {
        // A failed request is not fatal; the poll still reads whatever the
        // previous scan left behind.
      }
      /** The newest index seen so far, whether or not this request produced it. */
      let latest: { takenAt: string; repos: readonly GitRepository[] } | undefined
      const deadline = Date.now() + SCAN_TIMEOUT
      let first = true
      while (Date.now() < deadline) {
        // The scan was just awaited, so the first look normally succeeds; only
        // the retries wait between attempts.
        if (!first) {
          await sleep(POLL_INTERVAL, abort.signal)
          if (abort.signal.aborted) return
        }
        first = false
        const read = await loadIndex(reader, sessionId, abort.signal)
        if (abort.signal.aborted) return
        if (read.error !== undefined) {
          setError(read.error)
          setRepos([])
          setLoading(false)
          return
        }
        const index = read.index
        if (index === undefined) continue
        latest = index
        // A scan stamps the index when it finishes, so anything stamped before
        // this request is the previous scan's answer and the poll keeps waiting.
        if (index.takenAt >= startedAt) break
      }
      if (abort.signal.aborted) return
      // No index at all means the Host never published one: the scan failed, or
      // the workspace is not writable. That is a failure, not an empty workspace.
      if (latest === undefined) {
        setError('扫描超时：没有读到 Git 索引。工作区可能不可写，或 Host 端扫描失败。')
        setRepos([])
        setLoading(false)
        return
      }
      const listed = latest.repos
      const loaded = await Promise.all(listed.map(async (repo): Promise<LoadedRepository> => {
        const read = await loadSnapshot(reader, sessionId, repo.file, abort.signal)
        return { repo, snapshot: read.snapshot }
      }))
      if (abort.signal.aborted) return
      setRepos(loaded)
      setLoading(false)
    })().catch((reason: unknown) => {
      if (abort.signal.aborted) return
      setError(reason instanceof Error ? reason.message : String(reason))
      setLoading(false)
    })

    return () => { abort.abort() }
  }, [sessionId, reader, refresh, attempt])

  return <GitHistoryPanel repos={repos} loading={loading} error={error} onRefresh={reload} />
}
