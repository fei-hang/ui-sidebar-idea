/**
 * The Git-status glyph: a commit node on a horizontal rail, drawn inline so the
 * panel carries no icon dependency.
 * @param props - the requested square edge in pixels.
 * @returns the icon.
 */
export function GitStatusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M512 384a128 128 0 1 0 0 256 128 128 0 0 0 0-256z m-209.066667 85.333333a213.418667 213.418667 0 0 1 418.133334 0H981.333333v85.333334h-260.266666a213.418667 213.418667 0 0 1-418.133334 0H42.666667v-85.333334h260.266666z" />
    </svg>
  )
}
