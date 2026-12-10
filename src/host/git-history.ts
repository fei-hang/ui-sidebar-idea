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

/** The snapshot the Client renders for one repository. */
export interface GitSnapshot {
  /** Working directory the history was read from. */
  readonly root: string
  /** Current branch, or a short hash when HEAD is detached. */
  readonly head: string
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

/** The route the Client asks for a scan on. */
export const SCAN_PATH = '/_sidebar-idea/git-history/scan'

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
    callback: (error: Error | null, stdout: string) => void,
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
 * Only the commits reachable from the checked-out branch are read. Mixing every
 * branch into one snapshot produced a diagram of several unrelated tips glued
 * together, which is not what a "current branch" graph should show; merged
 * topic branches still appear as their own lanes because they are ancestors of
 * HEAD, while branches nobody merged do not. Reading HEAD alone also guarantees
 * the first node is the current branch's tip.
 * @param root - repository working directory.
 * @returns the snapshot, or undefined when the directory is not a git repository.
 */
export async function collectHistory(root: string): Promise<GitSnapshot | undefined> {
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree'])
  if (inside === undefined || inside.trim() !== 'true') return undefined
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  const head = branch === undefined || branch === 'HEAD'
    ? (await git(root, ['rev-parse', '--short', 'HEAD']))?.trim() ?? ''
    : branch
  const commits = await readLog(root, ['HEAD'])
  if (commits.length === 0) return undefined
  return { root, head, commits, takenAt: new Date().toISOString() }
}

/**
 * Walk the workspace and collect every repository up to `MAX_DEPTH`.
 *
 * The depth limit counts from the workspace root, and a repository ends that
 * branch of the walk: its own submodules and vendored checkouts are never
 * scanned on top of it. Hidden directories and the usual build-output names are
 * skipped, and symbolic links are never followed, so the walk cannot loop.
 * @param workspace - workspace root to scan.
 * @returns each repository's path relative to the workspace, with its name.
 */
async function findRepositories(workspace: string): Promise<{ root: string; name: string }[]> {
  const { readdir } = await import('node:fs/promises') as unknown as FsPromisesModule
  const { join, basename, relative } = await import('node:path') as unknown as PathModule
  const found: { root: string; name: string }[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: workspace, depth: 0 }]
  while (queue.length > 0 && found.length < MAX_REPOS) {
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

/** The slice of the request this route reads. */
interface ScanRequest {
  /** Request URL, carrying the workspace to scan as a query parameter. */
  readonly url?: string
}

/** The slice of the response this route writes. */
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

/** What one request asks the Host to do. */
interface ScanJob {
  /** Workspace to scan, as an absolute path. */
  readonly root: string
  /** Whether to scan again even when a fresh answer is cached. */
  readonly force: boolean
}

/**
 * Read the scan a request asks for.
 * @param url - request URL, possibly with a query string.
 * @returns the job, or undefined when the request names no workspace.
 */
function scanJobOf(url: string | undefined): ScanJob | undefined {
  if (url === undefined) return undefined
  const query = url.indexOf('?')
  if (query === -1) return undefined
  const params = new URLSearchParams(url.slice(query + 1))
  const root = params.get('root')
  if (root === null || root === '') return undefined
  return { root, force: params.get('force') === '1' }
}

/**
 * Host plugin body: register the scan route.
 *
 * `webServer` is injected rather than looked up, so the route exists as soon as
 * the fiber mounts; a Host composition without a web server simply never mounts
 * this half.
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
    return web.register({
      kind: 'exact',
      path: SCAN_PATH,
      handler: (req, res) => {
        // The route writes into the workspace it is given, so it sits behind the
        // same browser authentication the Harness index uses. A Host without a
        // connection service (a bare CLI composition) has no browser boundary to
        // enforce, and the check is skipped.
        let connection: { authorizeIndex?: (req: unknown, res: unknown, secure: boolean) => boolean } | undefined
        try {
          connection = ctx.get('connection', false) as typeof connection
        } catch {
          connection = undefined
        }
        if (connection !== undefined && typeof connection.authorizeIndex === 'function'
          && !connection.authorizeIndex(req, res, web.protocol === 'https:')) return
        const job = scanJobOf(req.url)
        if (job === undefined) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: 'root is required' }))
          return
        }
        void scanWorkspace(job.root, job.force).then((index) => {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(index))
        }).catch((error: unknown) => {
          ctx.logger.warn('git-history scan failed', error)
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
        })
      },
    })
  }, 'sidebar-git-history: scan route')
}
