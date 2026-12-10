/**
 * Parse the answer the Host sends for one workspace.
 *
 * The Host walks the workspace, runs git in every repository it finds, and
 * replies with the whole history in a single JSON body. Nothing is written to
 * disk, so there is no file to read back and no cache to go stale: the panel
 * either has this scan's answer or an error explaining why it does not.
 */
import type { GitBranch, GitSnapshot } from './GitHistoryPanel.tsx'

/** One repository the scan found, with the history it read. */
export interface GitRepository {
  /** Path relative to the workspace root, forward slashes; empty for the root itself. */
  readonly root: string
  /** Directory name, or the workspace directory's own name for the root. */
  readonly name: string
  /** The repository's history, as the panel draws it. */
  readonly snapshot: GitSnapshot
}

/** The answer one scan produced. */
export interface GitIndex {
  /** Workspace the scan ran in. */
  readonly workspace: string
  /** When the scan finished, ISO 8601. */
  readonly takenAt: string
  /** Repositories found, ordered by their path inside the workspace. */
  readonly repos: readonly GitRepository[]
}

/**
 * Read one non-negative count, rejecting anything else.
 * @param value - the parsed value.
 * @returns the count, or zero when it is not a usable number.
 */
function countOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}

/**
 * Accept one commit, or reject it.
 *
 * A commit without an id cannot be placed in the graph — it would be drawn as a
 * node no edge can reach — so it is dropped rather than half-drawn.
 * @param value - one entry of the commit list, as parsed from JSON.
 * @returns the commit, or undefined when it is not shaped like one.
 */
function parseCommit(value: unknown): GitSnapshot['commits'][number] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const commit = value as Partial<GitSnapshot['commits'][number]>
  if (typeof commit.id !== 'string') return undefined
  return {
    id: commit.id,
    parents: Array.isArray(commit.parents)
      ? commit.parents.filter((parent): parent is string => typeof parent === 'string')
      : [],
    msg: typeof commit.msg === 'string' ? commit.msg : '',
    author: typeof commit.author === 'string' ? commit.author : '',
    date: typeof commit.date === 'string' ? commit.date : '',
    refs: Array.isArray(commit.refs)
      ? commit.refs.filter((ref): ref is string => typeof ref === 'string')
      : [],
  }
}

/**
 * Accept one branch, or reject it.
 *
 * A branch with no name cannot be listed, checked out, or matched against the
 * current one, so it is dropped instead of appearing as a blank row.
 * @param value - one entry of the branch list, as parsed from JSON.
 * @returns the branch, or undefined when it is not shaped like one.
 */
export function parseBranch(value: unknown): GitBranch | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const branch = value as Partial<GitBranch>
  if (typeof branch.name !== 'string' || branch.name === '') return undefined
  return {
    name: branch.name,
    remote: branch.remote === true,
    current: branch.current === true,
    ahead: countOf(branch.ahead),
    behind: countOf(branch.behind),
  }
}

/**
 * Accept one repository's snapshot, or reject it.
 * @param value - the parsed snapshot.
 * @returns the snapshot, or undefined when it carries no usable history.
 */
export function parseSnapshot(value: unknown): GitSnapshot | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const snapshot = value as Partial<GitSnapshot>
  if (typeof snapshot.root !== 'string') return undefined
  if (typeof snapshot.head !== 'string') return undefined
  if (!Array.isArray(snapshot.commits)) return undefined
  const head = snapshot.head
  return {
    root: snapshot.root,
    head,
    // A snapshot taken before the Host reported a revision still draws: the
    // panel falls back to the checked-out branch rather than showing nothing.
    rev: typeof snapshot.rev === 'string' && snapshot.rev !== '' ? snapshot.rev : head,
    branches: Array.isArray(snapshot.branches)
      ? snapshot.branches
        .map(parseBranch)
        .filter((branch): branch is GitBranch => branch !== undefined)
      : [],
    takenAt: typeof snapshot.takenAt === 'string' ? snapshot.takenAt : '',
    commits: snapshot.commits
      .map(parseCommit)
      .filter((commit): commit is GitSnapshot['commits'][number] => commit !== undefined),
  }
}

/**
 * Parse one branch's history out of the body the Host replied with.
 *
 * The branch route answers with the snapshot itself, so the body has to be
 * decoded before it can be checked. `parseSnapshot` takes an already-decoded
 * value; handing it the response text compares a string against the shape and
 * rejects every reply, which is why this wrapper exists rather than a direct
 * call.
 * @param text - the response body.
 * @returns the snapshot, or undefined when the body is not one.
 */
export function parseSnapshotText(text: string): GitSnapshot | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  return parseSnapshot(parsed)
}

/**
 * Parse the body one scan replied with.
 *
 * A repository whose history failed to parse is dropped: the panel lists what
 * it can actually draw, and one unreadable repository does not blank the rest.
 * @param text - the response body.
 * @returns the index, or undefined when the body is not a scan result.
 */
export function parseIndex(text: string): GitIndex | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const candidate = parsed as Partial<GitIndex>
  if (typeof candidate.workspace !== 'string') return undefined
  if (!Array.isArray(candidate.repos)) return undefined
  const repos: GitRepository[] = []
  for (const entry of candidate.repos) {
    if (typeof entry !== 'object' || entry === null) continue
    const repo = entry as Partial<GitRepository>
    if (typeof repo.root !== 'string') continue
    const snapshot = parseSnapshot(repo.snapshot)
    if (snapshot === undefined) continue
    repos.push({
      root: repo.root,
      name: typeof repo.name === 'string' && repo.name !== '' ? repo.name : repo.root,
      snapshot,
    })
  }
  return {
    workspace: candidate.workspace,
    takenAt: typeof candidate.takenAt === 'string' ? candidate.takenAt : '',
    repos,
  }
}
