import React from "react";

/** The list of things to fix at the top of a form. Each line jumps to its question. */
export function ProblemSummary({
  problems,
  summaryRef,
  onJump,
}: {
  problems: Array<{ id: string; message: string }>;
  summaryRef: React.RefObject<HTMLDivElement | null>;
  /** Opens the right step first. Without it the question is on this page. */
  onJump?: (id: string) => void;
}) {
  return (
    <div className="fail" role="alert" tabIndex={-1} ref={summaryRef} hidden={problems.length === 0}>
      <b>{problems.length === 1 ? "One thing to fix" : `${problems.length} things to fix`}</b>
      <ul>
        {problems.map(({ id, message }) => (
          <li key={id}>
            <a
              href={`#${id}`}
              onClick={(e) => {
                e.preventDefault();
                if (onJump) onJump(id);
                else focusQuestion(id);
              }}
            >
              {message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function focusQuestion(id: string) {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "center" });
}
