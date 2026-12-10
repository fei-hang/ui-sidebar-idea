/**
 * The scan reply is the only data the panel draws, so the parser has to reject
 * anything that is not shaped like one rather than hand the panel a half-built
 * history.
 */
import { describe, expect, it } from 'vitest'
import { parseBranch, parseIndex, parseSnapshot } from '../src/client/panels/githistory/snapshot.ts'

const commit = {
  id: 'a'.repeat(40),
  parents: [],
  msg: 'init',
  author: 'Alice',
  date: '2026-11-02 09:12',
  refs: ['main'],
}

const snapshot = { root: 'D:/repo', head: 'main', takenAt: '2026-12-07T09:00:00.000Z', commits: [commit] }

describe('the scan reply parser', () => {
  it('accepts a reply the Host sent', () => {
    const index = parseIndex(JSON.stringify({
      workspace: 'D:/repo',
      takenAt: '2026-12-07T09:00:00.000Z',
      repos: [
        { root: '', name: 'repo', snapshot },
        { root: 'packages/a', name: 'a', snapshot: { ...snapshot, root: 'D:/repo/packages/a', head: 'dev' } },
      ],
    }))

    expect(index?.repos).toHaveLength(2)
    expect(index?.repos[1]?.root).toBe('packages/a')
    expect(index?.repos[1]?.snapshot.head).toBe('dev')
  })

  it('rejects a body that is not JSON or not shaped like a reply', () => {
    expect(parseIndex('nope')).toBeUndefined()
    expect(parseIndex(JSON.stringify({ repos: [] }))).toBeUndefined()
    expect(parseIndex(JSON.stringify({ workspace: 'D:/repo' }))).toBeUndefined()
  })

  it('drops a repository whose history is missing rather than drawing an empty one', () => {
    const index = parseIndex(JSON.stringify({
      workspace: 'D:/repo',
      takenAt: '2026-12-07T09:00:00.000Z',
      repos: [{ root: '', name: 'repo', snapshot }, { root: 'broken', name: 'broken' }],
    }))

    expect(index?.repos).toHaveLength(1)
  })

  it('accepts a snapshot and rejects one missing the fields the panel needs', () => {
    expect(parseSnapshot(snapshot)?.commits).toHaveLength(1)
    expect(parseSnapshot({ root: 'D:/repo' })).toBeUndefined()
    expect(parseSnapshot({ ...snapshot, commits: 'nope' })).toBeUndefined()
  })

  it('drops commits that carry no id rather than drawing empty nodes', () => {
    const parsed = parseSnapshot({ ...snapshot, commits: [commit, { msg: 'broken' }] })

    expect(parsed?.commits).toHaveLength(1)
  })

  it('fills in the fields a commit is missing instead of rejecting the commit', () => {
    const parsed = parseSnapshot({ ...snapshot, commits: [{ id: 'b'.repeat(40) }] })

    expect(parsed?.commits[0]).toEqual({
      id: 'b'.repeat(40), parents: [], msg: '', author: '', date: '', refs: [],
    })
  })
})

describe('the branch list in a snapshot', () => {
  const branches = [
    { name: 'main', remote: false, current: true, ahead: 2, behind: 0 },
    { name: 'origin/main', remote: true, current: false, ahead: 0, behind: 3 },
    { name: 'origin/HEAD', remote: true, current: false },
  ]

  it('keeps every branch and fills in the counters a reply leaves out', () => {
    const parsed = parseSnapshot({ ...snapshot, rev: 'main', branches })

    expect(parsed?.branches).toHaveLength(3)
    expect(parsed?.branches[0]).toEqual({ name: 'main', remote: false, current: true, ahead: 2, behind: 0 })
    expect(parsed?.branches[2]).toEqual({ name: 'origin/HEAD', remote: true, current: false, ahead: 0, behind: 0 })
  })

  it('drops a branch with no name rather than drawing a blank row', () => {
    const parsed = parseSnapshot({ ...snapshot, branches: [...branches, { remote: true }] })

    expect(parsed?.branches).toHaveLength(3)
  })

  it('falls back to the checked-out branch when the reply names no revision', () => {
    expect(parseSnapshot(snapshot)?.rev).toBe('main')
  })

  it('reads a reply that carries no branch list at all', () => {
    expect(parseSnapshot(snapshot)?.branches).toEqual([])
  })

  it('rejects a branch that is not shaped like one', () => {
    expect(parseBranch({ name: '' })).toBeUndefined()
    expect(parseBranch(null)).toBeUndefined()
    expect(parseBranch({ name: 'x', ahead: -1 })?.ahead).toBe(0)
  })
})

