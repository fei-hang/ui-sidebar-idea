/**
 * Branch listing and branch operations are what the branch column drives, so
 * they are exercised against real repositories: the list has to separate local
 * from remote-tracking branches and report drift, and an operation has to leave
 * the working tree in the state it promised.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectHistory, runBranchAction } from '../src/host/git-history.ts'

let base = ''
let repo = ''
let other = ''

/**
 * Run git in a directory, failing the test when it fails.
 * @param dir - working directory.
 * @param args - git arguments.
 * @returns stdout.
 */
function run(dir: string, args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
}

/**
 * Create a commit in a repository.
 * @param dir - the repository.
 * @param subject - file content and commit subject.
 */
function commit(dir: string, subject: string): void {
  writeFileSync(join(dir, subject + '.txt'), subject)
  run(dir, ['add', '.'])
  run(dir, ['commit', '-q', '-m', subject])
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'dsh-branch-'))
  // A bare "remote" beside the clone, so a remote-tracking branch exists.
  const remote = join(base, 'remote.git')
  mkdirSync(remote, { recursive: true })
  run(remote, ['init', '-q', '--bare', '-b', 'main'])

  repo = join(base, 'repo')
  mkdirSync(repo, { recursive: true })
  run(repo, ['init', '-q', '-b', 'main'])
  run(repo, ['config', 'user.email', 'a@b.c'])
  run(repo, ['config', 'user.name', 'A'])
  commit(repo, 'first')
  run(repo, ['remote', 'add', 'origin', remote])
  run(repo, ['push', '-q', '-u', 'origin', 'main'])

  // A local branch with no remote counterpart, and one that does.
  run(repo, ['checkout', '-q', '-b', 'topic'])
  commit(repo, 'topic')
  run(repo, ['push', '-q', '-u', 'origin', 'topic'])
  run(repo, ['checkout', '-q', '-b', 'local-only'])
  commit(repo, 'local')
  run(repo, ['checkout', '-q', 'main'])

  other = join(base, 'other')
  mkdirSync(other, { recursive: true })
  run(other, ['init', '-q', '-b', 'main'])
  run(other, ['config', 'user.email', 'a@b.c'])
  run(other, ['config', 'user.name', 'A'])
  commit(other, 'other')
})

afterAll(() => { rmSync(base, { recursive: true, force: true }) })

describe('the branch list', () => {
  it('separates local from remote-tracking branches and marks the checked-out one', async () => {
    const snapshot = await collectHistory(repo)

    expect(snapshot).toBeDefined()
    const local = snapshot?.branches.filter(branch => !branch.remote).map(branch => branch.name).sort()
    const remote = snapshot?.branches.filter(branch => branch.remote).map(branch => branch.name).sort()

    expect(local).toEqual(['local-only', 'main', 'topic'])
    expect(remote).toEqual(['origin/main', 'origin/topic'])
    expect(snapshot?.branches.find(branch => branch.current)?.name).toBe('main')
  })

  it('reads another branch without checking it out', async () => {
    const snapshot = await collectHistory(repo, 'topic')

    expect(snapshot?.rev).toBe('topic')
    expect(snapshot?.head).toBe('main')
    expect(snapshot?.commits[0]?.msg).toBe('topic')
  })
})

describe('branch operations', () => {
  it('checks a local branch out', async () => {
    const result = await runBranchAction(repo, 'checkout', 'topic')

    expect(result.ok).toBe(true)
    expect(run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('topic')
    await runBranchAction(repo, 'checkout', 'main')
  })

  it('refuses a branch that does not exist', async () => {
    const result = await runBranchAction(repo, 'checkout', 'nope')

    expect(result.ok).toBe(false)
  })

  it('creates a branch from the current one and checks it out', async () => {
    const result = await runBranchAction(repo, 'create', 'feature')

    expect(result.ok).toBe(true)
    expect(run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('feature')
    await runBranchAction(repo, 'checkout', 'main')
  })

  it('reports a failure instead of throwing when the new name is taken', async () => {
    const result = await runBranchAction(repo, 'create', 'topic')

    expect(result.ok).toBe(false)
    expect(result.message).not.toBe('')
  })

  it('updates a branch with a rebase', async () => {
    // A commit on the remote that the local branch does not have yet.
    run(other, ['remote', 'add', 'origin', join(base, 'remote.git')])
    run(other, ['fetch', '-q', 'origin'])
    run(other, ['checkout', '-q', '-B', 'main', 'origin/main'])
    commit(other, 'upstream')
    run(other, ['push', '-q', 'origin', 'main'])

    const result = await runBranchAction(repo, 'update', 'main')

    expect(result.ok).toBe(true)
    // A rebase adds no merge commit, so the branch is level with its upstream.
    expect(run(repo, ['rev-list', '--count', 'origin/main..main']).trim()).toBe('0')
  })
})

describe('branch operations from a chosen row', () => {
  it('creates a branch from the branch that was clicked, not from HEAD', async () => {
    run(repo, ['checkout', '-q', 'main'])
    // `topic` is one commit ahead of `main`; a branch made from it has to carry
    // that commit, which is what makes the menu's label true.
    const result = await runBranchAction(repo, 'create', 'from-topic', 'topic')

    expect(result.ok).toBe(true)
    expect(run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('from-topic')
    expect(run(repo, ['rev-list', '--count', 'main..from-topic']).trim()).toBe('1')
    await runBranchAction(repo, 'checkout', 'main')
  })

  it('updates the checked-out branch without switching away from it', async () => {
    run(other, ['fetch', '-q', 'origin'])
    run(other, ['checkout', '-q', '-B', 'main', 'origin/main'])
    commit(other, 'upstream-again')
    run(other, ['push', '-q', 'origin', 'main'])

    const before = run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    const result = await runBranchAction(repo, 'update', 'main')

    expect(result.ok).toBe(true)
    expect(before).toBe('main')
    expect(run(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('main')
    expect(run(repo, ['rev-list', '--count', 'origin/main..main']).trim()).toBe('0')
  })

  it('reports a missing branch instead of guessing one', async () => {
    const result = await runBranchAction(repo, 'update', 'no-such-branch')

    expect(result.ok).toBe(false)
    expect(result.message).not.toBe('')
  })
})
