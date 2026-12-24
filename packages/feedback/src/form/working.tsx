/** Three cut strokes, one after another. They stand still when motion is reduced. */
export function Working() {
  return (
    <svg viewBox="0 0 26 14" className="h-3.5 w-[26px] shrink-0" fill="none" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <path
          key={index}
          d={`M${2 + index * 8} 12 ${8 + index * 8} 2`}
          stroke="currentColor"
          strokeWidth="3"
          className="animate-work motion-reduce:animate-none"
          style={{ animationDelay: `${index * 0.15}s` }}
        />
      ))}
    </svg>
  );
}
