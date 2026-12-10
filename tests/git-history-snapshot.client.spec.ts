/**
 * The scan reply is the only data the panel draws, so the parser has to reject
 * anything that is not shaped like one rather than hand the panel a half-built
 * history.
 */
import { describe, expect, it } from 'vitest'
import { parseIndex, parseSnapshot } from '../src/client/panels/githistory/snapshot.ts'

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
