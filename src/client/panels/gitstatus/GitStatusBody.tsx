/**
 * The working-tree status panel, drawn behind the rail's Git-status button.
 *
 * The panel is a tree of two levels. The first is the split every git client
 * uses — what is staged and what is only in the working tree — and the second is
 * the repository: a workspace often holds several projects, and one flat list of
 * paths from all of them would mix files that belong to different repositories,
 * where a commit can only ever land in one. A workspace with a single repository
 * draws the same rows under a single group heading.
 *
 * There is no toolbar. The header a reader would expect is the row that costs the
 * most and carries the least, and the one action it offered — reading the tree
 * again — is on the panel's context menu, which is where a file list usually
 * keeps it.
 *
 * The two lists are a partition: the index and the working tree are separate,
 * but a path that has been staged stays in the staged list alone even when it
 * was edited again afterwards, so the reader always sees what a commit would
 * include. The Host reads git and sends the lists already split, so this body
 * only draws them and asks again when the reader refreshes or comes back to the
 * window.
 *
 * Each section folds away, and each has a select-all box of its own: the staged
 * and unstaged groups answer different questions, so checking one should never
 * reach into the other. Each row then carries a checkbox, and the footer commits
 * exactly the checked paths — one commit per repository they belong to.
 * Unchecked files are left alone even when they are already staged, because a
 * commit is a choice about paths, not about whatever happens to be in the index.
 */
import {
  useEffect, useState,
  type ComponentProps, type ComponentType, type ReactNode,
} from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots'
import { rowKeyOf, type GitStatusReply } from './status.ts'
import type { GitStatusPanelInjected } from './index.ts'
import { GitStatusSection, type GitStatusGroup } from './GitStatusSection.tsx'
import css from './GitStatusBody.module.css'

/** The namespace this panel's copy lives under. */
export const NS = 'sidebarGitStatusIdea'

/** The failure the Host reported, when the status could not be read. */
interface StatusFailure {
  /** A workspace that holds no repository is a state, not an error. */
  readonly code: 'not-a-repository' | 'failed'
  /** The line to show when the read failed for a reason worth printing. */
  readonly message: string
}

/** What the last commit attempt said. */
interface CommitNotice {
  /** Whether the commit landed. */
  readonly kind: 'ok' | 'error'
  /** The translated line under the buttons. */
  readonly text: string
}

/** Which of the two sections are folded shut. */
interface FoldedSections {
  /** Whether the staged list is hidden. */
  readonly staged: boolean
  /** Whether the unstaged list is hidden. */
  readonly unstaged: boolean
}

/** A point in client (viewport) coordinates, as a pointer reports it. */
interface PointerAnchor {
  readonly x: number
  readonly y: number
}

/**
 * The host's `Menu` anchors a pointer-opened menu with `anchorPoint`, the
 * replacement for the retired `getAnchorRect`. The primitives build this package
 * compiles against predates that prop, so the widened alias below adds it to the
 * prop type; the component itself is the same runtime export.
 */
const PointMenu = Menu as ComponentType<
  ComponentProps<typeof Menu> & { readonly anchorPoint?: PointerAnchor | undefined }
>

/** Props the panel body receives from the seat. */
export type GitStatusBodyProps =
  & PropsRuntime<'sidebar.button.panel'>
  & PropsLocale<typeof NS>
  & InjectFace<GitStatusPanelInjected>

/**
 * Draw the Git-status body for one Session.
 * @param props - seat props: the Session, the status face, and the translator.
 * @returns the panel body.
 */
export function GitStatusBody({
  sessionId, useSessions, t, status, open, commit,
}: GitStatusBodyProps): ReactNode {
  const cwd = useSessions(state => sessionId === undefined ? undefined : state.byId[sessionId]?.cwd)
  const [reply, setReply] = useState<GitStatusReply | undefined>(undefined)
  const [failure, setFailure] = useState<StatusFailure | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [folded, setFolded] = useState<FoldedSections>({ staged: false, unstaged: false })
  // Repositories the reader folded shut, by path inside the workspace. One set
  // for both sections: the same project folded in "staged" and open in
  // "unstaged" would read as two different repositories, not one.
  const [collapsedRepos, setCollapsedRepos] = useState<readonly string[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<CommitNotice | undefined>(undefined)
  const [menu, setMenu] = useState<PointerAnchor | null>(null)

  const repos = reply?.repos ?? []

  useEffect(() => {
    if (sessionId === undefined || cwd === undefined) {
      setReply(undefined)
      setFailure(undefined)
      setLoading(false)
      return undefined
    }
    const abort = new AbortController()
    setLoading(true)
    void status(sessionId, abort.signal).then((result) => {
      if (abort.signal.aborted) return
      if (result.ok) {
        setReply(result.status)
        setFailure(undefined)
      } else {
        setReply(undefined)
        setFailure({ code: result.code, message: result.message })
      }
      setLoading(false)
    }).catch((reason: unknown) => {
      if (abort.signal.aborted) return
      setReply(undefined)
      setFailure({ code: 'failed', message: reason instanceof Error ? reason.message : String(reason) })
      setLoading(false)
    })
    return () => { abort.abort() }
  }, [sessionId, cwd, status, attempt])

  // Coming back to the window is the moment a reader expects the list to be
  // current: an editor outside the app may have changed the tree meanwhile.
  useEffect(() => {
    const again = (): void => { setAttempt(value => value + 1) }
    window.addEventListener('focus', again)
    return () => { window.removeEventListener('focus', again) }
  }, [])

  // The selection belongs to one workspace: another Session shows another tree,
  // so a check that survived the switch would point at files nobody is looking
  // at any more.
  useEffect(() => {
    setSelected([])
    setNotice(undefined)
  }, [sessionId])

  // A refresh can remove a path that was checked. Keeping only rows still on
  // screen means a later commit never names a file the list no longer shows.
  useEffect(() => {
    const present = new Set<string>(repos.flatMap(repo => [
      ...repo.staged.map(change => rowKeyOf(repo.rel, change.path)),
      ...repo.unstaged.map(change => rowKeyOf(repo.rel, change.path)),
    ]))
    setSelected(current => {
      const next = current.filter(key => present.has(key))
      return next.length === current.length ? current : next
    })
  }, [repos])

  const refresh = (): void => { setAttempt(value => value + 1) }
  const groupsOf = (pick: 'staged' | 'unstaged'): GitStatusGroup[] => repos
    .map(repo => ({
      rel: repo.rel,
      name: repo.rel === '' ? repo.repoName : repo.rel,
      head: repo.head,
      entries: repo[pick],
    }))
    .filter(group => group.entries.length > 0)
  const stagedGroups = groupsOf('staged')
  const unstagedGroups = groupsOf('unstaged')
  const selectedSet = new Set(selected)
  const collapsedSet = new Set(collapsedRepos)
  const clean = repos.length > 0 && repos.every(repo => (
    repo.staged.length === 0 && repo.unstaged.length === 0
  ))
  const canSubmit = sessionId !== undefined && repos.length > 0
    && selected.length > 0 && message.trim() !== '' && !busy

  const toggle = (key: string): void => {
    setSelected(current => current.includes(key)
      ? current.filter(entry => entry !== key)
      : [...current, key])
  }

  /**
   * Check or clear every row of one section, leaving the other section's
   * selection untouched.
   * @param groups - the section's repository groups.
   * @param check - whether to check them all or clear them all.
   */
  const selectSection = (groups: readonly GitStatusGroup[], check: boolean): void => {
    const keys = groups.flatMap(group => group.entries.map(entry => rowKeyOf(group.rel, entry.path)))
    setSelected(current => check
      ? [...new Set([...current, ...keys])]
      : current.filter(key => !keys.includes(key)))
  }

  /**
   * Check or clear every row of one repository, leaving the other repositories
   * alone: the section's box is about the whole list, this one is about a single
   * project's commit.
   * @param rel - the repository's path inside the workspace.
   * @param check - whether to check its rows or clear them.
   */
  const selectRepo = (rel: string, check: boolean): void => {
    const repo = repos.find(entry => entry.rel === rel)
    if (repo === undefined) return
    const keys = [...repo.staged, ...repo.unstaged].map(change => rowKeyOf(rel, change.path))
    setSelected(current => check
      ? [...new Set([...current, ...keys])]
      : current.filter(key => !keys.includes(key)))
  }

  /**
   * Fold or unfold one repository.
   * @param rel - the repository's path inside the workspace.
   */
  const toggleRepo = (rel: string): void => {
    setCollapsedRepos(current => current.includes(rel)
      ? current.filter(entry => entry !== rel)
      : [...current, rel])
  }

  /**
   * Fold or unfold one section.
   * @param isStaged - whether the staged list is the one to toggle.
   */
  const toggleFold = (isStaged: boolean): void => {
    setFolded(current => isStaged
      ? { ...current, staged: !current.staged }
      : { ...current, unstaged: !current.unstaged })
  }

  /**
   * Commit every repository that has checked rows.
   *
   * A commit belongs to exactly one repository, so a selection that spans two of
   * them becomes two commits, in path order. Each is reported on its own: a
   * repository that fails does not hide the ones that landed, and the rows that
   * did land are dropped from the selection while the failed ones stay checked.
   * @param push - whether to push after each commit.
   */
  const submit = (push: boolean): void => {
    if (sessionId === undefined || !canSubmit) return
    const byRepo = new Map<string, { path: string; orig?: string }[]>()
    for (const repo of repos) {
      for (const change of [...repo.staged, ...repo.unstaged]) {
        if (!selectedSet.has(rowKeyOf(repo.rel, change.path))) continue
        const rows = byRepo.get(repo.rel) ?? []
        rows.push(change)
        byRepo.set(repo.rel, rows)
      }
    }
    if (byRepo.size === 0) return
    setBusy(true)
    setNotice(undefined)
    const landed: string[] = []
    const failures: string[] = []
    const committed: string[] = []
    const run = async (): Promise<void> => {
      for (const [rel, rows] of byRepo) {
        // A rename's old path travels with its new one: staging only the new name
        // would add the file and leave the old one behind in the commit.
        const paths = [...new Set(rows.flatMap(change => (
          change.orig === undefined ? [change.path] : [change.path, change.orig]
        )))]
        const label = rel === '' ? '.' : rel
        try {
          const answer = await commit(sessionId, rel, message.trim(), paths, push)
          if (!answer.ok) {
            failures.push(t('panel.commitFailed', { message: `${label}: ${answer.message}` }))
            continue
          }
          committed.push(`${label} ${answer.commit}`)
          landed.push(...rows.map(change => rowKeyOf(rel, change.path)))
          if (!answer.pushed && answer.pushError !== undefined) {
            failures.push(t('panel.pushFailed', {
              commit: `${label} ${answer.commit}`,
              message: answer.pushError,
            }))
          }
        } catch (reason: unknown) {
          failures.push(t('panel.commitFailed', {
            message: `${label}: ${reason instanceof Error ? reason.message : String(reason)}`,
          }))
        }
      }
    }
    void run().then(() => {
      if (landed.length > 0) {
        setMessage('')
        setSelected(current => current.filter(key => !landed.includes(key)))
        setAttempt(value => value + 1)
      }
      if (failures.length > 0) {
        setNotice({ kind: 'error', text: failures.join(' ') })
        return
      }
      setNotice({
        kind: 'ok',
        text: committed.length === 1
          ? (push
            ? t('panel.committedPushed', { commit: committed[0] ?? '' })
            : t('panel.committed', { commit: committed[0] ?? '' }))
          : t('panel.committedRepos', { list: committed.join(', ') }),
      })
    }).finally(() => { setBusy(false) })
  }

  const note = sessionId === undefined
    ? t('panel.noSession')
    : cwd === undefined || (loading && reply === undefined)
      ? t('panel.loading')
      : failure?.code === 'not-a-repository'
        ? t('panel.notRepo')
        : failure !== undefined
          ? t('panel.error', { message: failure.message })
          : clean
            ? t('panel.clean')
            : undefined

  const menuItems: MenuEntry[] = [{ id: 'refresh', label: t('action.refresh') }]

  return (
    <div
      className={css.panel}
      data-git-status-panel=""
      onContextMenu={(event) => {
        // The panel has no toolbar, so the context menu is where a reader finds
        // the one action it used to carry. It answers anywhere in the panel, the
        // commit bar included, so the gesture is not a secret of the list.
        event.preventDefault()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
    >
      <div className={css.body} data-busy={loading ? '' : undefined}>
        {note === undefined
          ? (
            <>
              <GitStatusSection
                title={t('section.staged')}
                groups={stagedGroups}
                staged
                expanded={!folded.staged}
                selected={selectedSet}
                busy={busy}
                collapsed={collapsedSet}
                onToggleFold={() => { toggleFold(true) }}
                onSelectAll={check => { selectSection(stagedGroups, check) }}
                onToggleGroup={toggleRepo}
                onSelectGroup={selectRepo}
                onToggleRow={toggle}
                onOpenRow={(change) => { if (sessionId !== undefined) open(sessionId, change.absolute) }}
              />
              <GitStatusSection
                title={t('section.unstaged')}
                groups={unstagedGroups}
                staged={false}
                expanded={!folded.unstaged}
                selected={selectedSet}
                busy={busy}
                collapsed={collapsedSet}
                onToggleFold={() => { toggleFold(false) }}
                onSelectAll={check => { selectSection(unstagedGroups, check) }}
                onToggleGroup={toggleRepo}
                onSelectGroup={selectRepo}
                onToggleRow={toggle}
                onOpenRow={(change) => { if (sessionId !== undefined) open(sessionId, change.absolute) }}
              />
            </>
          )
          : <p className={css.note}>{note}</p>}
      </div>
      <footer className={css.footer}>
        <textarea
          className={css.message}
          value={message}
          rows={4}
          placeholder={t('placeholder.message')}
          aria-label={t('placeholder.message')}
          spellCheck={false}
          disabled={sessionId === undefined || repos.length === 0 || busy}
          onChange={(event) => { setMessage(event.target.value) }}
          onKeyDown={(event) => {
            // A multi-row box needs Enter for its second line; Ctrl/Cmd+Enter
            // is the shortcut that sends the commit without reaching the mouse.
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)
              && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit(false)
            }
          }}
        />
        <div className={css.actions}>
          <button
            type="button"
            className={css.commit}
            disabled={!canSubmit}
            onClick={() => { submit(false) }}
          >
            {t('action.commit')}
          </button>
          <button
            type="button"
            className={`${css.commit} ${css.commitPush}`}
            disabled={!canSubmit}
            onClick={() => { submit(true) }}
          >
            {t('action.commitPush')}
          </button>
        </div>
        {notice === undefined ? null : (
          <p className={css.notice} data-kind={notice.kind} role="status">{notice.text}</p>
        )}
      </footer>
      <PointMenu
        open={menu !== null}
        anchor={null}
        items={menuItems}
        anchorPoint={menu ?? undefined}
        onSelect={(id) => {
          setMenu(null)
          if (id === 'refresh') refresh()
        }}
        onClose={() => { setMenu(null) }}
        align="start"
        side="bottom"
        portal
        contextual
        autoFocus
      />
    </div>
  )
}
