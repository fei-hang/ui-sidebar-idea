/**
 * White line-style glyph for the Git-history rail button.
 *
 * The Lucide `git-branch` outline (ISC licence, https://lucide.dev) is drawn
 * inline so the rail carries no icon dependency. It inherits `currentColor`;
 * the button sets that to white, so the lines read clearly on the dark rail.
 */
import type { ReactNode } from 'react'

export interface GitHistoryIconProps {
  /** Rendered square size in pixels. */
  readonly size?: number
}

/** Draw the git-branch glyph. */
export function GitHistoryIcon({ size = 18 }: GitHistoryIconProps): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  )
}
