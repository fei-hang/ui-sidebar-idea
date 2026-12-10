/**
 * The branch route is what the branch column reads when the reader clicks a
 * branch that is not checked out, so it is exercised end to end: the Host
 * mounts its routes on a stand-in web server, the request goes in as a URL, and
 * the answer has to be something the panel can actually parse.
 *
 * This exists because the reply was once handed to the value-shaped parser
 * instead of the text-shaped one: every click answered 200 with a perfectly
 * good snapshot and the panel still said the format was unrecognised.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host/git-history.ts'
import { parseSnapshotText } from '../src/client/panels/githistory/snapshot.ts'

/** One mounted route, keyed by its path. */
type Handler = (req: unknown, res: unknown) => void

const routes = new Map<string, Handler>()
let base = ''
let repo = ''

/**
 * Mount the Host half on a stand-in context.
 */
function mount(): void {
  const ctx = {
    effect: (fn: () => unknown) => fn(),
    logger: { warn: () => {} },
    get: () => undefined,
    webServer: {
      protocol: 'http:',
      register: (route: { path: string; handler: Handler }) => {
        routes.set(route.path, route.handler)
        return () => {}
      },
    },
  }
  apply(ctx as never)
}

/**
 * Send one request through a mounted route.
 * @param path - the route to call.
 * @param url - its URL, with a query string.
 * @returns the status and body the handler answered with.
 */
function call(path: string, url: string): Promise<{ status: number; body: string }> {
  const handler = routes.get(path)
  if (handler === undefined) throw new Error('route not mounted: ' + path)
  return new Promise((done) => {
    let status = 0
    const res = {
      writeHead: (code: number) => { status = code },
      end: (body: string) => { done({ status, body }) },
    }
    handler({ url, on: () => {} }, res)
  })
}

beforeAll(() => {
  mount()
  base = mkdtempSync(join(tmpdir(), 'dsh-route-'))
  repo = join(base, 'repo')
  mkdirSync(repo, { recursive: true })
  const run = (args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  run(['init', '-q', '-b', 'main'])
  run(['config', 'user.email', 'a@b.c'])
  run(['config', 'user.name', 'A'])
  writeFileSync(join(repo, 'a.txt'), 'a')
  run(['add', '.'])
  run(['commit', '-q', '-m', 'one'])
  run(['checkout', '-q', '-b', 'topic'])
  writeFileSync(join(repo, 'b.txt'), 'b')
  run(['add', '.'])
  run(['commit', '-q', '-m', 'two'])
  run(['checkout', '-q', 'main'])
})

afterAll(() => { rmSync(base, { recursive: true, force: true }) })

describe('the branch route', () => {
  it('answers a snapshot the panel can parse', async () => {
    const url = '?root=' + encodeURIComponent(base) + '&repo=repo&rev=topic'
    const answer = await call('/_sidebar-idea/git-history/branch', url)

    expect(answer.status).toBe(200)
    const snapshot = parseSnapshotText(answer.body)
    expect(snapshot).toBeDefined()
    expect(snapshot?.rev).toBe('topic')
    expect(snapshot?.head).toBe('main')
    expect(snapshot?.commits[0]?.msg).toBe('two')
  })

  it('answers 404 for a branch that does not exist', async () => {
    const url = '?root=' + encodeURIComponent(base) + '&repo=repo&rev=nope'
    const answer = await call('/_sidebar-idea/git-history/branch', url)

    expect(answer.status).toBe(404)
  })

  it('answers 400 when the request names no workspace', async () => {
    const answer = await call('/_sidebar-idea/git-history/branch', '?repo=repo&rev=topic')

    expect(answer.status).toBe(400)
  })
})
