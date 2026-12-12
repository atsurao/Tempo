import { useMemo } from "react";
import { splitMath } from "../../lib/math";

/**
 * Plain text with TeX inside. Cards, quiz answers and previews use this so
 * `$x^2$` is drawn without turning the whole field into markdown.
 */
export function MathText({ text }: { text: string }) {
  const parts = useMemo(() => splitMath(text), [text]);

  if (parts.length === 1 && parts[0].kind === "text") {
    return <span>{text}</span>;
  }

  return (
    <span className="math-text">
      {parts.map((part, index) =>
        part.kind === "math" ? (
          <span
            key={index}
            className="math-piece"
            dangerouslySetInnerHTML={{ __html: part.html }}
          />
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </span>
  );
}
