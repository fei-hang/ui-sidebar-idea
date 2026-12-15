/**
 * The Git-status glyph: a branch with a commit on it, drawn inline from the
 * same outline style as the rest of the rail so the panel carries no icon
 * dependency.
 * @param props - the requested square edge in pixels.
 * @returns the icon.
 */
export function GitStatusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="6.5" cy="5.5" r="2.5" />
      <circle cx="6.5" cy="18.5" r="2.5" />
      <circle cx="18" cy="9" r="2.5" />
      <path d="M6.5 8v8" />
      <path d="M18 11.5c0 2.8-2.2 4.2-5 4.2H9" />
    </svg>
  )
}
