/**
 * Consensus's own mark, redrawn from its repo's logo: three sources merging into
 * one result. In the text color, like the other icons, not in its orange.
 */
export function ConsensusMark({ className, strokeWidth = 1.6 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {/* Measured on the logo: dots at x 3.5, rows 7.2 apart; the outer two run
          straight to x 9.5 then curve into the middle one, which meets the ring. */}
      <path d="M3.5 4.8H9.5C12.4 4.8 13.2 12 16.3 12M3.5 19.2H9.5C12.4 19.2 13.2 12 16.3 12M3.5 12H17" />
      <circle cx="19.3" cy="12" r="2.3" />
      <circle cx="3.5" cy="4.8" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="12" r="1.35" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="19.2" r="1.35" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** GitHub's mark, for links to a project's repo. */
export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  )
}

/** GitHub's fork icon (Octicons' repo-forked), before the name of a forked repo. */
export function ForkMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className={className}>
      <path d="M5 5.372v.878c0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75v-.878a2.25 2.25 0 1 1 1.5 0v.878a2.25 2.25 0 0 1-2.25 2.25h-1.5v2.128a2.251 2.251 0 1 1-1.5 0V8.5h-1.5A2.25 2.25 0 0 1 3.5 6.25v-.878a2.25 2.25 0 1 1 1.5 0ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Zm6.75.75a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm-3 8.75a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z" />
    </svg>
  )
}

/**
 * The rings layout, drawn like GitInt's mark: a node in the middle, the others
 * around it in a circle, each tied to it.
 */
export function RingsMark({ className }: { className?: string }) {
  const around = Array.from({ length: 5 }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5
    return { x: 8 + 5.8 * Math.cos(a), y: 8 + 5.8 * Math.sin(a) }
  })
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={className}>
      <path d={around.map((p) => `M8 8 ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join("")} fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".6" />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
      {around.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r="1.4" fill="currentColor" />
      ))}
    </svg>
  )
}
