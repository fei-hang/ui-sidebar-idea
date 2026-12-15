/**
 * The panel trusts the Host to have split the index from the working tree, but
 * it still has to reject a reply that is not a status snapshot. These tests
 * cover the accepted shape and the entries the parser drops rather than draws
 * as empty rows.
 */
import { describe, expect, it } from 'vitest'
import { parseCommitAnswer, parseStatus, parseStatusReply } from '../src/client/panels/gitstatus/status.ts'

describe('the status snapshot parser', () => {
  it('reads the snapshot the Host sends', () => {
    const body = JSON.stringify({
      repo: 'D:/work/project',
      repoName: 'project',
      head: 'main',
      staged: [
        { path: 'src/a.ts', absolute: 'D:/work/project/src/a.ts', index: 'M', worktree: '', untracked: false },
      ],
      unstaged: [
        { path: 'src/b.ts', absolute: 'D:/work/project/src/b.ts', index: '', worktree: 'M', untracked: false },
        { path: 'new.txt', absolute: 'D:/work/project/new.txt', index: '', worktree: '', untracked: true },
      ],
      takenAt: '2026-12-11T00:00:00.000Z',
    })

    const snapshot = parseStatus(body)

    expect(snapshot?.repoName).toBe('project')
    expect(snapshot?.staged.map(change => change.path)).toEqual(['src/a.ts'])
    expect(snapshot?.unstaged.map(change => change.path)).toEqual(['src/b.ts', 'new.txt'])
    expect(snapshot?.unstaged[1]?.untracked).toBe(true)
  })

  it('drops changes that carry no path or no absolute path', () => {
    const body = JSON.stringify({
      repo: 'D:/work/project',
      head: 'main',
      staged: [
        { index: 'M', worktree: '', untracked: false },
        { path: 'src/a.ts', index: 'M', worktree: '', untracked: false },
        { path: 'src/b.ts', absolute: '', index: 'M', worktree: '', untracked: false },
      ],
      unstaged: [],
    })

    const snapshot = parseStatus(body)

    expect(snapshot?.staged).toEqual([])
  })

  it('falls back to the repository path when no name is sent', () => {
    const snapshot = parseStatus(JSON.stringify({ repo: 'D:/work/project', head: 'main' }))

    expect(snapshot?.repoName).toBe('D:/work/project')
    expect(snapshot?.staged).toEqual([])
    expect(snapshot?.unstaged).toEqual([])
  })

  it('rejects a body that is not a snapshot', () => {
    expect(parseStatus('not json')).toBeUndefined()
    expect(parseStatus('null')).toBeUndefined()
    expect(parseStatus(JSON.stringify({ head: 'main' }))).toBeUndefined()
  })
})

describe('the status reply parser', () => {
  it('reads one snapshot per repository, keeping the path that names each', () => {
    const body = JSON.stringify({
      workspace: 'D:/work',
      takenAt: '2026-12-11T00:00:00.000Z',
      repos: [
        { repo: 'D:/work/app', repoName: 'app', rel: 'app', head: 'main', staged: [], unstaged: [] },
        { repo: 'D:/work/lib', repoName: 'lib', rel: 'lib', head: 'dev', staged: [], unstaged: [] },
      ],
    })

    const reply = parseStatusReply(body)

    expect(reply?.workspace).toBe('D:/work')
    expect(reply?.repos.map(entry => entry.rel)).toEqual(['app', 'lib'])
    expect(reply?.repos[1]?.head).toBe('dev')
  })

  it('drops a repository whose snapshot cannot be drawn', () => {
    const body = JSON.stringify({
      workspace: 'D:/work',
      repos: [
        { head: 'main' },
        { repo: 'D:/work/app', rel: 'app', head: 'main' },
      ],
    })

    const reply = parseStatusReply(body)

    expect(reply?.repos).toHaveLength(1)
    expect(reply?.repos[0]?.rel).toBe('app')
  })

  it('answers an empty list for a workspace with no repository, and rejects other bodies', () => {
    expect(parseStatusReply(JSON.stringify({ workspace: 'D:/work', repos: [] }))?.repos).toEqual([])
    expect(parseStatusReply('not json')).toBeUndefined()
    expect(parseStatusReply(JSON.stringify({ repos: [] }))).toBeUndefined()
  })
})

describe('the commit answer parser', () => {
  it('reads a commit that landed', () => {
    const answer = parseCommitAnswer(JSON.stringify({ ok: true, commit: 'abc1234', pushed: true }))

    expect(answer).toEqual({ ok: true, commit: 'abc1234', pushed: true })
  })

  it('keeps a push failure beside a commit that still landed', () => {
    const answer = parseCommitAnswer(JSON.stringify({
      ok: true, commit: 'abc1234', pushed: false, pushError: 'no upstream branch',
    }))

    expect(answer).toMatchObject({ ok: true, commit: 'abc1234', pushed: false, pushError: 'no upstream branch' })
  })

  it('turns the Host failure into the line the panel prints', () => {
    const answer = parseCommitAnswer(JSON.stringify({ ok: false, error: 'git commit failed: nothing to commit' }))

    expect(answer).toEqual({ ok: false, message: 'git commit failed: nothing to commit' })
  })

  it('rejects a body that is not a commit answer', () => {
    expect(parseCommitAnswer('not json')).toBeUndefined()
    expect(parseCommitAnswer('null')).toBeUndefined()
    expect(parseCommitAnswer(JSON.stringify({ ok: true }))).toBeUndefined()
  })
})
