/**
 * The status parser decides which paths reach the staged and unstaged lists,
 * and `git status --porcelain -z` is subtle enough to deserve a plain unit
 * test: the two lists are a partition (staged wins), a rename carries a second
 * NUL-terminated field, and untracked paths have no index or worktree letter.
 *
 * The commit route is checked against a real temporary repository: what matters
 * is that it commits the named paths and leaves every other change alone, and
 * that it commits in the repository the request names rather than in whatever
 * git happens to find above the workspace.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitPaths, parsePorcelain, readStatuses } from '../src/host/git-status.ts'

const NUL = '\0'

describe('the status porcelain parser', () => {
  it('keeps staged and working-tree changes in their own lists', () => {
    const output = `M  staged.ts${NUL} M unstaged.ts${NUL}`
    const { staged, unstaged } = parsePorcelain(output)

    expect(staged).toEqual([
      { path: 'staged.ts', index: 'M', worktree: '', untracked: false },
    ])
    expect(unstaged).toEqual([
      { path: 'unstaged.ts', index: '', worktree: 'M', untracked: false },
    ])
  })

  it('keeps a file edited after staging in the staged list alone', () => {
    const { staged, unstaged } = parsePorcelain(`MM both.ts${NUL}`)

    expect(staged.map(change => change.path)).toEqual(['both.ts'])
    expect(staged[0]?.index).toBe('M')
    expect(unstaged).toEqual([])
  })

  it('reports additions, deletions, and conflicts', () => {
    const output = `A  added.ts${NUL}D  gone.ts${NUL}UU conflict.ts${NUL}`
    const { staged, unstaged } = parsePorcelain(output)

    expect(staged).toEqual([
      { path: 'added.ts', index: 'A', worktree: '', untracked: false },
      { path: 'conflict.ts', index: 'U', worktree: 'U', untracked: false },
      { path: 'gone.ts', index: 'D', worktree: '', untracked: false },
    ])
    expect(unstaged).toEqual([])
  })

  it('takes an untracked path as a working-tree change with no letters', () => {
    const { staged, unstaged } = parsePorcelain(`?? new file.txt${NUL}`)

    expect(staged).toEqual([])
    expect(unstaged).toEqual([
      { path: 'new file.txt', index: '', worktree: '', untracked: true },
    ])
  })

  it('consumes the previous path of a rename so it is not a record of its own', () => {
    const output = `R  new name.txt${NUL}old name.txt${NUL} M after.ts${NUL}`
    const { staged, unstaged } = parsePorcelain(output)

    expect(staged).toEqual([
      { path: 'new name.txt', orig: 'old name.txt', index: 'R', worktree: '', untracked: false },
    ])
    expect(unstaged).toEqual([
      { path: 'after.ts', index: '', worktree: 'M', untracked: false },
    ])
  })
})

/** A temporary repository with one base commit and both tracked files edited. */
let repo = ''

/**
 * Run one git command in the test repository and return its stdout.
 * @param args - git arguments.
 * @returns the command's output.
 */
function run(args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/**
 * The working-tree status, one short line per path. Only trailing whitespace is
 * trimmed: the leading space of ` M` is the index column and must survive.
 * @returns `git status --porcelain`, without its final newline.
 */
function status(): string {
  return run(['status', '--porcelain']).trimEnd()
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'dsh-commit-'))
  run(['init', '-q', '-b', 'main'])
  run(['config', 'user.email', 'a@b.c'])
  run(['config', 'user.name', 'A'])
  run(['config', 'core.autocrlf', 'false'])
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  writeFileSync(join(repo, 'b.txt'), 'one\n')
  run(['add', '.'])
  run(['commit', '-q', '-m', 'base'])
  // Both files now have an unstaged edit; a later commit must touch only the
  // one the request names.
  writeFileSync(join(repo, 'a.txt'), 'two\n')
  writeFileSync(join(repo, 'b.txt'), 'two\n')
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('committing chosen paths', () => {
  it('commits the named path and leaves the other edit alone', async () => {
    const outcome = await commitPaths({ root: repo, repo: '', message: 'only a', paths: ['a.txt'], push: false })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.commit).toMatch(/^[0-9a-f]{7,}$/u)
    expect(run(['show', 'HEAD:a.txt'])).toBe('two\n')
    expect(run(['show', 'HEAD:b.txt'])).toBe('one\n')
    expect(status()).toBe(' M b.txt')
  })

  it('commits an untracked path the request names', async () => {
    writeFileSync(join(repo, 'c.txt'), 'new\n')

    const outcome = await commitPaths({ root: repo, repo: '', message: 'add c', paths: ['c.txt'], push: false })

    expect(outcome.ok).toBe(true)
    expect(run(['show', 'HEAD:c.txt'])).toBe('new\n')
  })

  it('refuses a path that leaves the repository and commits nothing', async () => {
    const outcome = await commitPaths({ root: repo, repo: '', message: 'escape', paths: ['../escape.txt'], push: false })

    expect(outcome).toMatchObject({ ok: false })
    expect(status()).toBe(' M a.txt\n M b.txt')
  })

  it('refuses a blank commit message', async () => {
    const outcome = await commitPaths({ root: repo, repo: '', message: '   ', paths: ['a.txt'], push: false })

    expect(outcome.ok).toBe(false)
    expect(status()).toBe(' M a.txt\n M b.txt')
  })
})

describe('reading a workspace of several repositories', () => {
  /**
   * Create a repository with one base commit at `dir`.
   * @param dir - directory to initialise.
   */
  function seed(dir: string): void {
    mkdirSync(dir, { recursive: true })
    const run2 = (args: string[]): void => {
      execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    }
    run2(['init', '-q', '-b', 'main'])
    run2(['config', 'user.email', 'a@b.c'])
    run2(['config', 'user.name', 'A'])
    writeFileSync(join(dir, 'f.txt'), 'one\n')
    run2(['add', '.'])
    run2(['commit', '-q', '-m', 'base'])
  }

  it('reports one working tree per repository, named by its path', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-status-many-'))
    seed(join(workspace, 'app'))
    seed(join(workspace, 'lib'))
    writeFileSync(join(workspace, 'app', 'f.txt'), 'two\n')

    const reply = await readStatuses(workspace)
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

    expect(reply?.repos.map(entry => entry.rel)).toEqual(['app', 'lib'])
    expect(reply?.repos[0]?.unstaged.map(change => change.path)).toEqual(['f.txt'])
    expect(reply?.repos[1]?.unstaged).toEqual([])
  })

  it('reports the workspace itself as the single repository when it is one', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-status-one-'))
    seed(workspace)

    const reply = await readStatuses(workspace)
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

    expect(reply?.repos).toHaveLength(1)
    expect(reply?.repos[0]?.rel).toBe('')
    expect(reply?.repos[0]?.repoName).toBe(workspace.split(/[\\/]/u).at(-1))
  })

  it('answers nothing for a workspace that holds no repository', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-status-none-'))

    const reply = await readStatuses(workspace)
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

    expect(reply).toBeUndefined()
  })

  it('commits in the repository the request names, not in its neighbour', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-status-pick-'))
    seed(join(workspace, 'app'))
    seed(join(workspace, 'lib'))
    writeFileSync(join(workspace, 'app', 'f.txt'), 'app edit\n')
    writeFileSync(join(workspace, 'lib', 'f.txt'), 'lib edit\n')

    const outcome = await commitPaths({ root: workspace, repo: 'lib', message: 'only lib', paths: ['f.txt'], push: false })
    const appHead = execFileSync('git', ['show', 'HEAD:f.txt'], { cwd: join(workspace, 'app'), encoding: 'utf8' })
    const libHead = execFileSync('git', ['show', 'HEAD:f.txt'], { cwd: join(workspace, 'lib'), encoding: 'utf8' })
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

    expect(outcome.ok).toBe(true)
    expect(appHead).toBe('one\n')
    expect(libHead).toBe('lib edit\n')
  })

  it('refuses a repository path that climbs out of the workspace', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-status-escape-'))
    seed(join(workspace, 'app'))

    const outcome = await commitPaths({ root: workspace, repo: '../app', message: 'x', paths: ['f.txt'], push: false })
    rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })

    expect(outcome).toMatchObject({ ok: false })
  })
})
