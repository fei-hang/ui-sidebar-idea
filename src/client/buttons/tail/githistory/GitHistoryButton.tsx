/**
 * The rail's Git-history button: a tail-row control that opens the bundled
 * interactive git-history graph in the browser. The rail owns the row box;
 * this component only draws the control and reports the press through the
 * injected `open` action.
 */
import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { GitHistoryIcon } from './GitHistoryIcon.tsx'
import css from './GitHistoryButton.module.css'

/** What the button asks of its module. */
export interface GitHistoryButtonInjected {
  /** Show the git-history graph in the bottom panel. */
  readonly open: () => void
}

export type GitHistoryButtonProps = PropsRuntime<'sidebar.button.tail'> & GitHistoryButtonInjected

/** Draw the Git-history rail button. */
export function GitHistoryButton({ size, open }: GitHistoryButtonProps): ReactNode {
  return (
    <button
      type="button"
      className={css.button}
      aria-label="Git 历史"
      title="Git 历史"
      onClick={open}
    >
      <GitHistoryIcon size={size} />
    </button>
  )
}
