// @vitest-environment jsdom
/** The watch set follows exactly the directories the tree is drawing. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDirectoryWatchSet, type DirectoryFollower } from '../src/client/panels/files/watch.ts'

const SESSION = 'session-1'

/**
 * Build a follower whose streams the test drives by hand.
 * @returns the follower, the streams it opened, and a way to push a change.
 */
function followerOf(): {
  follow: DirectoryFollower
  opened: { path: string; signal: AbortSignal }[]
  push: (path: string, frame: { kind?: string }) => void
} {
  const opened: { path: string; signal: AbortSignal }[] = []
  const queues = new Map<string, ((frame: { kind?: string }) => void)[]>()
  const follow: DirectoryFollower = (sessionId, path, signal) => {
    opened.push({ path, signal })
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise((resolve) => {
          const waiters = queues.get(path) ?? []
          waiters.push((frame) => {
            if (signal.aborted) {
              resolve({ done: true, value: undefined })
              return
            }
            resolve({ done: false, value: frame })
          })
          queues.set(path, waiters)
          signal.addEventListener('abort', () => {
            resolve({ done: true, value: undefined })
          }, { once: true })
        }),
      }),
    }
  }
  return {
    follow,
    opened,
    push: (path, frame) => {
      const waiters = queues.get(path) ?? []
      const next = waiters.shift()
      queues.set(path, waiters)
      next?.(frame)
    },
  }
}

/**
 * Let queued microtasks and the settling timer run.
 * @param ms - how long to advance the clock.
 */
async function settle(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createDirectoryWatchSet', () => {
  it('watches the directories it is synced with, and only those', () => {
    vi.useFakeTimers()
    const follower = followerOf()
    const set = createDirectoryWatchSet({ follow: follower.follow, onChange: () => {} })
    set.sync(SESSION, ['C:/w', 'C:/w/src'])
    expect(follower.opened.map(entry => entry.path)).toEqual(['C:/w', 'C:/w/src'])
    set.sync(SESSION, ['C:/w'])
    expect(follower.opened[1]?.signal.aborted).toBe(true)
    set.dispose()
    expect(follower.opened[0]?.signal.aborted).toBe(true)
  })

  it('reports one relist for a burst of changes, after it settles', async () => {
    vi.useFakeTimers()
    const follower = followerOf()
    const changed: string[] = []
    const set = createDirectoryWatchSet({ follow: follower.follow, onChange: (path) => { changed.push(path) } })
    set.sync(SESSION, ['C:/w'])
    follower.push('C:/w', { kind: 'ready' })
    await settle(200)
    expect(changed).toEqual([])
    follower.push('C:/w', { kind: 'change' })
    follower.push('C:/w', { kind: 'change' })
    follower.push('C:/w', { kind: 'change' })
    await settle(200)
    expect(changed).toEqual(['C:/w'])
    set.dispose()
  })

  it('drops a pending relist when the directory leaves the tree', async () => {
    vi.useFakeTimers()
    const follower = followerOf()
    const changed: string[] = []
    const set = createDirectoryWatchSet({ follow: follower.follow, onChange: (path) => { changed.push(path) } })
    set.sync(SESSION, ['C:/w', 'C:/w/src'])
    follower.push('C:/w/src', { kind: 'change' })
    set.sync(SESSION, ['C:/w'])
    await settle(200)
    expect(changed).toEqual([])
    set.dispose()
  })

  it('stops retrying a watch the Host refused', async () => {
    vi.useFakeTimers()
    let opened = 0
    const set = createDirectoryWatchSet({
      follow: () => {
        opened += 1
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(new Error('watch-unsupported')),
          }),
        }
      },
      onChange: () => {},
    })
    set.sync(SESSION, ['C:/w'])
    await settle(5000)
    expect(opened).toBe(1)
    set.dispose()
  })

  it('drops every watch when the Session changes', () => {
    vi.useFakeTimers()
    const follower = followerOf()
    const set = createDirectoryWatchSet({ follow: follower.follow, onChange: () => {} })
    set.sync(SESSION, ['C:/w'])
    set.sync('session-2', ['C:/other'])
    expect(follower.opened[0]?.signal.aborted).toBe(true)
    expect(follower.opened[1]?.path).toBe('C:/other')
    set.dispose()
  })
})
