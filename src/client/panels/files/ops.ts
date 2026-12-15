/* New in this fork: the file tree's write actions and path copying. */

/**
 * The panel's half of the tree's row actions.
 *
 * Two of the six never leave the browser — copying a path is the clipboard —
 * and the rest ask the Host, because a page cannot touch the disk. Revealing a
 * row goes through DSH's own open-in-app Remote rather than a route of this
 * package's, so the file manager is whatever the Host desktop actually has.
 *
 * Nothing here reads the directory back: a successful mutation answers with the
 * path that now exists, and the panel relists the one directory it belongs to,
 * which its existing watch would have done anyway had the write come from
 * outside.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'

/** The route the Host registers for the tree's write actions. */
export const MUTATE_PATH = '/_sidebar-idea/files/mutate'

/** Which mutation to ask the Host for. */
export type MutationOp = 'rename' | 'mkdir' | 'createFile'

/** Why a mutation was refused, as the Host names it. */
export type MutationFailureCode = 'bad-request' | 'outside-workspace' | 'exists' | 'not-found' | 'failed'

/** One mutation's outcome: the path that now exists, or why it does not. */
export type MutationResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly code: MutationFailureCode; readonly message: string }

/**
 * The Remote faces this module reveals paths through.
 *
 * DSH 0.3 moved the desktop opener out of the Session namespace into its own
 * `desktopFiles` one, and deleted `session.openWorkspacePath` rather than
 * deprecating it. Both shapes are declared here and probed at call time, so one
 * bundle works against either Host: the new namespace when the Host has it, the
 * old Session method otherwise.
 */
interface DesktopFilesRemoteLike {
  readonly open?: (request: {
    readonly path: string
    readonly action?: 'reveal'
  }) => Promise<{ readonly ok: boolean }>
}

/** The pre-0.3 Session namespace, kept as the fallback carrier. */
interface SessionRemoteLike extends DesktopFilesRemoteLike {
  readonly openWorkspacePath?: (request: {
    readonly path: string
    readonly action?: 'reveal'
  }) => Promise<{ readonly ok: boolean }>
}

/** What the panel's row actions need. */
export interface FileOps {
  /**
   * Spell one tree key as an absolute path for the clipboard and the Host.
   * @param key - the tree key, which starts with the workspace root as spelled.
   * @returns the path with the platform's separator.
   */
  absoluteOf(key: string): string
  /**
   * Spell one tree key relative to the workspace root.
   * @param key - the tree key.
   * @returns the path under the root, with forward slashes.
   */
  relativeOf(key: string): string
  /**
   * Put one tree key's absolute path on the clipboard.
   * @param key - the tree key to copy.
   * @returns whether the clipboard accepted it.
   */
  copyAbsolute(key: string): Promise<boolean>
  /**
   * Put one tree key's workspace-relative path on the clipboard.
   * @param key - the tree key to copy.
   * @returns whether the clipboard accepted it.
   */
  copyRelative(key: string): Promise<boolean>
  /**
   * Reveal one path in the desktop's file manager.
   * @param key - the tree key to reveal.
   * @returns whether the Host opened it.
   */
  reveal(key: string): Promise<boolean>
  /**
   * Rename, create a folder, or create a file through the Host.
   * @param op - which mutation to perform.
   * @param path - the entry to rename, or the directory the new entry goes in.
   * @param name - the new name, one path segment.
   * @returns the outcome, with the path that now exists.
   */
  mutate(op: MutationOp, path: string, name: string): Promise<MutationResult>
}

/**
 * Build the panel's file actions.
 * @param ctx - client context carrying the Session Remote.
 * @param rootOf - the Session's workspace root, or undefined when unknown.
 * @returns the actions the context menu calls.
 */
export function createFileOps(ctx: ClientContext, rootOf: () => string | undefined): FileOps {
  // The tree spells keys root-first with forward slashes below the root, while
  // the Host and the clipboard want the platform's own separator. A Windows
  // root announces itself with a drive letter; everything else keeps '/'.
  const windows = (path: string): boolean => /^[A-Za-z]:[\\/]/u.test(path)
  const absoluteOf = (key: string): string => {
    const slashed = key.replace(/\\/g, '/')
    return windows(key) || windows(rootOf() ?? '') ? slashed.replaceAll('/', '\\') : slashed
  }
  const relativeOf = (key: string): string => {
    const root = (rootOf() ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
    const path = key.replace(/\\/g, '/')
    const base = root === '' ? '' : root
    if (base !== '' && path.startsWith(`${base}/`)) return path.slice(base.length + 1)
    return path.replace(/^\/+/, '')
  }
  /**
   * The carrier one reveal should go through, or undefined when the Host has
   * neither.
   *
   * DSH 0.3 answers `desktopFiles`; older Hosts only answer `session`. Probing
   * both keeps the plugin working across an upgrade instead of pinning it to one
   * release: the newer namespace wins when present, and the older method is the
   * fallback.
   * @returns the Remote object and the method to call on it.
   */
  const revealCarrier = ():
    | { readonly remote: DesktopFilesRemoteLike; readonly call: 'open' }
    | { readonly remote: SessionRemoteLike; readonly call: 'openWorkspacePath' }
    | undefined => {
    // Each mounted Remote namespace is its own Cordis service, registered under
    // the dotted name `remote.<namespace>` rather than as a field of the carrier.
    // Reading `ctx.get('remote').desktopFiles` therefore finds nothing: the
    // carrier object holds only `$mount`, `$stream`, `$on` and the rest of its
    // own surface. The namespace has to be asked for by its full name.
    const read = <T>(name: string): T | undefined => {
      try {
        return ctx.get(name) as T | undefined
      } catch {
        return undefined
      }
    }
    const desktop = read<DesktopFilesRemoteLike>('remote.desktopFiles')
    if (desktop !== undefined && typeof desktop.open === 'function') {
      return { remote: desktop, call: 'open' }
    }
    // The pre-0.3 Host has no `desktopFiles` namespace at all; the Session one
    // still carries the method this module used to call.
    const session = read<SessionRemoteLike>('remote.session')
    if (session !== undefined && typeof session.openWorkspacePath === 'function') {
      return { remote: session, call: 'openWorkspacePath' }
    }
    return undefined
  }
  return {
    absoluteOf,
    relativeOf,
    copyAbsolute: async (key) => writeClipboard(absoluteOf(key)),
    copyRelative: async (key) => writeClipboard(relativeOf(key)),
    reveal: async (key) => {
      const carrier = revealCarrier()
      if (carrier === undefined) return false
      const request = { path: absoluteOf(key), action: 'reveal' as const }
      try {
        const result = carrier.call === 'open'
          ? await (carrier.remote as DesktopFilesRemoteLike).open!(request)
          : await (carrier.remote as SessionRemoteLike).openWorkspacePath!(request)
        return result.ok
      } catch {
        return false
      }
    },
    mutate: async (op, path, name) => {
      const root = rootOf()
      if (root === undefined) return { ok: false, code: 'bad-request', message: 'no workspace' }
      try {
        const response = await fetch(MUTATE_PATH, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ op, root, path: absoluteOf(path), name }),
        })
        if (!response.ok) return { ok: false, code: 'failed', message: String(response.status) }
        const answer = await response.json() as MutationResult
        if (typeof answer !== 'object' || answer === null || typeof (answer as { ok?: unknown }).ok !== 'boolean') {
          return { ok: false, code: 'failed', message: 'unreadable answer' }
        }
        return answer
      } catch (error) {
        return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
