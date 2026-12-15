/**
 * Parse the working-tree status the Host answers with.
 *
 * The body carries one snapshot per repository the workspace holds: git has
 * already decided which paths are staged and which are only in the working tree,
 * and the two lists never overlap — a path with anything staged is reported
 * there alone. The Client only checks the shape and drops entries it cannot
 * draw. A path without a usable name is dropped rather than shown as a blank
 * row, and an unreadable reply leaves the panel with its error line instead of
 * a half-drawn list.
 */

/** One changed path, as the Host reports it. */
export interface GitStatusChange {
  /** Path relative to the repository root, forward slashes. */
  readonly path: string
  /** Absolute path, used to open the file. */
  readonly absolute: string
  /** Index status letter, empty when the index matches HEAD for this path. */
  readonly index: string
  /** Working-tree status letter, empty when the file matches the index. */
  readonly worktree: string
  /** Whether git has never tracked this path. */
  readonly untracked: boolean
  /** Previous path of a rename or copy, when there is one. */
  readonly orig?: string
}

/** One repository's working-tree state. */
export interface GitStatusSnapshot {
  /** Repository root, as git reports it. */
  readonly repo: string
  /** Directory name of the repository root. */
  readonly repoName: string
  /** Repository path relative to the workspace, forward slashes; empty for the root itself. */
  readonly rel: string
  /** Checked-out branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** Paths whose index entry differs from HEAD. */
  readonly staged: readonly GitStatusChange[]
  /**
   * Paths with no staged change whose working tree differs from the index,
   * plus untracked files.
   */
  readonly unstaged: readonly GitStatusChange[]
  /** When the read finished, ISO 8601. */
  readonly takenAt: string
}

/** The answer one status read produced: one working tree per repository. */
export interface GitStatusReply {
  /** Workspace the read ran in. */
  readonly workspace: string
  /** The repositories found, ordered by their path inside the workspace. */
  readonly repos: readonly GitStatusSnapshot[]
  /** When the read finished, ISO 8601. */
  readonly takenAt: string
}

/**
 * The key one changed path is checked by.
 *
 * A workspace can hold several repositories, and two of them may well contain a
 * path spelled the same way, so the repository is part of the key: without it a
 * check on one repository's file would tick the other's.
 * @param rel - the repository's path inside the workspace; empty for the root.
 * @param path - the path inside that repository.
 * @returns the key the panel keeps its selection under.
 */
export function rowKeyOf(rel: string, path: string): string {
  return `${rel}\u0000${path}`
}

/**
 * Accept one status letter.
 * @param value - the parsed value.
 * @returns the letter, or an empty string when it is not one.
 */
function letterOf(value: unknown): string {
  return typeof value === 'string' && value.length === 1 ? value : ''
}

/**
 * Accept one change, or reject it.
 * @param value - one entry of a change list, as parsed from JSON.
 * @returns the change, or undefined when it is not shaped like one.
 */
function parseChange(value: unknown): GitStatusChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const change = value as Partial<GitStatusChange>
  if (typeof change.path !== 'string' || change.path === '') return undefined
  if (typeof change.absolute !== 'string' || change.absolute === '') return undefined
  return {
    path: change.path,
    absolute: change.absolute,
    index: letterOf(change.index),
    worktree: letterOf(change.worktree),
    untracked: change.untracked === true,
    ...(typeof change.orig === 'string' && change.orig !== '' ? { orig: change.orig } : {}),
  }
}

/**
 * Accept one change list, dropping entries that carry no path.
 * @param value - the parsed list.
 * @returns the changes that can be drawn.
 */
function parseChanges(value: unknown): GitStatusChange[] {
  if (!Array.isArray(value)) return []
  return value
    .map(parseChange)
    .filter((change): change is GitStatusChange => change !== undefined)
}

/**
 * Parse the body the status route replied with.
 * @param text - the response body.
 * @returns the snapshot, or undefined when the body is not one.
 */
export function parseStatus(text: string): GitStatusSnapshot | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const snapshot = parsed as Partial<GitStatusSnapshot>
  if (typeof snapshot.repo !== 'string' || snapshot.repo === '') return undefined
  if (typeof snapshot.head !== 'string') return undefined
  return {
    repo: snapshot.repo,
    repoName: typeof snapshot.repoName === 'string' && snapshot.repoName !== ''
      ? snapshot.repoName
      : snapshot.repo,
    rel: typeof snapshot.rel === 'string' ? snapshot.rel : '',
    head: snapshot.head,
    staged: parseChanges(snapshot.staged),
    unstaged: parseChanges(snapshot.unstaged),
    takenAt: typeof snapshot.takenAt === 'string' ? snapshot.takenAt : '',
  }
}

/**
 * Parse the body the status route replied with.
 *
 * A repository whose snapshot cannot be read is dropped: the panel lists the
 * ones it can draw, and one unreadable repository does not blank the rest.
 * @param text - the response body.
 * @returns the reply, or undefined when the body is not a status answer.
 */
export function parseStatusReply(text: string): GitStatusReply | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const candidate = parsed as Partial<GitStatusReply>
  if (typeof candidate.workspace !== 'string') return undefined
  if (!Array.isArray(candidate.repos)) return undefined
  const repos: GitStatusSnapshot[] = []
  for (const entry of candidate.repos) {
    const snapshot = parseStatus(JSON.stringify(entry))
    if (snapshot !== undefined) repos.push(snapshot)
  }
  return {
    workspace: candidate.workspace,
    repos,
    takenAt: typeof candidate.takenAt === 'string' ? candidate.takenAt : '',
  }
}

/** The answer one commit attempt produced. */
export type GitCommitAnswer =
  | {
    readonly ok: true
    /** Short hash of the commit that was created. */
    readonly commit: string
    /** Whether the push that followed the commit also succeeded. */
    readonly pushed: boolean
    /** Why the push failed, when the commit itself landed. */
    readonly pushError?: string
  }
  | {
    readonly ok: false
    /** The line to put beside the commit input. */
    readonly message: string
  }

/**
 * Parse the body the commit route replied with.
 * @param text - the response body.
 * @returns the answer, or undefined when the body is not one.
 */
export function parseCommitAnswer(text: string): GitCommitAnswer | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const answer = parsed as {
    ok?: unknown
    commit?: unknown
    pushed?: unknown
    pushError?: unknown
    error?: unknown
  }
  if (answer.ok === false) {
    return {
      ok: false,
      message: typeof answer.error === 'string' && answer.error !== '' ? answer.error : 'unknown failure',
    }
  }
  if (answer.ok !== true || typeof answer.commit !== 'string' || answer.commit === '') return undefined
  return {
    ok: true,
    commit: answer.commit,
    pushed: answer.pushed === true,
    ...(typeof answer.pushError === 'string' && answer.pushError !== ''
      ? { pushError: answer.pushError }
      : {}),
  }
}
