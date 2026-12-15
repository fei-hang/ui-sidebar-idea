/**
 * Host half of the rail's Git-status button: read the working tree of every
 * repository a workspace holds, and commit the paths the reader chose.
 *
 * The browser cannot ask git anything, so the read route runs `git status` and
 * answers with two lists — what is already staged in the index, and what is
 * still only in the working tree. The split is a partition: once a path has an
 * index change it is reported as staged and nowhere else, even if the working
 * tree has been edited again on top of the staged version.
 *
 * The commit route is the panel's one write action: it stages the named paths
 * and commits exactly those, leaving every other change where it was, then
 * optionally pushes the branch. It is only reached from the panel's own buttons
 * and carries no cache: nothing is written that the reader did not ask for.
 *
 * Both routes take the Session's workspace directory rather than a repository
 * path, and find the repositories in it the same way the history graph does:
 * `findRepositories` walks the workspace and answers every repository it holds,
 * so a workspace that is a container of projects reports each project's tree
 * instead of only whatever git finds above the workspace. A workspace that is
 * inside a repository without being its root still reports that repository: the
 * walk cannot see it, so `rev-parse --show-toplevel` is asked as a fallback.
 * Every status path is reported against the repository root, which is what
 * `git status` itself does.
 *
 * Node builtins are imported lazily and typed locally, the same way the
 * git-history route does it: this package carries no `@types/node`.
 */
import type { Context } from '@deepseek-ai/cordis'
import { findRepositories, type RepositoryRef } from './git-history.ts'

/** Required Host service: the route carrier. */
export const inject = ['webServer']

/** The route the Client asks for the working tree status on. */
export const STATUS_PATH = '/_sidebar-idea/git-status'

/** The route the Client asks to stage and commit the chosen paths on. */
export const COMMIT_PATH = '/_sidebar-idea/git-status/commit'

/** One changed path, as `git status` reports it. */
export interface GitStatusChange {
  /** Path relative to the repository root, forward slashes. */
  readonly path: string
  /** Absolute path, used to open the file; forward slashes. */
  readonly absolute: string
  /** Index status letter, `''` when the index matches HEAD for this path. */
  readonly index: string
  /** Working-tree status letter, `''` when the file matches the index. */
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
  /**
   * The repository's path relative to the workspace, forward slashes, empty
   * when the workspace itself is the repository root. It is the name the
   * history graph lists the same repository under, so one repository reads the
   * same way in both panels.
   */
  readonly rel: string
  /** Checked-out branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** Paths whose index entry differs from HEAD, sorted by path. */
  readonly staged: readonly GitStatusChange[]
  /**
   * Paths with no staged change whose working tree differs from the index,
   * plus untracked files.
   */
  readonly unstaged: readonly GitStatusChange[]
  /** When the read finished, ISO 8601. */
  readonly takenAt: string
}

/** The answer the status route gives: one working tree per repository. */
export interface GitStatusReply {
  /** Workspace the read ran in. */
  readonly workspace: string
  /** The repositories found, ordered by their path inside the workspace. */
  readonly repos: readonly GitStatusSnapshot[]
  /** When the read finished, ISO 8601. */
  readonly takenAt: string
}

/** One commit as the Client asks for it. */
export interface CommitRequest {
  /** The Session's workspace directory. */
  readonly root: string
  /**
   * The repository to commit in, relative to the workspace, forward slashes;
   * empty for a repository whose root is the workspace itself.
   */
  readonly repo: string
  /** The commit message; blank is refused. */
  readonly message: string
  /** Repository-relative paths to stage and commit together. */
  readonly paths: readonly string[]
  /** Whether to push the branch after the commit lands. */
  readonly push: boolean
}

/** The answer the commit route gives. */
export type CommitOutcome =
  | {
    readonly ok: true
    /** Short hash of the commit that was created. */
    readonly commit: string
    /** Whether `git push` also succeeded. */
    readonly pushed: boolean
    /** Why the push failed, when the commit itself landed. */
    readonly pushError?: string
  }
  | {
    readonly ok: false
    /** One line the panel can show beside the input. */
    readonly error: string
  }

/** How much request body one commit may carry, in bytes. */
const MAX_COMMIT_BODY_BYTES = 1024 * 1024

/** How many repositories are read at once, the same fan-out the scan uses. */
const CONCURRENCY = 4

/** The slice of `node:child_process` this module uses. */
interface ChildProcessModule {
  execFile: (
    file: string,
    args: readonly string[],
    options: { cwd: string; maxBuffer: number; windowsHide: boolean },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => void
}

/** The slice of `node:path` this module uses. */
interface PathModule {
  join: (...parts: string[]) => string
  basename: (path: string) => string
  /** Native separator: `\` on Windows, `/` elsewhere. */
  sep: string
}

/** One finished git command. */
interface GitRun {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

/**
 * Run one git command in a directory, keeping both output streams.
 * @param cwd - directory to run in.
 * @param args - git arguments.
 * @returns the exit state and both streams.
 */
async function runGit(cwd: string, args: readonly string[]): Promise<GitRun> {
  const { execFile } = await import('node:child_process') as unknown as ChildProcessModule
  return new Promise((done) => {
    execFile('git', [...args], { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      done({ ok: error === null, stdout, stderr })
    })
  })
}

/**
 * Run one git command in a directory.
 * @param cwd - directory to run in.
 * @param args - git arguments.
 * @returns stdout, or undefined when the command failed.
 */
async function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  const result = await runGit(cwd, args)
  return result.ok ? result.stdout : undefined
}

/**
 * The last non-empty line of git's error output, which is the one that says
 * what went wrong; the earlier lines are usually hints and progress.
 * @param text - git's stderr.
 * @returns the line to show, or an empty string.
 */
function lastLineOf(text: string): string {
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
  return lines.at(-1) ?? ''
}

/**
 * Accept one repository-relative path from a commit request.
 *
 * The panel only sends paths it just read from `git status`, but the route is a
 * request, not a promise: an absolute path, a drive letter, a backslash or a
 * `..` segment could point git outside the work tree, so each of those is
 * refused before git is asked to stage anything.
 * @param path - the path the request named.
 * @returns the path, or undefined when it is not one repository-relative path.
 */
function commitPathOf(path: string): string | undefined {
  if (path === '' || path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/u.test(path)) return undefined
  const segments = path.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return path
}

/**
 * Accept one workspace-relative repository path from a commit request.
 *
 * It names a directory to run git in, so it is held to the same rule as a
 * committed path: relative, forward slashes, and no segment that could climb
 * out of the workspace.
 * @param repo - the repository path the request named.
 * @returns the path, or undefined when it is not one directory inside the workspace.
 */
function repoPathOf(repo: string): string | undefined {
  if (repo === '') return ''
  return commitPathOf(repo)
}

/**
 * Split one `git status --porcelain=v1 -z` stream into staged and unstaged
 * changes.
 *
 * `-z` makes each record `XY path` with no quoting, so a path may contain
 * spaces, quotes and newlines. A rename or copy carries its previous path as
 * one more NUL-terminated field directly after the new path; that field is
 * consumed here so it is not mistaken for a record of its own.
 *
 * The two lists are a partition, not an overlap: a path that has anything in
 * the index is staged and is not repeated under "unstaged", even when it also
 * has newer working-tree edits. That keeps the staged list a stable record of
 * what a commit would include instead of letting one path drift between the
 * two sections as the reader edits it.
 * @param output - the raw, NUL-separated porcelain output.
 * @returns the staged and unstaged changes, each sorted by path.
 */
export function parsePorcelain(output: string): {
  staged: Omit<GitStatusChange, 'absolute'>[]
  unstaged: Omit<GitStatusChange, 'absolute'>[]
} {
  const staged: Omit<GitStatusChange, 'absolute'>[] = []
  const unstaged: Omit<GitStatusChange, 'absolute'>[] = []
  const fields = output.split('\0')
  for (let index = 0; index < fields.length; index += 1) {
    const record = fields[index]
    if (record === undefined || record.length < 4) continue
    const indexStatus = record[0] ?? ' '
    const worktreeStatus = record[1] ?? ' '
    // The record is `XY path`, so the path starts after the separator exactly
    // at the third character. Git already writes `/` separators here.
    const path = record.slice(3)
    if (path === '') continue
    const renamed = indexStatus === 'R' || indexStatus === 'C'
      || worktreeStatus === 'R' || worktreeStatus === 'C'
    const previous = renamed ? fields[index + 1] : undefined
    if (renamed) index += 1
    const change: Omit<GitStatusChange, 'absolute'> = {
      path,
      index: indexStatus === ' ' || indexStatus === '?' || indexStatus === '!' ? '' : indexStatus,
      worktree: worktreeStatus === ' ' || worktreeStatus === '?' || worktreeStatus === '!' ? '' : worktreeStatus,
      untracked: indexStatus === '?' && worktreeStatus === '?',
      ...(previous === undefined || previous === '' ? {} : { orig: previous }),
    }
    if (change.index !== '') staged.push(change)
    // Staged wins: a path with an index change is not also listed as unstaged,
    // even when its working tree has newer edits on top of the staged version.
    else if (change.untracked || change.worktree !== '') unstaged.push(change)
  }
  const byPath = (left: Omit<GitStatusChange, 'absolute'>, right: Omit<GitStatusChange, 'absolute'>): number => (
    left.path.localeCompare(right.path)
  )
  staged.sort(byPath)
  unstaged.sort(byPath)
  return { staged, unstaged }
}

/**
 * Read one repository's working-tree status.
 * @param dir - the repository's working directory.
 * @param rel - the repository's path inside the workspace, forward slashes.
 * @returns the status, or undefined when the directory is not in a repository.
 */
export async function readStatus(dir: string, rel = ''): Promise<GitStatusSnapshot | undefined> {
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  const repo = top === undefined ? '' : top.trim()
  if (repo === '') return undefined
  const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  const head = branch === undefined || branch === '' || branch === 'HEAD'
    ? (await git(repo, ['rev-parse', '--short', 'HEAD']))?.trim() ?? ''
    : branch
  // `--untracked-files=all` lists the files inside a new directory one by one
  // rather than collapsing the directory into a single entry: a status panel
  // that cannot open the file it names would be of little use. The leading
  // global option keeps status from refreshing git's index on disk: this route
  // is a read, and it leaves the repository byte-for-byte as it found it.
  const output = await git(repo, [
    '--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all',
  ])
  if (output === undefined) return undefined
  const { join, basename, sep } = await import('node:path') as unknown as PathModule
  const { staged, unstaged } = parsePorcelain(output)
  const absolute = (change: Omit<GitStatusChange, 'absolute'>): GitStatusChange => {
    // git's own paths use `/`, but the joined absolute path uses the native
    // separator. Only Windows needs rewriting, and only there may a backslash
    // not be part of a file name.
    const joined = join(repo, ...change.path.split('/'))
    return { ...change, absolute: sep === '\\' ? joined.replaceAll('\\', '/') : joined }
  }
  return {
    repo,
    repoName: basename(repo),
    rel,
    head,
    staged: staged.map(absolute),
    unstaged: unstaged.map(absolute),
    takenAt: new Date().toISOString(),
  }
}

/**
 * Read every repository a workspace holds.
 *
 * The walk is the same one the history graph runs, so the two panels never
 * disagree about what a workspace contains. A workspace inside a repository
 * without being its root has no repository of its own for the walk to find —
 * the walk only looks downwards — so that one case is asked of git directly.
 * @param workspace - the Session's workspace directory.
 * @returns the repositories' working trees, or undefined when the workspace
 *   holds none and is not itself inside one.
 */
export async function readStatuses(workspace: string): Promise<GitStatusReply | undefined> {
  // The walk is asked for the same list the history graph asks for, limit and
  // all, so the two panels can never disagree about what a workspace holds.
  const found = await findRepositories(workspace)
  const refs: RepositoryRef[] = [...found]
  // The walk only looks down. A workspace that sits inside a repository without
  // being its root has no repository of its own for the walk to find, and git is
  // the only one that knows where that repository begins — so it is asked
  // directly. A repository whose root is the workspace is already in the walk.
  if (!refs.some(ref => ref.root === '')) {
    const top = (await git(workspace, ['rev-parse', '--show-toplevel']))?.trim() ?? ''
    if (top !== '') refs.push({ root: '', name: '' })
  }
  if (refs.length === 0) return undefined
  const { join } = await import('node:path') as unknown as PathModule
  const pending = refs.map(ref => (
    { ref, dir: ref.root === '' ? workspace : join(workspace, ...ref.root.split('/')) }
  ))
  const snapshots: GitStatusSnapshot[] = []
  const work = async (): Promise<void> => {
    for (;;) {
      const item = pending.shift()
      if (item === undefined) return
      const snapshot = await readStatus(item.dir, item.ref.root)
      // A directory the walk called a repository can still fail to answer — an
      // empty one has no HEAD to name a branch — and that is one repository less
      // to draw, not a reason to blank the others.
      if (snapshot !== undefined) snapshots.push(snapshot)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, refs.length) }, work))
  if (snapshots.length === 0) return undefined
  // A repository that could not be read is not a tab the panel can offer, so
  // the answer is what survived the read, in the order the walk found it.
  const repos = snapshots.sort((left, right) => left.rel.localeCompare(right.rel))
  return { workspace, repos, takenAt: new Date().toISOString() }
}

/**
 * Stage and commit exactly the paths the reader chose.
 *
 * `git commit <path>…` writes the working-tree content of those paths and
 * leaves the rest of the index alone, which is what makes one checkbox commit
 * independent of the others. Staging first is still needed for deletions and
 * untracked files: the pathspec form of commit cannot invent an index entry,
 * and `add -A` records a removal as readily as an addition. A rename's old path
 * travels alongside its new one, because a commit limited to the new path would
 * add the file without removing the old one.
 * @param request - the workspace, message, chosen paths, and whether to push.
 * @returns the created commit, or why nothing was committed.
 */
export async function commitPaths(request: CommitRequest): Promise<CommitOutcome> {
  const message = request.message.trim()
  if (message === '') return { ok: false, error: 'the commit message is empty' }
  if (request.paths.length === 0) return { ok: false, error: 'no paths were selected' }
  // The repository is named relative to the workspace, because a workspace may
  // hold several of them and the reader commits in the one the panel is showing.
  const rel = repoPathOf(request.repo ?? '')
  if (rel === undefined) return { ok: false, error: `invalid repository: ${request.repo}` }
  const dir = rel === ''
    ? request.root
    : (await import('node:path') as unknown as PathModule).join(request.root, ...rel.split('/'))
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  const repo = top === undefined ? '' : top.trim()
  if (repo === '') return { ok: false, error: 'this directory is not a Git repository' }
  const paths: string[] = []
  for (const path of request.paths) {
    const safe = commitPathOf(path)
    if (safe === undefined) return { ok: false, error: `invalid path: ${path}` }
    if (!paths.includes(safe)) paths.push(safe)
  }
  const staged = await runGit(repo, ['add', '-A', '--', ...paths])
  if (!staged.ok) {
    return { ok: false, error: `git add failed: ${lastLineOf(staged.stderr)}` }
  }
  const commit = await runGit(repo, ['commit', '-m', message, '--', ...paths])
  if (!commit.ok) {
    return { ok: false, error: `git commit failed: ${lastLineOf(commit.stderr)}` }
  }
  const hash = (await git(repo, ['rev-parse', '--short', 'HEAD']))?.trim() ?? ''
  if (!request.push) return { ok: true, commit: hash, pushed: false }
  let push = await runGit(repo, ['push'])
  // A branch that has never been pushed has no upstream to push to; naming
  // origin and HEAD is the same choice git's own advice offers, and it is only
  // taken when an origin remote actually exists.
  if (!push.ok && /no upstream branch|no upstream/iu.test(push.stderr)) {
    const origin = await runGit(repo, ['remote', 'get-url', 'origin'])
    if (origin.ok) push = await runGit(repo, ['push', '--set-upstream', 'origin', 'HEAD'])
  }
  if (!push.ok) {
    return { ok: true, commit: hash, pushed: false, pushError: lastLineOf(push.stderr) }
  }
  return { ok: true, commit: hash, pushed: true }
}

/** The slice of a request these routes read. */
interface RouteRequest {
  /** Request URL; the status route carries the workspace in its query. */
  readonly url?: string
  /** Request method; the commit route reads a body. */
  readonly method?: string
  /** The body, iterated as bytes by the commit route. */
  readonly [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array>
}

/** The slice of the response these routes write. */
interface StatusResponse {
  writeHead: (status: number, headers: Record<string, string>) => void
  end: (body?: string) => void
}

/** The slice of `webServer` this module uses. */
interface WebServerLike {
  readonly protocol?: string
  register: (route: {
    kind: 'exact'
    path: string
    handler: (req: RouteRequest, res: StatusResponse) => void
  }) => () => void
}

/** Headers every answer uses. */
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

/**
 * Read and check the commit route's JSON body.
 *
 * Only the shape is enforced here; the paths themselves are checked against the
 * work tree by `commitPaths`, which is the layer that hands them to git.
 * @param req - the request face.
 * @returns the parsed request.
 * @throws {Error} when the body is missing, oversized, or not this shape.
 */
async function commitBodyOf(req: RouteRequest): Promise<CommitRequest> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_COMMIT_BODY_BYTES) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  // Decoded through TextDecoder rather than Buffer: this package carries no
  // `@types/node`, and the standard decoder is in the base library.
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8').decode(merged))
  } catch {
    throw new Error('request body is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('request body is not a commit')
  const value = parsed as Partial<CommitRequest>
  if (typeof value.root !== 'string' || value.root === '') throw new Error('root is required')
  if (value.repo !== undefined && typeof value.repo !== 'string') throw new Error('repo must be a string')
  if (typeof value.message !== 'string') throw new Error('message is required')
  if (!Array.isArray(value.paths) || value.paths.some(path => typeof path !== 'string')) {
    throw new Error('paths must be strings')
  }
  return {
    root: value.root,
    repo: value.repo ?? '',
    message: value.message,
    paths: value.paths,
    push: value.push === true,
  }
}

/**
 * Host plugin body: register the status read and the commit action.
 * @param ctx - Host context carrying `webServer`.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    // Injected above, so the property is normally present; the lookup keeps the
    // route working in a composition that hands the service over late.
    const web = (ctx as unknown as { webServer?: WebServerLike }).webServer
      ?? (() => {
        try {
          return ctx.get('webServer') as WebServerLike | undefined
        } catch {
          return undefined
        }
      })()
    if (web === undefined) {
      ctx.logger.warn('git-status: no webServer; the panel cannot read or commit the working tree')
      return () => {}
    }
    // Both routes run git in the workspace they are given (and the commit route
    // writes there), so they sit behind the same browser authentication the
    // Harness index uses.
    const authorized = (req: RouteRequest, res: StatusResponse): boolean => {
      let connection: { authorizeIndex?: (req: unknown, res: unknown, secure: boolean) => boolean } | undefined
      try {
        connection = ctx.get('connection', false) as typeof connection
      } catch {
        connection = undefined
      }
      if (connection !== undefined && typeof connection.authorizeIndex === 'function'
        && !connection.authorizeIndex(req, res, web.protocol === 'https:')) return false
      return true
    }
    const answer = (res: StatusResponse, status: number, body: unknown): void => {
      res.writeHead(status, JSON_HEADERS)
      res.end(JSON.stringify(body))
    }
    const stopStatus = web.register({
      kind: 'exact',
      path: STATUS_PATH,
      handler: (req, res) => {
        if (!authorized(req, res)) return
        const query = req.url?.indexOf('?') ?? -1
        const params = new URLSearchParams(query === -1 ? '' : (req.url ?? '').slice(query + 1))
        const root = params.get('root')
        if (root === null || root === '') {
          answer(res, 400, { error: 'root is required' })
          return
        }
        void readStatuses(root).then((reply) => {
          if (reply === undefined) {
            answer(res, 404, { error: 'not-a-repository' })
            return
          }
          answer(res, 200, reply)
        }).catch((error: unknown) => {
          ctx.logger.warn('git-status failed', error)
          answer(res, 500, { error: error instanceof Error ? error.message : String(error) })
        })
      },
    })
    const stopCommit = web.register({
      kind: 'exact',
      path: COMMIT_PATH,
      handler: (req, res) => {
        if (!authorized(req, res)) return
        // A refused request and a failed git command are both answered as a
        // body the panel can put beside its input, not as a stack trace.
        void commitBodyOf(req)
          .then(body => commitPaths(body))
          .then(outcome => { answer(res, 200, outcome) })
          .catch((error: unknown) => {
            if (!(error instanceof Error && error.message.startsWith('request body'))) {
              ctx.logger.warn('git-status: commit failed', error)
            }
            answer(res, 200, {
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            } satisfies CommitOutcome)
          })
      },
    })
    return () => {
      stopStatus()
      stopCommit()
    }
  }, 'sidebar-git-status: routes')
}
