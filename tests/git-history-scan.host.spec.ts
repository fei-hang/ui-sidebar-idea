/**
 * The workspace scan is what decides which repositories the panel can show, so
 * it is exercised against real git repositories in a temporary directory: the
 * depth limit, the stop-at-a-repository rule, and the fact that a scan leaves
 * the workspace exactly as it found it.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanWorkspace } from '../src/host/git-history.ts'

let base = ''

function repo(dir: string, subject: string): void {
  mkdirSync(dir, { recursive: true })
  const run = (args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  run(['init', '-q', '-b', 'main'])
  run(['config', 'user.email', 'a@b.c'])
  run(['config', 'user.name', 'A'])
  writeFileSync(join(dir, 'f.txt'), subject)
  run(['add', '.'])
  run(['commit', '-q', '-m', subject])
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'dsh-scan-'))
  repo(join(base, 'l1', 'l2', 'l3'), 'level3')
  repo(join(base, 'l1', 'l2', 'l3', 'nested'), 'inside')
  repo(join(base, 'deep', 'x', 'y', 'z'), 'level4')
  repo(join(base, 'node_modules', 'pkg'), 'skipped')
  repo(join(base, 'two'), 'level1')
})

afterAll(() => { rmSync(base, { recursive: true, force: true }) })

describe('the workspace scan', () => {
  it('finds repositories up to three levels and stops inside one', async () => {
    const index = await scanWorkspace(base, true)
    const roots = index.repos.map(entry => entry.root).sort()

    expect(roots).toEqual(['l1/l2/l3', 'two'])
    expect(index.repos.every(entry => entry.snapshot.commits.length === 1)).toBe(true)
    expect(index.repos.find(entry => entry.root === 'l1/l2/l3')?.snapshot.commits[0]?.msg).toBe('level3')
  })

  it('writes nothing into the workspace', async () => {
    await scanWorkspace(base, true)

    expect(existsSync(join(base, '.dsh'))).toBe(false)
    expect(readdirSync(base).sort()).toEqual(['deep', 'l1', 'node_modules', 'two'])
  })

  it('answers from memory when the answer is still fresh', async () => {
    const first = await scanWorkspace(base, true)
    const second = await scanWorkspace(base)

    expect(second).toBe(first)
  })

  it('scans again when forced', async () => {
    const first = await scanWorkspace(base, true)
    const second = await scanWorkspace(base, true)

    expect(second).not.toBe(first)
    expect(second.repos.length).toBe(first.repos.length)
  })

  it('answers an empty workspace with an empty list', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'dsh-empty-'))
    const index = await scanWorkspace(empty, true)
    rmSync(empty, { recursive: true, force: true })

    expect(index.repos).toEqual([])
  })
})
