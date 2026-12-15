/**
 * Host half of the git-history panel: find the workspace's repositories and
 * collect their real history.
 *
 * The browser cannot read a git repository by itself — objects are zlib-packed
 * and `.git` is off limits — so the Host runs git and answers the Client with
 * the history itself, in one JSON response.
 *
 * Nothing is written to disk. The result is kept in memory, keyed by workspace,
 * so reopening the panel is instant while the answer is still fresh, and a
 * workspace that is itself a repository never grows a stray `.dsh/` directory
 * that someone has to remember to ignore.
 *
 * The scan is triggered over HTTP, not over a Cordis event. An event is emitted
 * on the fiber that raises it, and this plugin's browser and Host halves are two
 * separate fibers on two sides of the page boundary: an `emit` from the Client
 * never reached the Host listener, so the panel sat on "scanning" until its
 * timeout. The route below is the channel that actually crosses.
 *
 * A workspace is often a container rather than a repository: several projects
 * side by side, each with its own `.git`. The scan therefore walks the tree down
 * to `MAX_DEPTH` levels, counting from the workspace root (level zero), and
 * stops descending the moment a directory holds `.git`: that directory is a
 * repository, and its own submodules and vendored checkouts are its business.
 *
 * Node builtins are imported lazily and typed locally: this package carries no
 * `@types/node`, and the Host build already targets Node.
 */
import type { Context } from '@deepseek-ai/cordis'

/**
 * Required Host service: the route carrier. Declaring it keeps the fiber from
 * mounting before the web server exists, which is what makes `ctx.webServer`
 * readable in `apply`.
 */
export const inject = ['webServer']

/** One commit as the panel draws it. */
export interface GitCommit {
  /** Full object id. */
  readonly id: string
  /** Parent ids, first parent first. */
  readonly parents: readonly string[]
  /** Subject line. */
  readonly msg: string
  /** Author name. */
  readonly author: string
  /** Author date, `YYYY-MM-DD HH:mm`. */
  readonly date: string
  /** Branches and tags pointing here. */
  readonly refs: readonly string[]
}

/** One branch the repository holds, local or remote-tracking. */
export interface GitBranch {
  /** Branch name: `main` locally, `origin/main` for a remote-tracking branch. */
  readonly name: string
  /** Whether this is a remote-tracking branch rather than one of the repository's own. */
  readonly remote: boolean
  /** Whether HEAD is on this branch right now. */
  readonly current: boolean
  /** Commits this branch has that its upstream does not. */
  readonly ahead: number
  /** Commits its upstream has that this branch does not. */
  readonly behind: number
}

/** The snapshot the Client renders for one repository. */
export interface GitSnapshot {
  /** Working directory the history was read from. */
  readonly root: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
  /** The revision whose commits these are: a branch name, or the current branch. */
  readonly rev: string
  /** Local and remote branches, current branch first. */
  readonly branches: readonly GitBranch[]
  /** Commits, newest first. */
  readonly commits: readonly GitCommit[]
  /** When this snapshot was taken, ISO 8601. */
  readonly takenAt: string
}

/** One repository the scan found, with the history it read. */
export interface GitRepository {
  /** Path relative to the workspace root, forward slashes; empty for the root itself. */
  readonly root: string
  /** Directory name, or the workspace directory's own name for the root. */
  readonly name: string
  /** The repository's history, as the panel draws it. */
  readonly snapshot: GitSnapshot
}

/** The answer the Client gets for one workspace. */
export interface GitIndex {
  /** Workspace the scan ran in. */
  readonly workspace: string
  /** When the scan finished, ISO 8601. */
  readonly takenAt: string
  /** Repositories found, ordered by their path inside the workspace. */
  readonly repos: readonly GitRepository[]
}

/** One repository a walk of a workspace found, before any history is read. */
export interface RepositoryRef {
  /** Path relative to the workspace root, forward slashes; empty for the root itself. */
  readonly root: string
  /** Directory name, or the workspace directory's own name for the root. */
  readonly name: string
}

/** The route the Client asks for a scan on. */
export const SCAN_PATH = '/_sidebar-idea/git-history/scan'

/**
 * The route the Client reads one branch's history from.
 *
 * Clicking a branch switches the graph to it without checking it out, so the
 * working tree, the index and HEAD all stay where the reader left them.
 */
export const BRANCH_PATH = '/_sidebar-idea/git-history/branch'

/** The route the Client runs a branch operation through. */
export const ACTION_PATH = '/_sidebar-idea/git-history/action'

/**
 * How far below the workspace root the scan looks. The root itself is level 0,
 * so a repository in `<root>/a/b/c` is found at depth 3.
 */
const MAX_DEPTH = 3

/** How many repositories one scan collects; a huge tree stops instead of hanging. */
const MAX_REPOS = 40

/** How many repositories are read at once. */
const CONCURRENCY = 4

/**
 * How many commits of the current branch one scan collects. Large enough that
 * ordinary repositories reach their root commit; a very long history stops here
 * rather than shipping an unbounded snapshot to the browser.
 */
const MAX_COMMITS = 5000

/** Directory names that never hold a project worth scanning. */
const SKIP = new Set([
  'node_modules', 'bower_components', 'dist', 'build', 'out', 'target',
  'vendor', 'venv', '__pycache__', 'coverage', 'Pods', 'DerivedData',
])

/** The slice of `node:child_process` this module uses. */
interface ChildProcessModule {
  execFile: (
    file: string,
    args: readonly string[],
    options: { cwd: string; maxBuffer: number; windowsHide: boolean },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => void
}

/** One directory entry, as `readdir` reports it with `withFileTypes`. */
interface DirentLike {
  /** Entry name, without its directory. */
  readonly name: string
  /** Whether the entry is a directory (a junction reports false here). */
  isDirectory: () => boolean
  /** Whether the entry is a symbolic link or a Windows junction. */
  isSymbolicLink: () => boolean
}

/** The slice of `node:fs/promises` this module uses. */
interface FsPromisesModule {
  readdir: (path: string, options: { withFileTypes: true }) => Promise<DirentLike[]>
}

/** The slice of `node:path` this module uses. */
interface PathModule {
  join: (...parts: string[]) => string
  basename: (path: string) => string
  relative: (from: string, to: string) => string
}

/** Field and record separators that cannot appear in a subject or author name. */
const FIELD = '\u001f'
const RECORD = '\u001e'

/**
 * Run one git command in a directory.
 * @param cwd - repository working directory.
 * @param args - git arguments.
 * @returns stdout, or undefined when the command failed.
 */
async function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  const { execFile } = await import('node:child_process') as unknown as ChildProcessModule
  return new Promise((done) => {
    execFile('git', [...args], { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      done(error === null ? stdout : undefined)
    })
  })
}

/** The outcome of one git command that is allowed to fail. */
interface GitRun {
  /** Whether git exited successfully. */
  readonly ok: boolean
  /** stdout, whatever the exit status. */
  readonly out: string
  /** What to tell the reader: git's own stderr, or the failure's message. */
  readonly message: string
}

/**
 * Run one git command and keep its failure instead of discarding it.
 *
 * `git` above is for reads, where a failure means "there is nothing here". An
 * operation the reader asked for has to explain itself when it fails, so this
 * variant keeps stderr.
 * @param cwd - repository working directory.
 * @param args - git arguments.
 * @returns the outcome; never thrown.
 */
async function gitRun(cwd: string, args: readonly string[]): Promise<GitRun> {
  const { execFile } = await import('node:child_process') as unknown as ChildProcessModule
  return new Promise((done) => {
    execFile('git', [...args], { cwd, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      done(error === null
        ? { ok: true, out: stdout, message: stdout.trim() }
        : { ok: false, out: stdout, message: stderr.trim() === '' ? error.message : stderr.trim() })
    })
  })
}

/**
 * Run one `git log` query and parse its records.
 * @param root - repository working directory.
 * @param revs - revision arguments: `HEAD`, or the branch/tag/remote selectors.
 * @returns the commits, newest first within that query; empty when git failed.
 */
async function readLog(root: string, revs: readonly string[]): Promise<GitCommit[]> {
  const log = await git(root, [
    // Date order keeps parents after children (so the graph is still valid)
    // while drawing commits from different branches close to each other. A
    // strict topo order walks one branch to completion before the others and
    // leaves dozens of branch lanes open at once; IntelliJ's log uses the same
    // date-driven, temporally topological order to keep its graph narrow.
    'log', ...revs, '--date-order', `--max-count=${MAX_COMMITS}`,
    `--pretty=format:%H${FIELD}%P${FIELD}%an${FIELD}%ad${FIELD}%D${FIELD}%s${RECORD}`,
    '--date=format:%Y-%m-%d %H:%M',
  ])
  if (log === undefined) return []
  const commits: GitCommit[] = []
  for (const record of log.split(RECORD)) {
    const line = record.replace(/^\r?\n/u, '')
    if (line.trim() === '') continue
    const [id, parents, author, date, decorations, ...rest] = line.split(FIELD)
    if (id === undefined) continue
    commits.push({
      id,
      parents: (parents ?? '').split(' ').filter(part => part !== ''),
      msg: rest.join(FIELD),
      author: author ?? '',
      date: date ?? '',
      // `%D` marks the checked-out branch as `HEAD -> name`; keep just the
      // branch name so the branch list and the current-branch marker see it.
      refs: (decorations ?? '').split(',')
        .map(part => part.trim().replace(/^HEAD -> /u, ''))
        .filter(part => part !== ''),
    })
  }
  return commits
}

/**
 * Read one repository's history.
 *
 * Only the commits reachable from the requested revision are read. Mixing every
 * branch into one snapshot produced a diagram of several unrelated tips glued
 * together, which is not what a "current branch" graph should show; merged
 * topic branches still appear as their own lanes because they are ancestors of
 * that revision, while branches nobody merged do not. Reading one revision also
 * guarantees the first node is that branch's tip.
 * @param root - repository working directory.
 * @param rev - branch or revision to read; the checked-out branch when omitted.
 * @returns the snapshot, or undefined when the directory is not a git repository.
 */
export async function collectHistory(root: string, rev?: string): Promise<GitSnapshot | undefined> {
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree'])
  if (inside === undefined || inside.trim() !== 'true') return undefined
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  const head = branch === undefined || branch === 'HEAD'
    ? (await git(root, ['rev-parse', '--short', 'HEAD']))?.trim() ?? ''
    : branch
  const shown = rev === undefined || rev === '' ? 'HEAD' : rev
  const commits = await readLog(root, [shown])
  if (commits.length === 0) return undefined
  const branches = await listBranches(root)
  return {
    root,
    head,
    rev: shown === 'HEAD' ? head : shown,
    branches,
    commits,
    takenAt: new Date().toISOString(),
  }
}

/**
 * List a repository's local and remote-tracking branches.
 *
 * `for-each-ref` answers every branch in one command, which matters because the
 * panel lists them all and a `git branch` per group would be two more processes
 * on every scan. `%(upstream:track)` is the only place git reports how far a
 * branch has drifted from its upstream, and it is reported as prose — `[ahead 1,
 * behind 2]` — so the counts are read back out of it.
 * @param root - repository working directory.
 * @returns the branches, current first, then local, then remote, each sorted.
 */
async function listBranches(root: string): Promise<GitBranch[]> {
  const out = await git(root, [
    'for-each-ref',
    `--format=%(refname)${FIELD}%(refname:short)${FIELD}%(HEAD)${FIELD}%(upstream:track)${FIELD}%(symref)`,
    'refs/heads', 'refs/remotes',
  ])
  if (out === undefined) return []
  const branches: GitBranch[] = []
  for (const line of out.split('\n')) {
    if (line.trim() === '') continue
    const [full, name, head, track, symref] = line.split(FIELD)
    if (full === undefined || name === undefined || name === '') continue
    // `origin/HEAD` is a symbolic ref pointing at a real remote branch; listing
    // it would offer a checkout of something that is not a branch of its own.
    if ((symref ?? '') !== '') continue
    branches.push({
      name,
      remote: full.startsWith('refs/remotes/'),
      current: (head ?? '').trim() === '*',
      ahead: Number(/ahead (\d+)/u.exec(track ?? '')?.[1] ?? 0),
      behind: Number(/behind (\d+)/u.exec(track ?? '')?.[1] ?? 0),
    })
  }
  const rank = (entry: GitBranch): number => (entry.current ? 0 : entry.remote ? 2 : 1)
  branches.sort((left, right) => {
    const order = rank(left) - rank(right)
    return order !== 0 ? order : left.name.localeCompare(right.name)
  })
  return branches
}

/**
 * Resolve a repository's directory inside a workspace.
 * @param workspace - workspace root.
 * @param repo - repository path relative to the workspace, forward slashes.
 * @returns the absolute directory to run git in.
 */
async function repoDir(workspace: string, repo: string): Promise<string> {
  if (repo === '') return workspace
  const { join } = await import('node:path') as unknown as PathModule
  return join(workspace, ...repo.split('/'))
}

/** What one branch operation answers. */
export interface GitActionResult {
  /** Whether git accepted the operation. */
  readonly ok: boolean
  /** What happened, in a line the panel can show. */
  readonly message: string
}

/**
 * Run one branch operation in a repository.
 *
 * Only the three operations the branch menu offers are accepted, and each maps
 * to a fixed command: nothing here interpolates a shell, and nothing runs a
 * revision the caller did not name.
 *
 * `update` rebases rather than merges. A merge would add a commit to the very
 * history this panel draws, so refreshing a branch would change the picture the
 * reader was looking at; a rebase only moves it forward.
 * @param root - repository working directory.
 * @param action - `checkout`, `update`, or `create`.
 * @param branch - branch to act on; a new branch's name for `create`.
 * @param base - branch `create` starts from; the checked-out branch when omitted.
 * @returns whether it worked, with the line to show.
 */
export async function runBranchAction(
  root: string, action: string, branch: string, base = '',
): Promise<GitActionResult> {
  if (branch.trim() === '') return { ok: false, message: '没有指定分支。' }
  if (action === 'create') {
    // The new branch starts from the branch the reader right-clicked, which is
    // not necessarily the checked-out one: "create from here" has to mean the
    // row that was clicked, or the menu would be lying about its own label.
    const created = base === ''
      ? await gitRun(root, ['checkout', '-b', branch])
      : await gitRun(root, ['checkout', '-b', branch, base])
    return created.ok
      ? {
        ok: true,
        message: base === ''
          ? `已从当前分支建立 ${branch} 并签出。`
          : `已从 ${base} 建立 ${branch} 并签出。`,
      }
      : { ok: false, message: created.message }
  }
  const branches = await listBranches(root)
  const known = branches.find(entry => entry.name === branch)
  if (known === undefined) return { ok: false, message: `找不到分支 ${branch}。` }
  // A remote branch is never checked out directly: that detaches HEAD, and the
  // next commit would belong to no branch at all.
  const local = known.remote ? branch.slice(branch.indexOf('/') + 1) : branch
  if (action === 'checkout') {
    if (!known.remote) {
      const done = await gitRun(root, ['checkout', branch])
      return done.ok ? { ok: true, message: `已签出 ${branch}。` } : { ok: false, message: done.message }
    }
    if (branches.some(entry => !entry.remote && entry.name === local)) {
      const done = await gitRun(root, ['checkout', local])
      return done.ok
        ? { ok: true, message: `已签出本地分支 ${local}。` }
        : { ok: false, message: done.message }
    }
    const tracked = await gitRun(root, ['checkout', '-b', local, '--track', branch])
    return tracked.ok
      ? { ok: true, message: `已建立 ${local} 并跟踪 ${branch}。` }
      : { ok: false, message: tracked.message }
  }
  if (action === 'update') {
    // Updating the checked-out branch is the common case, and it needs no
    // switch: checking out the branch already on screen would only make git
    // rewrite the same files back into place.
    const onIt = branches.find(entry => entry.current && !entry.remote)?.name === local
    if (!onIt) {
      const switched = await gitRun(root, ['checkout', local])
      if (!switched.ok) return { ok: false, message: switched.message }
    }
    const upstream = await gitRun(root, ['rev-parse', '--abbrev-ref', `${local}@{upstream}`])
    if (!upstream.ok) {
      const fetched = await gitRun(root, ['fetch', '--all', '--prune'])
      return fetched.ok
        ? { ok: true, message: `${local} 没有上游分支，只拉取了远端。` }
        : { ok: false, message: fetched.message }
    }
    const pulled = await gitRun(root, ['pull', '--rebase'])
    return pulled.ok ? { ok: true, message: `已用 rebase 更新 ${local}。` } : { ok: false, message: pulled.message }
  }
  return { ok: false, message: `不认识的操作 ${action}。` }
}

/**
 * Walk the workspace and collect every repository up to `MAX_DEPTH`.
 *
 * The depth limit counts from the workspace root, and a repository ends that
 * branch of the walk: its own submodules and vendored checkouts are never
 * scanned on top of it. Hidden directories and the usual build-output names are
 * skipped, and symbolic links are never followed, so the walk cannot loop.
 *
 * Both panels of this package ask the same question — "which repositories does
 * this workspace hold?" — so both answer it here: the history graph reads the
 * history of what this returns, and the status panel reads the working tree of
 * every one of them. A workspace that is itself a repository answers with a
 * single entry whose `root` is empty.
 * @param workspace - workspace root to scan.
 * @param limit - most repositories to collect; the walk stops once it has that many.
 * @returns each repository's path relative to the workspace, with its name.
 */
export async function findRepositories(workspace: string, limit = MAX_REPOS): Promise<RepositoryRef[]> {
  const { readdir } = await import('node:fs/promises') as unknown as FsPromisesModule
  const { join, basename, relative } = await import('node:path') as unknown as PathModule
  const found: RepositoryRef[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: workspace, depth: 0 }]
  while (queue.length > 0 && found.length < limit) {
    const next = queue.shift()
    if (next === undefined) break
    const entries = await readdir(next.dir, { withFileTypes: true }).catch(() => [] as DirentLike[])
    if (entries.some(entry => entry.name === '.git')) {
      found.push({
        root: relative(workspace, next.dir).replaceAll('\\', '/'),
        name: basename(next.dir),
      })
      // A repository ends this branch: do not look inside it.
      continue
    }
    if (next.depth >= MAX_DEPTH) continue
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
      queue.push({ dir: join(next.dir, entry.name), depth: next.depth + 1 })
    }
  }
  return found
}

/** How long a scan answers the next request before the tree is walked again, in milliseconds. */
const CACHE_TTL = 5000

/** How many workspaces keep a cached answer before the oldest one is dropped. */
const CACHE_LIMIT = 8

/**
 * The last answer per workspace. The panel is opened and closed far more often
 * than the history changes, and a walk plus a `git log` per repository costs a
 * couple of hundred milliseconds, so a short-lived copy is worth keeping.
 */
const cache = new Map<string, GitIndex>()

/** Scans in flight, so two panels opening at once share one walk of the tree. */
const running = new Map<string, Promise<GitIndex>>()

/**
 * Walk a workspace and read every repository it holds.
 * @param workspace - workspace root to scan.
 * @returns the repositories, ordered by their path inside the workspace.
 */
async function runScan(workspace: string): Promise<GitIndex> {
  const { join } = await import('node:path') as unknown as PathModule
  const found = await findRepositories(workspace)
  const pending = [...found]
  const repos: GitRepository[] = []
  const work = async (): Promise<void> => {
    for (;;) {
      const item = pending.shift()
      if (item === undefined) return
      const dir = item.root === '' ? workspace : join(workspace, ...item.root.split('/'))
      const snapshot = await collectHistory(dir)
      if (snapshot === undefined) continue
      repos.push({ root: item.root, name: item.name, snapshot })
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, found.length)) }, work))
  repos.sort((left, right) => left.root.localeCompare(right.root))
  return { workspace, takenAt: new Date().toISOString(), repos }
}

/**
 * Scan a workspace and return what it holds, without touching the disk.
 *
 * An empty answer is a real answer: the Client can tell "scanned, this
 * workspace holds no repository" apart from "never scanned" by the fact that it
 * got a reply at all.
 * @param workspace - workspace root to scan.
 * @param force - scan again even when a fresh answer is cached.
 * @returns the repositories found, with their history.
 */
export async function scanWorkspace(workspace: string, force = false): Promise<GitIndex> {
  if (!force) {
    const cached = cache.get(workspace)
    if (cached !== undefined && Date.now() - Date.parse(cached.takenAt) < CACHE_TTL) return cached
  }
  const inflight = running.get(workspace)
  if (inflight !== undefined) return inflight
  const task = runScan(workspace)
  running.set(workspace, task)
  try {
    const index = await task
    cache.delete(workspace)
    cache.set(workspace, index)
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next()
      if (oldest.done === true) break
      cache.delete(oldest.value)
    }
    return index
  } finally {
    running.delete(workspace)
  }
}

/** The slice of the request these routes read. */
interface ScanRequest {
  /** Request URL, carrying the workspace and the revision as query parameters. */
  readonly url?: string
  /** Request body, used by the operation route. */
  on?: (event: string, listener: (chunk: unknown) => void) => void
}

/** The slice of the response these routes write. */
interface ScanResponse {
  writeHead: (status: number, headers: Record<string, string>) => void
  end: (body?: string) => void
}

/** The slice of `webServer` this module uses. */
interface WebServerLike {
  readonly protocol?: string
  register: (route: {
    kind: 'exact'
    path: string
    handler: (req: ScanRequest, res: ScanResponse) => void
  }) => () => void
}

/** The query of one request, already decoded. */
type Params = URLSearchParams

/**
 * Read the query string of a request.
 * @param url - request URL, possibly with a query string.
 * @returns the parameters; empty when the URL carries none.
 */
function paramsOf(url: string | undefined): Params {
  if (url === undefined) return new URLSearchParams()
  const query = url.indexOf('?')
  return new URLSearchParams(query === -1 ? '' : url.slice(query + 1))
}

/**
 * Read the scan a request asks for.
 * @param url - request URL, possibly with a query string.
 * @returns the job, or undefined when the request names no workspace.
 */
function scanJobOf(url: string | undefined): { root: string; force: boolean } | undefined {
  const params = paramsOf(url)
  const root = params.get('root')
  if (root === null || root === '') return undefined
  return { root, force: params.get('force') === '1' }
}

/**
 * Collect the JSON body of a request.
 * @param req - the request, whose stream is read once.
 * @returns the parsed body, or undefined when it is not JSON.
 */
async function bodyOf(req: ScanRequest): Promise<unknown> {
  const stream = req.on
  if (stream === undefined) return undefined
  return new Promise((done) => {
    const chunks: string[] = []
    stream.call(req, 'data', (chunk: unknown) => {
      chunks.push(typeof chunk === 'string' ? chunk : String(chunk))
    })
    stream.call(req, 'end', () => {
      try {
        done(JSON.parse(chunks.join('')))
      } catch {
        done(undefined)
      }
    })
    stream.call(req, 'error', () => { done(undefined) })
  })
}

/** Headers every route here answers with. */
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

/**
 * Host plugin body: register the scan, branch, and operation routes.
 *
 * `webServer` is injected rather than looked up, so the routes exist as soon as
 * the fiber mounts; a Host composition without a web server simply never mounts
 * this half.
 *
 * Three routes rather than one: scanning is a whole-workspace read, switching
 * the graph to another branch is a single-repository read, and checking a branch
 * out changes the working tree. Keeping them apart means the operation route is
 * the only one that writes anything, and it is the only one that needs a body.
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
      ctx.logger.warn('git-history: no webServer; the panel cannot request a scan')
      return () => {}
    }

    /**
     * Whether this request may run. The routes read and write the workspace they
     * are given, so they sit behind the same browser authentication the Harness
     * index uses; a Host without a connection service (a bare CLI composition)
     * has no browser boundary to enforce, and the check is skipped.
     * @param req - the incoming request.
     * @param res - the response, which a rejected request is answered on.
     * @returns whether the handler may continue.
     */
    const allowed = (req: ScanRequest, res: ScanResponse): boolean => {
      let connection: { authorizeIndex?: (req: unknown, res: unknown, secure: boolean) => boolean } | undefined
      try {
        connection = ctx.get('connection', false) as typeof connection
      } catch {
        connection = undefined
      }
      if (connection === undefined || typeof connection.authorizeIndex !== 'function') return true
      return connection.authorizeIndex(req, res, web.protocol === 'https:')
    }

    const routes = [
      web.register({
        kind: 'exact',
        path: SCAN_PATH,
        handler: (req, res) => {
          if (!allowed(req, res)) return
          const job = scanJobOf(req.url)
          if (job === undefined) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ error: 'root is required' }))
            return
          }
          void scanWorkspace(job.root, job.force).then((index) => {
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(index))
          }).catch((error: unknown) => {
            ctx.logger.warn('git-history scan failed', error)
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
          })
        },
      }),
      web.register({
        kind: 'exact',
        path: BRANCH_PATH,
        handler: (req, res) => {
          if (!allowed(req, res)) return
          const params = paramsOf(req.url)
          const root = params.get('root')
          const repo = params.get('repo') ?? ''
          const rev = params.get('rev') ?? ''
          if (root === null || root === '') {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ error: 'root is required' }))
            return
          }
          void repoDir(root, repo).then(dir => collectHistory(dir, rev)).then((snapshot) => {
            if (snapshot === undefined) {
              res.writeHead(404, JSON_HEADERS)
              res.end(JSON.stringify({ error: 'branch-not-found' }))
              return
            }
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(snapshot))
          }).catch((error: unknown) => {
            ctx.logger.warn('git-history branch failed', error)
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
          })
        },
      }),
      web.register({
        kind: 'exact',
        path: ACTION_PATH,
        handler: (req, res) => {
          if (!allowed(req, res)) return
          void bodyOf(req).then((body) => {
            const job = (body ?? {}) as {
              root?: unknown
              repo?: unknown
              action?: unknown
              branch?: unknown
              base?: unknown
            }
            const root = typeof job.root === 'string' ? job.root : ''
            const action = typeof job.action === 'string' ? job.action : ''
            const branch = typeof job.branch === 'string' ? job.branch : ''
            const base = typeof job.base === 'string' ? job.base : ''
            if (root === '' || action === '' || branch === '') {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, message: '缺少参数。' }))
              return
            }
            const repo = typeof job.repo === 'string' ? job.repo : ''
            return repoDir(root, repo)
              .then(dir => runBranchAction(dir, action, branch, base))
              .then((result) => {
                // The working tree may have changed, so the workspace's cached
                // scan is dropped: the next read has to see the new HEAD.
                cache.delete(root)
                res.writeHead(200, JSON_HEADERS)
                res.end(JSON.stringify(result))
              })
          }).catch((error: unknown) => {
            ctx.logger.warn('git-history action failed', error)
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }))
          })
        },
      }),
    ]
    return () => { for (const dispose of routes) dispose() }
  }, 'sidebar-git-history: routes')
}
