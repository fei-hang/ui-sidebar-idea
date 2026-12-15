/**
 * The activity rail's Git-status button. The rail owns the row, the pressed
 * state, and the drag handle; this component draws the control that fills the
 * row and reports its press through the rail's `onSelect`.
 */
import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { GitStatusIcon } from './GitStatusIcon.tsx'
import css from './GitStatusButton.module.css'

/**
 * Draw the rail button for the working-tree status.
 * @param props - rail owner props: glyph size, pressed state, and the press handler.
 * @returns the button element.
 */
export function GitStatusButton({ size, active, onSelect }: PropsRuntime<'sidebar.button.top'>): ReactNode {
  return (
    <button
      type="button"
      className={active ? `${css.button} ${css.active}` : css.button}
      aria-pressed={active}
      onClick={onSelect}
    >
      <GitStatusIcon size={size} />
    </button>
  )
}
