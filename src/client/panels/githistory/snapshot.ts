/**
 * Read the git-history index and snapshots the Host publishes.
 *
 * The Host scans the workspace and writes `<workspace>/.dsh/git-history/index.json`
 * plus one snapshot per repository; this module reads them back through the
 * `workspaceFiles` Remote, which is the only channel the browser has for file
 * content. A missing file is not an error — it means the workspace holds no
 * repository, or the Host has not scanned it yet.
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-files/client'
import type { GitSnapshot } from './GitHistoryPanel.tsx'

/** Where the Host publishes the repository index, relative to the workspace root. */
export const INDEX_PATH = '.dsh/git-history/index.json'

/** One repository the Host found, as the index lists it. */
export interface GitRepository {
  /** Path relative to the workspace root, forward slashes; empty for the root itself. */
  readonly root: string
  /** Directory name, or the workspace directory's own name for the root. */
  readonly name: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** Snapshot file, relative to the workspace root. */
  readonly file: string
}

/** The index the Host published after its scan. */
export interface GitIndex {
  /** Workspace the scan ran in. */
  readonly workspace: string
  /** When the scan finished, ISO 8601. */
  readonly takenAt: string
  /** Repositories found, ordered by their path inside the workspace. */
  readonly repos: readonly GitRepository[]
}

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
 * Parse one index, dropping repositories that carry no usable snapshot path.
 * @param text - the file's text.
 * @returns the index, or undefined when the file is not a valid index.
 */
export function parseIndex(text: string): GitIndex | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const candidate = parsed as Partial<GitIndex>
    if (typeof candidate.workspace !== 'string') return undefined
    if (!Array.isArray(candidate.repos)) return undefined
    const repos = candidate.repos.filter((repo): repo is GitRepository => (
      typeof repo === 'object' && repo !== null
      && typeof (repo as { file?: unknown }).file === 'string'
      && typeof (repo as { root?: unknown }).root === 'string'
    )).map(repo => ({
      root: repo.root,
      name: typeof repo.name === 'string' && repo.name !== '' ? repo.name : repo.root,
      head: typeof repo.head === 'string' ? repo.head : '',
      file: repo.file,
    }))
    return {
      workspace: candidate.workspace,
      takenAt: typeof candidate.takenAt === 'string' ? candidate.takenAt : '',
      repos,
    }
  } catch {
    return undefined
  }
}

/**
 * Read the published index for one Session.
 * @param reader - the Remote read to use.
 * @param sessionId - Session whose workspace was scanned.
 * @param signal - read lifetime.
 * @returns the index, undefined when none is published, or an error message.
 */
export async function loadIndex(
  reader: SnapshotReader,
  sessionId: SessionId,
  signal: AbortSignal,
): Promise<{ index?: GitIndex; error?: string }> {
  const result = await reader.read(sessionId, INDEX_PATH, signal)
  if (!result.ok) {
    // A missing file is the ordinary "not scanned yet" answer.
    if (result.error.code === 'workspace-file/not-found') return {}
    return { error: '无法读取 Git 历史：' + result.error.message }
  }
  const index = parseIndex(result.value.text)
  if (index === undefined) return { error: 'Git 历史索引格式无法识别。' }
  return { index }
}

/**
 * Read one repository's published snapshot.
 * @param reader - the Remote read to use.
 * @param sessionId - Session whose workspace holds the snapshot.
 * @param file - snapshot path, relative to the workspace root.
 * @param signal - read lifetime.
 * @returns the snapshot, undefined when it is not published, or an error message.
 */
export async function loadSnapshot(
  reader: SnapshotReader,
  sessionId: SessionId,
  file: string,
  signal: AbortSignal,
): Promise<{ snapshot?: GitSnapshot; error?: string }> {
  const result = await reader.read(sessionId, file, signal)
  if (!result.ok) {
    if (result.error.code === 'workspace-file/not-found') return {}
    return { error: '无法读取 Git 历史：' + result.error.message }
  }
  const snapshot = parseSnapshot(result.value.text)
  if (snapshot === undefined) return { error: 'Git 历史快照格式无法识别。' }
  return { snapshot }
}
