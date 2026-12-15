/**
 * The working-tree status panel, drawn behind the rail's Git-status button.
 *
 * The two lists are a partition: the index and the working tree are separate,
 * but a path that has been staged stays in the staged list alone even when it
 * was edited again afterwards, so the reader always sees what a commit would
 * include. The Host reads git and sends the lists already split, so this body
 * only draws them and asks again when the reader presses refresh or comes back
 * to the window.
 *
 * Each section folds away, and each has a select-all box of its own: the staged
 * and unstaged groups answer different questions, so checking one should never
 * reach into the other. Each row then carries a checkbox, and the footer
 * commits exactly the checked paths. Unchecked files are left alone even when
 * they are already staged, because a commit is a choice about paths, not about
 * whatever happens to be in the index.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots'
import type { GitStatusChange, GitStatusSnapshot } from './status.ts'
import type { GitStatusPanelInjected } from './index.ts'
import { GitStatusSection } from './GitStatusSection.tsx'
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

/** Props the panel body receives from the seat. */
export type GitStatusBodyProps =
  & PropsRuntime<'sidebar.button.panel'>
  & PropsLocale<typeof NS>
  & InjectFace<GitStatusPanelInjected>

/** A small clockwise-arrow glyph for the refresh button. */
function RefreshIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  )
}

/**
 * Draw the Git-status body for one Session.
 * @param props - seat props: the Session, the status face, and the translator.
 * @returns the panel body.
 */
export function GitStatusBody({
  sessionId, useSessions, t, status, open, commit,
}: GitStatusBodyProps): ReactNode {
  const cwd = useSessions(state => sessionId === undefined ? undefined : state.byId[sessionId]?.cwd)
  const [snapshot, setSnapshot] = useState<GitStatusSnapshot | undefined>(undefined)
  const [failure, setFailure] = useState<StatusFailure | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<readonly string[]>([])
  const [folded, setFolded] = useState<FoldedSections>({ staged: false, unstaged: false })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<CommitNotice | undefined>(undefined)

  useEffect(() => {
    if (sessionId === undefined || cwd === undefined) {
      setSnapshot(undefined)
      setFailure(undefined)
      setLoading(false)
      return undefined
    }
    const abort = new AbortController()
    setLoading(true)
    void status(sessionId, abort.signal).then((result) => {
      if (abort.signal.aborted) return
      if (result.ok) {
        setSnapshot(result.status)
        setFailure(undefined)
      } else {
        setSnapshot(undefined)
        setFailure({ code: result.code, message: result.message })
      }
      setLoading(false)
    }).catch((reason: unknown) => {
      if (abort.signal.aborted) return
      setSnapshot(undefined)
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

  // A refresh can remove a path that was checked. Keeping only paths still on
  // screen means a later commit never names a file the list no longer shows.
  useEffect(() => {
    const present = new Set<string>([
      ...(snapshot?.staged ?? []).map(change => change.path),
      ...(snapshot?.unstaged ?? []).map(change => change.path),
    ])
    setSelected(current => {
      const next = current.filter(path => present.has(path))
      return next.length === current.length ? current : next
    })
  }, [snapshot])

  const refresh = (): void => { setAttempt(value => value + 1) }
  const staged = snapshot?.staged ?? []
  const unstaged = snapshot?.unstaged ?? []
  const all = [...staged, ...unstaged]
  const selectedSet = new Set(selected)
  const clean = snapshot !== undefined && staged.length === 0 && unstaged.length === 0
  const canSubmit = sessionId !== undefined && snapshot !== undefined
    && selected.length > 0 && message.trim() !== '' && !busy

  const toggle = (path: string): void => {
    setSelected(current => current.includes(path)
      ? current.filter(entry => entry !== path)
      : [...current, path])
  }

  /**
   * Check or clear every row of one section, leaving the other section's
   * selection untouched.
   * @param entries - the section's rows.
   * @param check - whether to check them all or clear them all.
   */
  const selectSection = (entries: readonly GitStatusChange[], check: boolean): void => {
    const paths = entries.map(change => change.path)
    setSelected(current => check
      ? [...new Set([...current, ...paths])]
      : current.filter(path => !paths.includes(path)))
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

  const submit = (push: boolean): void => {
    if (sessionId === undefined || !canSubmit) return
    const chosen = all.filter(change => selectedSet.has(change.path))
    // A rename's old path travels with its new one: staging only the new name
    // would add the file and leave the old one behind in the commit.
    const paths = [...new Set(chosen.flatMap(change => (
      change.orig === undefined ? [change.path] : [change.path, change.orig]
    )))]
    setBusy(true)
    setNotice(undefined)
    void commit(sessionId, message.trim(), paths, push).then((answer) => {
      if (!answer.ok) {
        setNotice({ kind: 'error', text: t('panel.commitFailed', { message: answer.message }) })
        return
      }
      setMessage('')
      setSelected([])
      if (!answer.pushed && answer.pushError !== undefined) {
        setNotice({
          kind: 'error',
          text: t('panel.pushFailed', { commit: answer.commit, message: answer.pushError }),
        })
      } else {
        setNotice({
          kind: 'ok',
          text: push
            ? t('panel.committedPushed', { commit: answer.commit })
            : t('panel.committed', { commit: answer.commit }),
        })
      }
      setAttempt(value => value + 1)
    }).catch((reason: unknown) => {
      setNotice({
        kind: 'error',
        text: t('panel.commitFailed', {
          message: reason instanceof Error ? reason.message : String(reason),
        }),
      })
    }).finally(() => { setBusy(false) })
  }

  const note = sessionId === undefined
    ? t('panel.noSession')
    : cwd === undefined || (loading && snapshot === undefined)
      ? t('panel.loading')
      : failure?.code === 'not-a-repository'
        ? t('panel.notRepo')
        : failure !== undefined
          ? t('panel.error', { message: failure.message })
          : clean
            ? t('panel.clean')
            : undefined

  return (
    <div className={css.panel} data-git-status-panel="">
      <header className={css.header}>
        <div className={css.identity}>
          <span className={css.branch} title={snapshot?.head}>
            {snapshot?.head === undefined || snapshot.head === '' ? t('button.label') : snapshot.head}
          </span>
          {snapshot === undefined ? null : <span className={css.repo} title={snapshot.repo}>{snapshot.repoName}</span>}
        </div>
        <button
          type="button"
          className={css.refresh}
          title={t('action.refresh')}
          aria-label={t('action.refresh')}
          disabled={loading || sessionId === undefined || cwd === undefined}
          onClick={refresh}
        >
          <RefreshIcon />
        </button>
      </header>
      <div className={css.body} data-busy={loading ? '' : undefined}>
        {note === undefined
          ? (
            <>
              <GitStatusSection
                title={t('section.staged')}
                entries={staged}
                staged
                expanded={!folded.staged}
                selected={selectedSet}
                busy={busy}
                onToggleFold={() => { toggleFold(true) }}
                onSelectAll={check => { selectSection(staged, check) }}
                onToggleRow={toggle}
                onOpenRow={(change) => { if (sessionId !== undefined) open(sessionId, change.absolute) }}
              />
              <GitStatusSection
                title={t('section.unstaged')}
                entries={unstaged}
                staged={false}
                expanded={!folded.unstaged}
                selected={selectedSet}
                busy={busy}
                onToggleFold={() => { toggleFold(false) }}
                onSelectAll={check => { selectSection(unstaged, check) }}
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
          disabled={sessionId === undefined || snapshot === undefined || busy}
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
    </div>
  )
}
