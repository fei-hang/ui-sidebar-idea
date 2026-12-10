/**
 * Host half of the file tree's write actions: rename, new folder, new file.
 *
 * The browser cannot touch the disk, so these three land here. The route takes
 * one small JSON request and answers with a code rather than a stack trace, so
 * the panel can say what went wrong in the reader's own words.
 *
 * Only the shape of a request is enforced, not a sandbox: the path must stay
 * inside the workspace root it was given, and a name must be one path segment
 * with no separators and no `.`/`..`. Nothing is ever overwritten — an existing
 * destination is refused instead of clobbered, which is what makes a rename
 * that loses its target impossible.
 *
 * Node builtins are imported lazily and typed locally, the same way the
 * git-history route does it: this package carries no `@types/node`.
 */
import type { Context } from '@deepseek-ai/cordis'

/** Required Host service: the route carrier. */
export const inject = ['webServer']

/** The route the Client asks for a file mutation on. */
export const MUTATE_PATH = '/_sidebar-idea/files/mutate'

/** How much request body one mutation may carry, in bytes. */
const MAX_BODY_BYTES = 8192

/** Which mutation a request asks for. */
export type MutationOp = 'rename' | 'mkdir' | 'createFile'

/** One mutation as the Client sends it. */
export interface MutationRequest {
  /** The mutation to perform. */
  readonly op: MutationOp
  /** The workspace root, which the paths below must stay inside. */
  readonly root: string
  /** The target: the entry to rename, or the directory the new entry goes in. */
  readonly path: string
  /** The new name, one path segment; unused by nothing else. */
  readonly name: string
}

/** The answer the Client gets. */
export type MutationAnswer =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly code: MutationFailureCode; readonly message: string }

/** Why a mutation was refused. */
export type MutationFailureCode =
  | 'bad-request'
  | 'outside-workspace'
  | 'exists'
  | 'not-found'
  | 'failed'

/** The slice of the request this route reads. */
interface MutateRequest {
  /** Request URL; only the method and body matter. */
  readonly url?: string
  /** Request method. */
  readonly method?: string
  /** The body, iterated as bytes. */
  readonly [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array>
}

/** The slice of the response this route writes. */
interface MutateResponse {
  writeHead: (status: number, headers: Record<string, string>) => void
  end: (body?: string) => void
}

/** The slice of `webServer` this module uses. */
interface WebServerLike {
  readonly protocol?: string
  register: (route: {
    kind: 'exact'
    path: string
    handler: (req: MutateRequest, res: MutateResponse) => void
  }) => () => void
}

/** The slice of `node:fs/promises` this module uses. */
interface FsPromisesModule {
  mkdir: (path: string, options: { recursive: boolean }) => Promise<string | undefined>
  writeFile: (path: string, data: string, options: { encoding: 'utf8'; flag: 'wx' }) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  access: (path: string) => Promise<void>
}

/** The slice of `node:path` this module uses. */
interface PathModule {
  join: (...parts: string[]) => string
  dirname: (path: string) => string
  resolve: (...parts: string[]) => string
  relative: (from: string, to: string) => string
  isAbsolute: (path: string) => boolean
}

/**
 * Reject a name that is not exactly one path segment.
 * @param name - the name the request carried.
 * @returns the trimmed name.
 * @throws {Error} when the name is empty, a dot entry, or carries a separator.
 */
function segmentOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === '..'
    || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Failure('bad-request', 'name must be one path segment')
  }
  return trimmed
}

/** One refused mutation, carrying the code the Client branches on. */
class Failure extends Error {
  readonly code: MutationFailureCode

  /**
   * @param code - why the mutation was refused.
   * @param message - one sentence the panel can show.
   */
  constructor(code: MutationFailureCode, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Read and parse the request body.
 * @param req - the request face.
 * @returns the parsed request.
 * @throws {Failure} when the body is missing, oversized, or not this shape.
 */
async function bodyOf(req: MutateRequest): Promise<MutationRequest> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Failure('bad-request', 'request body too large')
    chunks.push(chunk)
  }
  // Decoded through TextDecoder rather than Buffer: this package carries no
  // `@types/node`, and the standard decoder is in the base library.
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  const text = new TextDecoder('utf-8').decode(merged)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Failure('bad-request', 'request body is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Failure('bad-request', 'request body is not a mutation')
  const value = parsed as Partial<MutationRequest>
  if (value.op !== 'rename' && value.op !== 'mkdir' && value.op !== 'createFile') {
    throw new Failure('bad-request', 'unknown operation')
  }
  if (typeof value.root !== 'string' || typeof value.path !== 'string' || typeof value.name !== 'string') {
    throw new Failure('bad-request', 'request body is not a mutation')
  }
  return { op: value.op, root: value.root, path: value.path, name: value.name }
}

/**
 * Resolve one path and prove it stays inside the workspace root.
 * @param path - the path the request named.
 * @param root - the workspace root.
 * @param pathModule - the path helpers.
 * @returns the resolved absolute path.
 * @throws {Failure} when the path resolves outside the root.
 */
function insideOf(path: string, root: string, pathModule: PathModule): string {
  const resolved = pathModule.resolve(path)
  const base = pathModule.resolve(root)
  const relative = pathModule.relative(base, resolved)
  if (relative.startsWith('..') || pathModule.isAbsolute(relative)) {
    throw new Failure('outside-workspace', 'path is outside the workspace')
  }
  return resolved
}

/**
 * Prove a destination is free.
 * @param path - the path to test.
 * @param fsModule - the filesystem helpers.
 * @throws {Failure} when something already sits there.
 */
async function assertFree(path: string, fsModule: FsPromisesModule): Promise<void> {
  try {
    await fsModule.access(path)
  } catch {
    return
  }
  throw new Failure('exists', 'destination already exists')
}

/**
 * Perform one mutation.
 * @param request - the parsed request.
 * @returns the path that now exists.
 * @throws {Failure} when the mutation was refused.
 */
export async function mutate(request: MutationRequest): Promise<string> {
  const fs = await import('node:fs/promises') as unknown as FsPromisesModule
  const pathModule = await import('node:path') as unknown as PathModule
  const name = segmentOf(request.name)
  const target = insideOf(request.path, request.root, pathModule)
  if (request.op === 'rename') {
    const destination = pathModule.join(pathModule.dirname(target), name)
    if (destination === target) return target
    await assertFree(destination, fs)
    await fs.rename(target, destination).catch((error: unknown) => {
      const code = (error as { code?: string }).code
      if (code === 'ENOENT') throw new Failure('not-found', 'source no longer exists')
      throw new Failure('failed', error instanceof Error ? error.message : String(error))
    })
    return destination
  }
  if (request.op === 'mkdir') {
    const created = pathModule.join(target, name)
    await assertFree(created, fs)
    await fs.mkdir(created, { recursive: false }).catch((error: unknown) => {
      throw new Failure('failed', error instanceof Error ? error.message : String(error))
    })
    return created
  }
  const created = pathModule.join(target, name)
  await assertFree(created, fs)
  await fs.writeFile(created, '', { encoding: 'utf8', flag: 'wx' }).catch((error: unknown) => {
    throw new Failure('failed', error instanceof Error ? error.message : String(error))
  })
  return created
}

/**
 * Host plugin body: register the mutation route.
 * @param ctx - Host context carrying `webServer`.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const web = (ctx as unknown as { webServer?: WebServerLike }).webServer
      ?? (() => {
        try {
          return ctx.get('webServer') as WebServerLike | undefined
        } catch {
          return undefined
        }
      })()
    if (web === undefined) {
      ctx.logger.warn('file-ops: no webServer; the tree cannot create or rename')
      return () => {}
    }
    return web.register({
      kind: 'exact',
      path: MUTATE_PATH,
      handler: (req, res) => {
        // The route writes into the workspace it is given, so it sits behind the
        // same browser authentication the Harness index uses.
        let connection: { authorizeIndex?: (req: unknown, res: unknown, secure: boolean) => boolean } | undefined
        try {
          connection = ctx.get('connection', false) as typeof connection
        } catch {
          connection = undefined
        }
        if (connection !== undefined && typeof connection.authorizeIndex === 'function'
          && !connection.authorizeIndex(req, res, web.protocol === 'https:')) return
        const answer = (status: number, body: MutationAnswer): void => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        void bodyOf(req)
          .then(mutate)
          .then((path) => { answer(200, { ok: true, path }) })
          .catch((error: unknown) => {
            if (error instanceof Failure) {
              answer(200, { ok: false, code: error.code, message: error.message })
              return
            }
            ctx.logger.warn('file-ops: mutation failed', error)
            answer(200, { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) })
          })
      },
    })
  }, 'sidebar-files-idea: mutation route')
}
