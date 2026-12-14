import type { BlockContext, Element, LeafBlock, LeafBlockParser, Line, MarkdownConfig } from "@lezer/markdown";
import type { MathParseOptions } from "@stream-mdx/core";

function findCodeSpanEnd(text: string, start: number): number {
  if (start > 0 && text.charCodeAt(start - 1) === 96) return -1;

  let width = 1;
  while (text.charCodeAt(start + width) === 96) width += 1;

  let closingTicks = 0;
  for (let index = start + width; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 96) {
      closingTicks += 1;
      if (closingTicks === width && text.charCodeAt(index + 1) !== 96) return index + 1;
    } else {
      closingTicks = 0;
    }
  }
  return -1;
}

function findMathSpanEnd(text: string, start: number, options: MathParseOptions): number {
  const display = text.charCodeAt(start + 1) === 36;
  const width = display ? 2 : 1;
  for (let index = start + width; index < text.length; index += 1) {
    const next = text.charCodeAt(index);
    if (!display && (next === 10 || next === 13)) return -1;
    if (next === 92) {
      index += 1;
      continue;
    }
    if (next !== 36 || (display && text.charCodeAt(index + 1) !== 36)) continue;
    if (index === start + width) return -1;

    const end = index + width;
    const opening = text.charCodeAt(start + 1);
    const beforeClose = text.charCodeAt(index - 1);
    const afterClose = text.charCodeAt(end);
    const currencySafe =
      opening !== 32 &&
      opening !== 9 &&
      opening !== 44 &&
      beforeClose !== 32 &&
      beforeClose !== 9 &&
      beforeClose !== 44 &&
      !(afterClose >= 48 && afterClose <= 57);
    return options.singleDollar === "currency-safe" && !display && !currencySafe ? -1 : end;
  }
  return -1;
}

function parseMathAwareTableRow(
  cx: BlockContext,
  line: string,
  startI = 0,
  elts?: Element[],
  offset = 0,
  options: MathParseOptions = {},
): number {
  let count = 0;
  let first = true;
  let cellStart = -1;
  let cellEnd = -1;
  let esc = false;
  let codeSpanEnd = -1;
  let mathSpanEnd = -1;
  const parseCell = () => {
    if (elts === undefined) return;
    elts.push(
      cx.elt(
        "TableCell",
        offset + cellStart,
        offset + cellEnd,
        cx.parser.parseInline(line.slice(cellStart, cellEnd), offset + cellStart),
      ),
    );
  };

  for (let index = startI; index < line.length; index += 1) {
    const next = line.charCodeAt(index);
    const inCodeSpan = index < codeSpanEnd;
    const inMathSpan = index < mathSpanEnd;
    if (!inCodeSpan && !inMathSpan && !esc && next === 96) {
      codeSpanEnd = findCodeSpanEnd(line, index);
    }
    if (!inCodeSpan && !inMathSpan && !esc && next === 36) {
      const end = findMathSpanEnd(line, index, options);
      if (end > index) mathSpanEnd = end;
    }

    if (next === 124 && !esc && index >= mathSpanEnd) {
      if (!first || cellStart > -1) count += 1;
      first = false;
      if (elts !== undefined) {
        if (cellStart > -1) parseCell();
        elts.push(cx.elt("TableDelimiter", index + offset, index + offset + 1));
      }
      cellStart = cellEnd = -1;
    } else if (esc || (next !== 32 && next !== 9)) {
      if (cellStart < 0) cellStart = index;
      cellEnd = index + 1;
    }
    esc = !esc && next === 92;
  }
  if (cellStart > -1) {
    count += 1;
    parseCell();
  }
  return count;
}

function hasMathAwarePipe(text: string, start: number, options: MathParseOptions): boolean {
  let esc = false;
  let codeSpanEnd = -1;
  let mathSpanEnd = -1;
  for (let index = start; index < text.length; index += 1) {
    const next = text.charCodeAt(index);
    const inCodeSpan = index < codeSpanEnd;
    const inMathSpan = index < mathSpanEnd;
    if (!inCodeSpan && !inMathSpan && !esc && next === 96) {
      codeSpanEnd = findCodeSpanEnd(text, index);
    }
    if (!inCodeSpan && !inMathSpan && !esc && next === 36) {
      const end = findMathSpanEnd(text, index, options);
      if (end > index) mathSpanEnd = end;
    }
    if (next === 124 && !esc && index >= mathSpanEnd) return true;
    esc = !esc && next === 92;
  }
  return false;
}

const DELIMITER_LINE = /^\|?(\s*:?-+:?\s*\|)+(\s*:?-+:?\s*)?$/;

class MathAwareTableParser implements LeafBlockParser {
  rows: false | null | Element[] = null;

  constructor(private readonly options: MathParseOptions) {}

  nextLine(cx: BlockContext, line: Line, leaf: LeafBlock) {
    if (this.rows === null) {
      this.rows = false;
      let lineText: string | undefined;
      if (
        (line.next === 45 || line.next === 58 || line.next === 124) &&
        DELIMITER_LINE.test((lineText = line.text.slice(line.pos)))
      ) {
        const firstRow: Element[] = [];
        const firstCount = parseMathAwareTableRow(cx, leaf.content, 0, firstRow, leaf.start, this.options);
        if (firstCount === parseMathAwareTableRow(cx, lineText, 0, undefined, 0, this.options)) {
          this.rows = [
            cx.elt("TableHeader", leaf.start, leaf.start + leaf.content.length, firstRow),
            cx.elt("TableDelimiter", cx.lineStart + line.pos, cx.lineStart + line.text.length),
          ];
        }
      }
    } else if (this.rows !== false) {
      const content: Element[] = [];
      parseMathAwareTableRow(cx, line.text, line.pos, content, cx.lineStart, this.options);
      this.rows.push(
        cx.elt("TableRow", cx.lineStart + line.pos, cx.lineStart + line.text.length, content),
      );
    }
    return false;
  }

  finish(cx: BlockContext, leaf: LeafBlock) {
    if (!this.rows) return false;
    cx.addLeafElement(
      leaf,
      cx.elt("Table", leaf.start, leaf.start + leaf.content.length, this.rows),
    );
    return true;
  }
}

export function createMathAwareTableExtension(options: MathParseOptions = {}): MarkdownConfig {
  return {
    parseBlock: [
      {
        name: "Table",
        leaf(_cx, leaf) {
          return hasMathAwarePipe(leaf.content, 0, options) ? new MathAwareTableParser(options) : null;
        },
        endLeaf(cx, line, leaf) {
          if (
            leaf.parsers.some((parser) => parser instanceof MathAwareTableParser) ||
            !hasMathAwarePipe(line.text, line.basePos, options)
          ) {
            return false;
          }
          const next = cx.peekLine();
          return (
            DELIMITER_LINE.test(next) &&
            parseMathAwareTableRow(cx, line.text, line.basePos, undefined, 0, options) ===
              parseMathAwareTableRow(cx, next, line.basePos, undefined, 0, options)
          );
        },
        before: "SetextHeading",
      },
    ],
  };
}
