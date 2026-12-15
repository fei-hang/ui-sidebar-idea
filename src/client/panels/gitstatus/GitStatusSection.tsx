/**
 * One foldable group of changed paths: a select-all box, a title that folds the
 * group, and the file rows while it is open.
 *
 * The section owns no state of its own. The panel keeps the selection and the
 * fold map, and this component only draws them and reports what the reader
 * pressed; a refresh that prunes a path therefore never leaves a section
 * remembering a row that is gone, and both sections always read one source of
 * truth.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import type { GitStatusChange } from './status.ts'
import css from './GitStatusBody.module.css'

/** The letter a row's badge shows. */
function badgeOf(change: GitStatusChange, staged: boolean): string {
  if (staged) return change.index === '' ? 'M' : change.index
  if (change.untracked) return '?'
  return change.worktree === '' ? 'M' : change.worktree
}

/**
 * The colour class for one badge. Additions, deletions, renames, conflicts and
 * untracked paths each read differently at a glance, which is what the panel is
 * for; everything else is an ordinary modification.
 */
function toneOf(change: GitStatusChange, staged: boolean): string | undefined {
  const letter = staged ? change.index : change.untracked ? '?' : change.worktree
  if (letter === 'A') return css.badgeAdded
  if (letter === 'D') return css.badgeDeleted
  if (letter === 'R' || letter === 'C') return css.badgeRenamed
  if (letter === 'U') return css.badgeConflict
  if (letter === '?') return css.badgeUntracked
  return css.badgeModified
}

/** A chevron that points right when its section is folded and down when open. */
function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={open ? `${css.chevron} ${css.chevronOpen}` : css.chevron}
      width={9}
      height={9}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
}

/**
 * One section's select-all box.
 *
 * A native checkbox has no attribute for the mixed state, so the flag is set on
 * the element itself. Without it a partly checked section would draw as
 * unchecked while some of its rows are in fact selected.
 */
function SelectAllBox({
  checked, indeterminate, label, disabled, onChange,
}: {
  /** Whether every row in the section is checked. */
  checked: boolean
  /** Whether some, but not all, rows are checked. */
  indeterminate: boolean
  /** The section name, read out by assistive technology. */
  label: string
  /** Whether the section has no rows, or a commit is in flight. */
  disabled: boolean
  /** Applies or clears the section's selection. */
  onChange: () => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className={css.sectionCheck}
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={onChange}
    />
  )
}

/**
 * One changed path: its checkbox, status letter, file name, and directory.
 * @param props - the change, which list it belongs to, and its handlers.
 * @returns the row.
 */
function GitStatusRow({
  change, staged, checked, onToggle, onOpen,
}: {
  /** The changed path to draw. */
  change: GitStatusChange
  /** Whether this row comes from the index. */
  staged: boolean
  /** Whether the row's checkbox is ticked. */
  checked: boolean
  /** Flips this row's checkbox. */
  onToggle: () => void
  /** Opens the file in the right Sidebar. */
  onOpen: () => void
}) {
  const cut = change.path.lastIndexOf('/')
  return (
    <div className={css.row} data-checked={checked ? '' : undefined}>
      <input
        type="checkbox"
        className={css.check}
        checked={checked}
        onChange={onToggle}
        aria-label={change.path}
      />
      <button
        type="button"
        className={css.open}
        title={change.orig === undefined ? change.path : `${change.orig} → ${change.path}`}
        onClick={onOpen}
      >
        <span className={`${css.badge} ${toneOf(change, staged)}`}>{badgeOf(change, staged)}</span>
        <span className={css.path}>
          <span className={`${css.name} ${staged ? css.nameStaged : css.nameUnstaged}`}>
            {change.path.slice(cut + 1)}
          </span>
          {cut > 0 ? <span className={css.directory}>{change.path.slice(0, cut)}</span> : null}
        </span>
      </button>
    </div>
  )
}

/** Everything one section needs from the panel that owns the state. */
export interface GitStatusSectionProps {
  /** The translated section name, also used as the select-all label. */
  readonly title: string
  /** The changed paths in this section. */
  readonly entries: readonly GitStatusChange[]
  /** Whether these rows come from the index. */
  readonly staged: boolean
  /** Whether the list is showing rather than folded away. */
  readonly expanded: boolean
  /** The panel's whole selection, which this section reads but never edits. */
  readonly selected: ReadonlySet<string>
  /** Whether a commit is in flight, which disables the section's controls. */
  readonly busy: boolean
  /** Folds or unfolds this section. */
  readonly onToggleFold: () => void
  /** Checks or clears every row here, leaving the other section alone. */
  readonly onSelectAll: (check: boolean) => void
  /** Flips one row's checkbox. */
  readonly onToggleRow: (path: string) => void
  /** Opens one changed file in the right Sidebar. */
  readonly onOpenRow: (change: GitStatusChange) => void
}

/**
 * Draw one foldable section of the status panel.
 * @param props - the section's rows, its open state, and the panel's handlers.
 * @returns the section.
 */
export function GitStatusSection({
  title, entries, staged, expanded, selected, busy, onToggleFold, onSelectAll, onToggleRow, onOpenRow,
}: GitStatusSectionProps): ReactNode {
  const checked = entries.filter(change => selected.has(change.path)).length
  const allChecked = entries.length > 0 && checked === entries.length
  return (
    <section className={css.section} data-git-status-section={staged ? 'staged' : 'unstaged'}>
      <div className={css.sectionHead}>
        <SelectAllBox
          checked={allChecked}
          indeterminate={checked > 0 && !allChecked}
          label={title}
          disabled={entries.length === 0 || busy}
          onChange={() => { onSelectAll(!allChecked) }}
        />
        <button
          type="button"
          className={css.sectionToggle}
          aria-expanded={expanded}
          title={title}
          onClick={onToggleFold}
        >
          <ChevronIcon open={expanded} />
          <span className={css.sectionTitleText}>{title}</span>
          <span className={css.count}>{entries.length}</span>
        </button>
      </div>
      {expanded
        ? entries.map(change => (
          <GitStatusRow
            key={change.path}
            change={change}
            staged={staged}
            checked={selected.has(change.path)}
            onToggle={() => { onToggleRow(change.path) }}
            onOpen={() => { onOpenRow(change) }}
          />
        ))
        : null}
    </section>
  )
}
