import type { NodeSet } from "@lezer/common";
import type { MarkdownElement } from "./types";

export type MathDelimiterScopes = ReadonlyMap<number, number>;

export function collectMathDelimiterScopes(
  nodeSet: NodeSet,
  elements: readonly MarkdownElement[],
  text: string,
  literalLinkLabel: ((label: string, href: string) => boolean) | undefined,
  referenceHref: (label: string) => string | undefined,
): Map<number, number> {
  const scopes = new Map<number, number>();
  const name = (node: MarkdownElement) => nodeSet.types[node.type]?.name ?? "";
  const mark = (from: number, to: number, scope: number) => {
    for (let index = from; index < to; index += 1) {
      if (text.charCodeAt(index) === 36) scopes.set(index, scope);
    }
  };
  const visit = (node: MarkdownElement): void => {
    switch (name(node)) {
      case "InlineCode":
      case "Escape":
      case "URL":
      case "Autolink":
      case "LinkTitle":
      case "LinkLabel":
        mark(node.from, node.to, -1);
        return;
      case "Link":
      case "Image": {
        const open = node.children[0];
        const close = node.children.find((child) => name(child) === "LinkMark" && text[child.from] === "]");
        if (!open || !close) break;
        const raw = text.slice(open.to, close.from);
        if (raw.includes("$")) {
          const url = node.children.find((child) => name(child) === "URL");
          const reference = node.children.find((child) => name(child) === "LinkLabel");
          const referenceLabel = reference ? text.slice(reference.from + 1, reference.to - 1) : raw;
          const href = url ? text.slice(url.from, url.to) : referenceHref(referenceLabel);
          const isLiteral = href !== undefined && literalLinkLabel?.(raw, href) === true;
          mark(open.to, close.from, isLiteral ? -1 : close.from);
        }
        mark(close.from, node.to, -1);
        for (const child of node.children) {
          if (child.from < close.from) visit(child);
        }
        return;
      }
    }
    for (const child of node.children) visit(child);
  };

  for (const element of elements) visit(element);
  return scopes;
}

export function mathDelimiterSpan(
  text: string,
  start: number,
  limit: number,
  scopes: MathDelimiterScopes | null | undefined,
  currencySafe: boolean,
): number {
  const scope = scopes?.get(start) ?? 0;
  if (scope < 0) return -1;

  const display = text[start + 1] === "$";
  const width = display ? 2 : 1;
  const stop = scope || Math.min(limit, text.length);
  for (let index = start + width; index < stop; index += 1) {
    const character = text[index];
    if (!display && (character === "\n" || character === "\r")) return -1;
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (character !== "$" || (display && text[index + 1] !== "$")) continue;
    if (index === start + width || (scopes?.get(index) ?? 0) !== scope) return -1;

    const end = index + width;
    const opening = text[start + 1] ?? "";
    const beforeClose = text[index - 1] ?? "";
    const afterClose = text[end] ?? "";
    if (
      !display &&
      currencySafe &&
      (/[ \t,]/u.test(opening) || /[ \t,]/u.test(beforeClose) || /[0-9]/u.test(afterClose))
    ) {
      return -1;
    }
    return end;
  }
  return scope ? -1 : 0;
}
