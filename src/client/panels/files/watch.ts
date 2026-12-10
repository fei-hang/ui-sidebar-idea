/* New in this fork: live directory observation for the Idea file tree. */

/**
 * Watch the directories the tree is drawing, so a change on disk reaches the
 * panel without the reader pressing refresh.
 *
 * The Host already owns the watch: the workspace Remote's `changes` stream puts
 * a filesystem watch on one directory and reports an invalidation whenever that
 * directory's metadata changes. Nothing here polls, and no timer reads the disk
 * — the only timer is a short settling window that folds a burst of writes into
 * one relist.
 *
 * Which directories are watched is the panel's business, not this module's: the
 * set is synced to exactly what the tree is showing, so a collapsed directory
 * stops its watch and a large workspace costs one watch per open folder.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** One frame of a directory watch: `ready` once the watch is live, then `change`. */
export interface DirectoryFrame {
  /** `ready` when the Host armed the watch, `change` on an invalidation. */
  readonly kind?: string
}

/**
 * Follow one directory until the signal aborts.
 *
 * Yields one frame per message the Host sends for that directory. A watch the
 * Host refuses ends the iterable quietly: the directory keeps its last listing,
 * and the reader can still refresh by hand.
 */
export type DirectoryFollower = (
  sessionId: SessionId,
  path: string,
  signal: AbortSignal,
) => AsyncIterable<DirectoryFrame>

/** What the watch set needs to run. */
export interface DirectoryWatchSetOptions {
  /** Opens one directory's invalidation stream. */
  readonly follow: DirectoryFollower
  /** Relist one directory, once its burst of changes has settled. */
  readonly onChange: (path: string) => void
  /** How long a burst of changes is folded into one relist, in milliseconds. */
  readonly settleMs?: number
  /** How long to wait before reopening a stream that ended on its own, in milliseconds. */
  readonly reopenMs?: number
}

/** The live set of watched directories for one panel. */
export interface DirectoryWatchSet {
  /**
   * Make the watched directories exactly `paths` for this Session.
   *
   * An unknown Session stops every watch: the tree has no workspace to show,
   * so nothing on disk is worth following.
   * @param sessionId - the Session whose workspace the paths belong to, or undefined to stop.
   * @param paths - directories the tree is currently drawing.
   */
  sync(sessionId: SessionId | undefined, paths: readonly string[]): void
  /** Stop every watch and drop every pending relist. */
  dispose(): void
}

/** How long a burst of writes is folded into one relist, in milliseconds. */
const DEFAULT_SETTLE_MS = 150

/** How long to wait before reopening a stream that ended on its own, in milliseconds. */
const DEFAULT_REOPEN_MS = 2000

/** One watched directory: its stream's cancellation and its settling timer. */
interface Entry {
  readonly controller: AbortController
  timer: ReturnType<typeof setTimeout> | undefined
}

/**
 * Sleep, or return early when the signal aborts.
 * @param ms - how long to wait.
 * @param signal - ends the wait.
 * @returns once the wait is over or the signal fired.
 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

/**
 * Create the watch set for one panel.
 * @param options - the follower, the relist callback, and the two timings.
 * @returns the set the panel syncs against the tree it is drawing.
 */
export function createDirectoryWatchSet(options: DirectoryWatchSetOptions): DirectoryWatchSet {
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS
  const reopenMs = options.reopenMs ?? DEFAULT_REOPEN_MS
  const entries = new Map<string, Entry>()
  let owner: SessionId | undefined
  let disposed = false

  const stop = (path: string, entry: Entry): void => {
    entries.delete(path)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    entry.controller.abort()
  }

  const schedule = (path: string, entry: Entry): void => {
    if (entry.timer !== undefined || disposed) return
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (disposed || entry.controller.signal.aborted) return
      options.onChange(path)
    }, settleMs)
  }

  const run = async (sessionId: SessionId, path: string, entry: Entry): Promise<void> => {
    const { signal } = entry.controller
    let armed = false
    while (!signal.aborted && !disposed) {
      try {
        for await (const frame of options.follow(sessionId, path, signal)) {
          if (signal.aborted || disposed) return
          // The first frame only says the watch is armed; the directory was
          // just listed, so relisting on it would be a read for nothing.
          if (frame.kind === 'ready') {
            armed = true
            continue
          }
          schedule(path, entry)
        }
      } catch {
        // A refused watch is not worth a line in the tree, and retrying it
        // would only repeat the refusal: the directory keeps what it last
        // listed and the reader can still refresh by hand. A stream that had
        // armed and then ended is a dropped carrier, which is worth reopening.
        if (!armed) {
          entries.delete(path)
          return
        }
      }
      if (signal.aborted || disposed) return
      await sleep(reopenMs, signal)
    }
  }

  return {
    sync: (sessionId, paths) => {
      if (disposed) return
      if (sessionId === undefined) {
        for (const [path, entry] of entries) stop(path, entry)
        owner = undefined
        return
      }
      if (owner !== sessionId) {
        for (const [path, entry] of entries) stop(path, entry)
        owner = sessionId
      }
      const wanted = new Set(paths)
      for (const [path, entry] of [...entries]) {
        if (!wanted.has(path)) stop(path, entry)
      }
      for (const path of wanted) {
        if (entries.has(path)) continue
        const entry: Entry = { controller: new AbortController(), timer: undefined }
        entries.set(path, entry)
        void run(sessionId, path, entry)
      }
    },
    dispose: () => {
      disposed = true
      for (const [path, entry] of [...entries]) stop(path, entry)
    },
  }
}
