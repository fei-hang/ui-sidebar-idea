/**
 * Read the git-history snapshot the Host publishes.
 *
 * The Host writes `<workspace>/.git/dsh-history.json`; this module reads it back
 * through the `workspaceFiles` Remote, which is the only channel the browser has
 * for file content. A missing file is not an error — it means the workspace is
 * not a repository, or the Host has not collected it yet.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/client'
import type { GitSnapshot } from './GitHistoryPanel.tsx'

/** Where the Host publishes the snapshot, relative to the workspace root. */
export const SNAPSHOT_PATH = '.git/dsh-history.json'

/** The read the loader needs, so it can be exercised against a scripted Remote. */
export interface SnapshotReader {
  /**
   * Read one text file.
   * @param sessionId - Session whose workspace root resolves a relative path.
   * @param path - file path, relative to that root.
   * @param signal - read lifetime.
   * @returns the page, or the Remote failure that replaced it.
   */
  read: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<RemoteResult<{ text: string }>>
}

/**
 * Parse one snapshot, ignoring anything that is not shaped like one.
 * @param text - the file's text.
 * @returns the snapshot, or undefined when the file is not a valid snapshot.
 */
export function parseSnapshot(text: string): GitSnapshot | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const candidate = parsed as Partial<GitSnapshot>
    if (typeof candidate.root !== 'string') return undefined
    if (typeof candidate.head !== 'string') return undefined
    if (!Array.isArray(candidate.commits)) return undefined
    return {
      root: candidate.root,
      head: candidate.head,
      takenAt: typeof candidate.takenAt === 'string' ? candidate.takenAt : '',
      commits: candidate.commits.filter((commit): commit is GitSnapshot['commits'][number] => (
        typeof commit === 'object' && commit !== null
        && typeof (commit as { id?: unknown }).id === 'string'
      )),
    }
  } catch {
    return undefined
  }
}

/**
 * Read the published snapshot for one Session.
 * @param reader - the Remote read to use.
 * @param sessionId - Session whose workspace is being drawn.
 * @param signal - read lifetime.
 * @returns the snapshot, undefined when none is published, or an error message.
 */
export async function loadSnapshot(
  reader: SnapshotReader,
  sessionId: SessionId,
  signal: AbortSignal,
): Promise<{ snapshot?: GitSnapshot; error?: string }> {
  const result = await reader.read(sessionId, SNAPSHOT_PATH, signal)
  if (!result.ok) {
    // A missing file is the ordinary "not collected yet" answer.
    if (result.error.code === 'workspace-file/not-found') return {}
    return { error: '无法读取 Git 历史：' + result.error.message }
  }
  const snapshot = parseSnapshot(result.value.text)
  if (snapshot === undefined) return { error: 'Git 历史快照格式无法识别。' }
  return { snapshot }
}
