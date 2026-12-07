/**
 * The git-history snapshot the Host publishes is the only data the panel draws,
 * so the parser has to reject anything that is not shaped like one rather than
 * hand the panel a half-built history.
 */
import { describe, expect, it } from 'vitest'
import { parseSnapshot } from '../src/client/panels/githistory/snapshot.ts'

const valid = {
  root: 'D:/repo',
  head: 'main',
  takenAt: '2026-12-07T09:00:00.000Z',
  commits: [
    { id: 'a'.repeat(40), parents: [], msg: 'init', author: 'Alice', date: '2026-11-02 09:12', refs: ['HEAD -> main'] },
  ],
}

describe('the git-history snapshot parser', () => {
  it('accepts a snapshot the Host wrote', () => {
    const parsed = parseSnapshot(JSON.stringify(valid))

    expect(parsed?.head).toBe('main')
    expect(parsed?.commits).toHaveLength(1)
    expect(parsed?.commits[0]?.msg).toBe('init')
  })

  it('rejects text that is not JSON', () => {
    expect(parseSnapshot('not json')).toBeUndefined()
  })

  it('rejects an object missing the fields the panel needs', () => {
    expect(parseSnapshot(JSON.stringify({ root: 'D:/repo' }))).toBeUndefined()
    expect(parseSnapshot(JSON.stringify({ ...valid, commits: 'nope' }))).toBeUndefined()
  })

  it('drops commits that carry no id rather than drawing empty nodes', () => {
    const parsed = parseSnapshot(JSON.stringify({
      ...valid,
      commits: [...valid.commits, { msg: 'broken' }],
    }))

    expect(parsed?.commits).toHaveLength(1)
  })
})
