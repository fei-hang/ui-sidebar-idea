/**
 * The status parser decides which paths reach the staged and unstaged lists,
 * and `git status --porcelain -z` is subtle enough to deserve a plain unit
 * test: the two lists are a partition (staged wins), a rename carries a second
 * NUL-terminated field, and untracked paths have no index or worktree letter.
 *
 * The commit route is checked against a real temporary repository: what matters
 * is that it commits the named paths and leaves every other change alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitPaths, parsePorcelain } from '../src/host/git-status.ts'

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
    const outcome = await commitPaths({ root: repo, message: 'only a', paths: ['a.txt'], push: false })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.commit).toMatch(/^[0-9a-f]{7,}$/u)
    expect(run(['show', 'HEAD:a.txt'])).toBe('two\n')
    expect(run(['show', 'HEAD:b.txt'])).toBe('one\n')
    expect(status()).toBe(' M b.txt')
  })

  it('commits an untracked path the request names', async () => {
    writeFileSync(join(repo, 'c.txt'), 'new\n')

    const outcome = await commitPaths({ root: repo, message: 'add c', paths: ['c.txt'], push: false })

    expect(outcome.ok).toBe(true)
    expect(run(['show', 'HEAD:c.txt'])).toBe('new\n')
  })

  it('refuses a path that leaves the repository and commits nothing', async () => {
    const outcome = await commitPaths({ root: repo, message: 'escape', paths: ['../escape.txt'], push: false })

    expect(outcome).toMatchObject({ ok: false })
    expect(status()).toBe(' M a.txt\n M b.txt')
  })

  it('refuses a blank commit message', async () => {
    const outcome = await commitPaths({ root: repo, message: '   ', paths: ['a.txt'], push: false })

    expect(outcome.ok).toBe(false)
    expect(status()).toBe(' M a.txt\n M b.txt')
  })
})
