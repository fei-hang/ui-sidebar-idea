/**
 * The activity rail's folder button and the workspace file tree it opens.
 *
 * The tree itself is not drawn here. This module lists directories through the
 * Session's workspace Remote and renders the shared `sidebar.files.tree`
 * factory, so the Idea shell and the right Sidebar show the same tree from the
 * same code. Only the seat — one rail button and one panel body — belongs to
 * this module.
 *
 * The tree's open directories and current file live in a store rather than in
 * the panel body, because this module also answers a service: another package
 * that knows a path can ask for it without owning the column.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DirLevel } from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
// Type-only: the seat declarations these registrations name live in this
// plugin's contract, and the locale seat, renderer bindings, Session list, and
// rail service in their packages.
import type {} from '../../contract/slots.ts'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
// The `file` entry of `SidebarRightResourceParamsMap`, which types `{ params: { line } }`.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// The `workspaceFiles` Remote namespace and its error codes, which only the
// namespace owner's declarations add to `ClientRemote`.
import type {} from '@deepseek-ai/dsh-api-workspace-files/client'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import type { SidebarFilesActions } from './actions.ts'
import type { DirectoryFollower } from './watch.ts'
import { createFileOps, type FileOps } from './ops.ts'
import { FilesBody, NS } from './FilesBody.tsx'
import { FilesButton } from '../../buttons/top/files/FilesButton.tsx'
import { de, en, es, fr, ja, pt, ru, zh, type SidebarFilesIdeaKey } from '../../locales/files.ts'
import { ancestorsOf, treeKeyOf } from './paths.ts'
import { createTreeStore } from './tree-store.ts'

/** The rail button's id, which also names the panel body it opens. */
const BUTTON_ID = 'files'

/**
 * The composer face this module borrows without depending on it. The
 * conversation package owns the input machine and may load after this one, so
 * the shape is read through `ctx.get` at call time rather than imported.
 */
/**
 * One file mention as the composer's own insertion path expects it.
 *
 * A mention typed by hand is plain text that the editor later scans and turns
 * into a chip. This is the chip's own payload instead: inserting it directly
 * skips the scan, so the editor never sees a stray `@path` in the draft and
 * the mention cannot be mangled by the caret moving mid-scan.
 */
interface ReferenceInsert {
  /** Always `reference`: the chip kind that points at a workspace path. */
  readonly source: 'reference'
  /** The `@path` token the chip stands for, which is also what a click resolves. */
  readonly ref: string
  /** What the chip shows: a file's name, or a directory's name and slash. */
  readonly label: string
  /** Which icon the chip draws. */
  readonly appearance: 'file' | 'folder'
  /** The chip's plain-text form, which is what the model receives. */
  readonly clipboardText: string
}

/**
 * One Session's composer, as the conversation package hands it out.
 *
 * `addFiles` is the same door the composer's own attach menu goes through, so
 * a mention inserted here behaves exactly like one the reader attached: it
 * lands at the caret, it arrives as a chip, and the caret ends up behind it.
 */
interface ComposerShell {
  /** Focus the editor without moving its caret. */
  focus(): void
  /**
   * Insert file mentions at the composer's live selection.
   * @param references - the chips to insert, in order.
   * @param ids - attachment ids to admit alongside them; empty for a plain mention.
   * @returns whether the editor accepted the insertion.
   */
  addFiles(references: readonly ReferenceInsert[], ids: readonly string[]): boolean
}

interface ComposerFace {
  readonly input: {
    requestDraftInitialization(
      binding: unknown,
      options: { readonly prompt?: string; readonly whenDraftExists?: 'replace' | 'append' | 'keep' },
    ): 'applied' | 'preserved' | 'blocked'
    for(actx: unknown): ComposerShell
  }
}

/**
 * One tree key as a path relative to the workspace root, with forward slashes.
 * The tree spells its keys root-first, but a mention is read by the model
 * against the Session's working directory, so the root prefix has to go.
 * @param root - the Session's working directory.
 * @param key - the tree key, absolute or already relative.
 * @returns the path under the root.
 */
function relativeKeyOf(root: string, key: string): string {
  const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const path = key.replace(/\\/g, '/')
  if (base !== '' && path.startsWith(`${base}/`)) return path.slice(base.length + 1)
  return path.replace(/^\/+/, '')
}

/**
 * Hand the keyboard to the composer, waiting out the menu that asked for it.
 *
 * The context menu restores focus to the panel it opened over while it closes,
 * and that restore can land after this action returns — one frame later, or
 * two. A single focus call therefore sometimes loses the composer again, which
 * reads as "the mention is there, but I have to click before I can type". This
 * asks for focus once per frame until the composer really holds the caret, and
 * gives up after a few frames rather than fighting a reader who moved on.
 * @param resolve - the composer to focus, resolved fresh on every attempt.
 * @param frames - how many frames the menu's restore is given to finish.
 * @param settled - runs once the composer holds the caret.
 */
function focusComposer(
  resolve: () => ComposerShell | undefined,
  frames: number,
  settled: () => void,
): void {
  const attempt = (left: number): void => {
    let shell: ComposerShell | undefined
    try {
      shell = resolve()
    } catch {
      shell = undefined
    }
    if (shell === undefined) return
    try {
      shell.focus()
    } catch {
      return
    }
    const active = document.activeElement
    if (active instanceof HTMLElement && active.hasAttribute('data-composer-input')) {
      settled()
      return
    }
    if (left > 1) requestAnimationFrame(() => { attempt(left - 1) })
  }
  requestAnimationFrame(() => { attempt(frames) })
}

/**
 * Put the caret at the end of the composer that just took focus.
 *
 * Only the plain-token fallback needs this: it writes text, not a chip, so the
 * editor has no inserted node to leave the caret behind. Collapsing the DOM
 * selection onto the end of the focused editable is what the editor syncs back
 * into its own state, so the next keystroke lands after the mention.
 */
function caretToEnd(): void {
  const root = document.activeElement
  if (!(root instanceof HTMLElement) || !root.hasAttribute('data-composer-input')) return
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(false)
  const selection = window.getSelection()
  if (selection === null) return
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * Spell one path the way the composer's `@` grammar reads it: a bare token,
 * or a quoted one when the path carries whitespace. A directory keeps its
 * trailing slash so the grammar recognizes it as one.
 * @param path - the path relative to the workspace root.
 * @param directory - whether the path names a directory.
 * @returns the mention text, or undefined for a path the grammar cannot carry.
 */
function mentionOf(path: string, directory: boolean): string | undefined {
  const spelled = directory ? `${path.replace(/\/+$/, '')}/` : path
  if (spelled === '' || spelled === '/') return undefined
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(spelled)) return undefined
  return /\s/u.test(spelled) ? `@"${spelled}"` : `@${spelled}`
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Copy for the folder button and the tree it opens. */
    sidebarFilesIdea: SidebarFilesIdeaKey
  }
}

/**
 * The business face the panel body receives: list one directory, open one file
 * in the Session's right Sidebar, and read or write the tree's own state.
 */
export interface FilesPanelInjected {
  /**
   * List one workspace directory.
   * @param sessionId - the Session whose workspace root the path resolves against.
   * @param path - the directory, relative to the workspace root or absolute.
   * @param signal - ends the listing when the reader leaves the directory.
   * @returns the listing, or the Remote failure that replaced it.
   */
  list: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<RemoteResult<DirLevel>>
  /**
   * Open one file from the tree in the Session's right Sidebar.
   * @param sessionId - the Session the file is read in.
   * @param cwd - that Session's workspace root, when known.
   * @param path - the file's path, relative to the workspace root.
   * @param line - the 1-based line to scroll into view, when the caller knows one.
   */
  open: (sessionId: SessionId, cwd: string | undefined, path: string, line?: number) => void
  /**
   * Open or close one directory in the tree.
   * @param sessionId - the Session being drawn.
   * @param path - the directory's tree key.
   * @param open - whether the directory is drawn open.
   */
  expand: (sessionId: SessionId, path: string, open: boolean) => void
  /**
   * Mark one file current in the tree, or clear the mark.
   * @param sessionId - the Session being drawn.
   * @param path - the file's tree key, or null to clear.
   */
  setCurrent: (sessionId: SessionId, path: string | null) => void
  /**
   * Add one file or directory to the Session's composer as an `@path` mention,
   * at the end of whatever is already drafted there.
   * @param sessionId - the Session whose composer takes the mention.
   * @param path - the entry's tree key, absolute or relative to the workspace root.
   * @param directory - whether the entry is a directory, which the grammar spells with a trailing slash.
   */
  reference: (sessionId: SessionId, path: string, directory: boolean) => void
  /**
   * Follow one directory's filesystem invalidations.
   *
   * The Host already watches the directory this stream names and reports a
   * frame whenever its metadata changes, so the tree can relist on its own
   * instead of waiting for the reader to press refresh. A directory the Host
   * refuses to watch ends the iterable quietly.
   * @param sessionId - the Session whose workspace root the path resolves against.
   * @param path - the directory to watch, as a tree key.
   * @param signal - ends the watch when the directory leaves the tree.
   * @returns one item per invalidation the Host reports.
   */
  watch: DirectoryFollower
  /**
   * The row actions for one Session: copy a path, reveal it in the desktop's
   * file manager, and rename or create entries through the Host.
   * @param sessionId - the Session whose workspace the actions act on.
   * @returns that Session's actions.
   */
  ops: (sessionId: SessionId) => FileOps
  /** Tree state bound to the body's selector hook. */
  hooks: {
    tree: ReturnType<typeof createTreeStore>['state']
  }
}

/**
 * Register the folder button, the panel body it opens, and the service other
 * packages call to reveal a path.
 * @param ctx - client root context carrying Slots, copy, and the workspace Remote.
 * @param selectRail - the shell's rail selector, used to reveal the column.
 */
export function applyFiles(ctx: ClientContext, selectRail: (id: string | null) => void): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(
    () => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }),
    'sidebar-files-idea: dictionaries',
  )
  const tree = createTreeStore()
  const list: FilesPanelInjected['list'] = async (sessionId, path, signal) => {
    const result = await ctx.remote.workspaceFiles.list(sessionId, path, signal)
    if (!result.ok) return result
    return { ok: true, value: { entries: result.value.entries, truncated: result.value.truncated } }
  }
  // The Host owns the filesystem watch; this only binds its stream to the
  // Remote face the panel already lists through. The handle is disposed on the
  // way out as well as on abort: a stream nobody disposes keeps its Host watch
  // alive, and a closed folder must not leave one behind.
  const watch: FilesPanelInjected['watch'] = (sessionId, path, signal) => {
    const stream = ctx.remote.workspaceFiles.changes(sessionId, path, signal)
    return {
      async *[Symbol.asyncIterator]() {
        const stop = (): void => { stream.dispose() }
        signal.addEventListener('abort', stop, { once: true })
        try {
          for await (const frame of stream) yield frame
        } finally {
          signal.removeEventListener('abort', stop)
          stream.dispose()
        }
      },
    }
  }
  // A line travels as a navigation parameter, not as part of the address: the
  // file is one piece of content whether it is opened at its top or at line
  // 400, so the same tab is revealed and told where to land.
  const open: FilesPanelInjected['open'] = (sessionId, cwd, path, line) => {
    const address = fileAddressFor(sessionId, cwd, path)
    if (line === undefined) ctx.sidebarRight.openResourceIn(sessionId, address)
    else ctx.sidebarRight.openResourceIn(sessionId, address, { params: { line } })
  }
  // The composer is addressed through the Session binding rather than through
  // the panel's own props: the menu that asks for a mention is not a composer
  // seat, and the draft it edits lives with the conversation package.
  const reference: FilesPanelInjected['reference'] = (sessionId, path, directory) => {
    const binding = ctx.sessions.binding(sessionId)
    const conversation = ctx.get('conversation') as ComposerFace | undefined
    if (binding === undefined || conversation === undefined) return
    const relative = relativeKeyOf(rootOf(sessionId) ?? '', path)
    const mention = mentionOf(relative, directory)
    if (mention === undefined) return
    // A chip carries its own label, so the reader sees the file name rather
    // than the whole path, and the model still receives the `@path` token.
    const name = relative.replace(/\/+$/, '').split('/').pop() ?? relative
    const chip: ReferenceInsert = {
      source: 'reference',
      ref: mention,
      label: directory ? `${name}/` : name,
      appearance: directory ? 'folder' : 'file',
      clipboardText: mention,
    }
    // The mention belongs where the caret already is: a reader who wrote half a
    // sentence and then picked a file expects it dropped in at that point, not
    // stapled to the end of what they wrote. `addFiles` reads the editor's own
    // retained selection, which survives the editor losing focus to the menu.
    const resolve = (): ComposerShell | undefined => {
      try {
        return conversation.input.for(binding.ctx)
      } catch {
        return undefined
      }
    }
    const shell = resolve()
    // Order matters, and this is the whole trick. An insertion into an editor
    // that does not hold the keyboard updates the draft but leaves the DOM
    // caret where it was, so the next focus restores the position the reader
    // had *before* the chip existed — the caret ends up in front of the new
    // mention instead of behind it. Asking for the keyboard first, then
    // inserting, lets the editor place the caret behind the node it just
    // inserted, exactly the way typing does.
    try {
      shell?.focus()
    } catch {
      // A composer that is not mounted has nothing to focus; the insertion
      // below still writes the chip and the fallback covers the rest.
    }
    let inserted = false
    try {
      inserted = shell?.addFiles([chip], []) ?? false
    } catch {
      // A composer that is not mounted has no editor to write into; the
      // fallback below still puts the mention in the draft.
      inserted = false
    }
    if (!inserted) {
      // Nothing inserted means no chip, so the plain token is the only thing
      // left to offer. It is appended because a draft that refused the chip
      // also has no live caret to aim at.
      const result = conversation.input.requestDraftInitialization(binding, {
        prompt: `${mention} `,
        whenDraftExists: 'append',
      })
      if (result === 'blocked') return
      requestAnimationFrame(caretToEnd)
      return
    }
    // The menu that asked for this is still closing and hands focus back to the
    // panel it opened over — sometimes a frame after this returns. Focus is
    // re-asked every frame until the composer really holds the caret, so the
    // next keystroke lands after the mention instead of needing a click first.
    focusComposer(resolve, 4, () => {})
  }
  const injected = (): FilesPanelInjected => ({
    list,
    watch,
    ops: opsFor,
    open,
    expand: tree.expand,
    setCurrent: tree.setCurrent,
    reference,
    hooks: { tree: tree.state },
  })
  ctx.effect(
    () => ctx.slots.inject('sidebar.button.top', () => ctx.slots.register({
      name: 'sidebar.button.top',
      id: BUTTON_ID,
      order: 10,
      label: () => t('button.label'),
      locale: NS,
    }, FilesButton)),
    'sidebar-files-idea: rail button',
  )
  ctx.effect(
    () => ctx.slots.inject('sidebar.button.panel', () => ctx.slots.register({
      name: 'sidebar.button.panel',
      id: BUTTON_ID,
      locale: NS,
      inject: injected,
    }, FilesBody)),
    'sidebar-files-idea: tree panel',
  )
  // The Session's own workspace root: the tree draws keys relative to it, and
  // the listing endpoint takes it back as an absolute path.
  const rootOf = (sessionId: SessionId): string | undefined => ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
  // Built here rather than inside the body: the actions need the workspace
  // root, which the Session list holds and the panel body only sees through
  // its own Session. One instance per Session, so a panel that switches
  // Sessions never acts on the one it left.
  const opsBySession = new Map<SessionId, FileOps>()
  const opsFor = (sessionId: SessionId): FileOps => {
    const existing = opsBySession.get(sessionId)
    if (existing !== undefined) return existing
    const created = createFileOps(ctx, () => rootOf(sessionId))
    opsBySession.set(sessionId, created)
    return created
  }
  // Reveal, never toggle: a caller asking for a path wants to see it, so the
  // rail service opens the column when it is collapsed. A directory is itself
  // opened; a file only opens the chain above it, since the tree lists
  // directories and marks one file current. Without a workspace root the tree
  // has no key to draw, so the column opens on the Session's own root instead.
  const reveal = (sessionId: SessionId, path: string, kind: 'directory' | 'file'): void => {
    const root = rootOf(sessionId)
    if (root !== undefined) {
      const key = treeKeyOf(root, path)
      const chain = kind === 'directory' ? [...ancestorsOf(root, key), key] : ancestorsOf(root, key)
      tree.reveal(sessionId, chain.filter(entry => entry !== ''))
      if (kind === 'file') tree.setCurrent(sessionId, key)
    }
    selectRail(BUTTON_ID)
  }
  ctx.effect(() => ctx.reflect.provide('sidebarFiles', {
    openDirectory: (sessionId, path) => { reveal(sessionId, path, 'directory') },
    openFile: (sessionId, path, target) => {
      reveal(sessionId, path, 'file')
      open(sessionId, rootOf(sessionId), path, target?.line)
    },
  } satisfies SidebarFilesActions), 'sidebar-files-idea: reveal service')
}

export type { SidebarFilesIdeaKey }
