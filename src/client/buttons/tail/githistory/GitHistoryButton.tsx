/**
 * The rail's Git-history button: a tail-row control that opens the bundled
 * interactive git-history graph in the browser. The rail owns the row box;
 * this component only draws the control, reports the press through the
 * injected `open` action, and reads the panel's graph-view flag so the row
 * stays highlighted while the graph is what the bottom panel shows.
 */
import type { ReactNode } from 'react'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { GitHistoryIcon } from './GitHistoryIcon.tsx'
import css from './GitHistoryButton.module.css'

/** What the button asks of its module. */
export interface GitHistoryButtonInjected {
  /** Show the git-history graph in the bottom panel. */
  readonly open: () => void
  /** The panel's graph-view flag, bound to `useActive` on the component. */
  readonly hooks: { readonly active: ObservableSnapshot<boolean> }
}

export type GitHistoryButtonProps =
  & PropsRuntime<'sidebar.button.tail'>
  & InjectFace<GitHistoryButtonInjected>

/** Draw the Git-history rail button. */
export function GitHistoryButton({ size, useActive, open }: GitHistoryButtonProps): ReactNode {
  const active = useActive(value => value)
  return (
    <button
      type="button"
      className={active ? css.button + ' ' + css.active : css.button}
      aria-pressed={active}
      aria-label="Git 历史"
      title="Git 历史"
      onClick={open}
    >
      <GitHistoryIcon size={size} />
    </button>
  )
}
