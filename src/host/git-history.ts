/**
 * Host half of the git-history panel: collect the workspace's real history.
 *
 * The browser cannot read a git repository by itself — objects are zlib-packed
 * and `.git` is off limits — so the Host runs git and publishes a JSON snapshot
 * into the repository. The Client reads that snapshot back through the existing
 * `workspaceFiles` Remote, which is why this plugin needs no Remote namespace of
 * its own.
 *
 * Node builtins are imported lazily and typed locally: this package carries no
 * `@types/node`, and the Host build already targets Node.
 */
import type { Context } from '@deepseek-ai/cordis'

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

/** The snapshot the Client renders. */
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

/** Where the snapshot is published, relative to the repository root. */
export const SNAPSHOT_FILE = '.git/dsh-history.json'

/** The slice of `node:child_process` this module uses. */
interface ChildProcessModule {
  execFile: (
    file: string,
    args: readonly string[],
    options: { cwd: string; maxBuffer: number; windowsHide: boolean },
    callback: (error: Error | null, stdout: string) => void,
  ) => void
}

/** The slice of `node:fs/promises` this module uses. */
interface FsPromisesModule {
  mkdir: (path: string, options: { recursive: boolean }) => Promise<string | undefined>
  writeFile: (path: string, data: string, encoding: 'utf8') => Promise<void>
}

/** The slice of `node:path` this module uses. */
interface PathModule {
  join: (...parts: string[]) => string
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
 * Read a workspace's history.
 * @param root - working directory to read.
 * @returns the snapshot, or undefined when the directory is not a git repository.
 */
export async function collectHistory(root: string): Promise<GitSnapshot | undefined> {
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree'])
  if (inside === undefined || inside.trim() !== 'true') return undefined
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
  const head = branch === undefined || branch === 'HEAD'
    ? (await git(root, ['rev-parse', '--short', 'HEAD']))?.trim() ?? ''
    : branch
  const log = await git(root, [
    // `--all` minus the stash refs: a stash is a saved working state, not a
    // commit on any branch, and drawing it as one would put a commit in the
    // graph that no branch actually reaches.
    // Branches, tags and remotes, but never the stash: `--all` includes
    // refs/stash, and a stash is a saved working state rather than a commit on
    // any branch, so drawing it would put a node in the graph that no branch
    // actually reaches.
    'log', '--branches', '--tags', '--remotes', '--topo-order', '--max-count=500',
    `--pretty=format:%H${FIELD}%P${FIELD}%an${FIELD}%ad${FIELD}%D${FIELD}%s${RECORD}`,
    '--date=format:%Y-%m-%d %H:%M',
  ])
  if (log === undefined) return undefined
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
      refs: (decorations ?? '').split(',').map(part => part.trim()).filter(part => part !== ''),
    })
  }
  if (commits.length === 0) return undefined
  return { root, head, commits, takenAt: new Date().toISOString() }
}

/**
 * Publish a fresh snapshot for one workspace, if it is a repository.
 *
 * The file goes inside `.git`, which is part of the working tree: the Client
 * reads it back through `workspaceFiles`, and that service refuses any path the
 * workspace root does not contain.
 * @param root - workspace directory.
 * @returns the snapshot, or undefined when there is nothing to publish.
 */
export async function refreshHistory(root: string): Promise<GitSnapshot | undefined> {
  const snapshot = await collectHistory(root)
  if (snapshot === undefined) return undefined
  const { mkdir, writeFile } = await import('node:fs/promises') as unknown as FsPromisesModule
  const { join } = await import('node:path') as unknown as PathModule
  const file = join(root, ...SNAPSHOT_FILE.split('/'))
  await mkdir(join(root, '.git'), { recursive: true })
  await writeFile(file, JSON.stringify(snapshot), 'utf8')
  return snapshot
}

/**
 * Host plugin body. The Client names the workspace it is showing, because only
 * the Client knows which Session is on screen.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  ctx.on('sidebar-idea/git-history' as never, ((root: string) => {
    void refreshHistory(root).catch((error: unknown) => {
      ctx.logger.warn('git-history collection failed', error)
    })
  }) as never)
}
