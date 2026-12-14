import type { MarkdownConfig } from "@lezer/markdown";
import type { SingleDollarMathMode } from "../types";
import { reportUnfinishedNativeToken } from "./native-inline-state";
import { mathDelimiterSpan, type MathDelimiterScopes } from "./math-scopes";

/**
 * Lezer markdown extension for LaTeX math syntax ($...$ and $$...$$).
 * Runs before Escape so backslashes inside math expressions (such as \\ line breaks)
 * are preserved verbatim.
 */
export function createMathExtension(
  singleDollar: SingleDollarMathMode = "permissive",
  owner: { getMathScopes(text: string): MathDelimiterScopes | null },
): MarkdownConfig {
  const contexts = new WeakMap<object, MathDelimiterScopes | null>();
  return {
    defineNodes: ["InlineMath", "DisplayMath", "RejectedInlineMath"],
    parseInline: [
      {
        name: "Math",
        before: "Escape",
        parse(cx, next, pos) {
          if (next !== 36) return -1;

          let scopes = contexts.get(cx);
          if (scopes === undefined) {
            scopes = owner.getMathScopes(cx.text);
            contexts.set(cx, scopes);
          }
          const match = mathDelimiterSpan(
            cx.text,
            pos - cx.offset,
            cx.text.length,
            scopes,
            singleDollar === "currency-safe",
          );
          if (match <= 0) {
            if (match === 0) reportUnfinishedNativeToken(cx, pos);
            return -1;
          }

          const nodeName = cx.char(pos + 1) === 36 ? "DisplayMath" : "InlineMath";
          return cx.addElement(cx.elt(nodeName, pos, cx.offset + match));
        },
      },
    ],
  };
}
