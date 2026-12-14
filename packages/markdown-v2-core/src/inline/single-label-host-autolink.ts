import type { InlineExtension } from "./types";

const SINGLE_LABEL_HOST_URL = /^https?:\/\/[A-Za-z0-9-]+(?!\.?[\w-])(?::\d+)?(?:[/?#][^\s<]*)?/iu;

function singleLabelHostUrlLength(source: string, start: number): number {
  const previous = source[start - 1];
  if (previous !== undefined && /\w/u.test(previous)) return -1;
  const url = SINGLE_LABEL_HOST_URL.exec(source.slice(start))?.[0];
  if (url === undefined) return -1;

  let end = url.length;
  for (;;) {
    const kept = url.slice(0, end);
    const last = kept.at(-1) ?? "";
    if (
      /[?!.,:*_~]/u.test(last) ||
      (last === ")" && kept.split(")").length > kept.split("(").length)
    ) {
      end -= 1;
    } else {
      return end;
    }
  }
}

export function createSingleLabelHostAutolinkExtension(): InlineExtension {
  const nodeName = "SingleLabelHostUrl";
  return {
    name: "single-label-host-autolink",
    lezer: {
      defineNodes: [nodeName],
      parseInline: [
        {
          name: nodeName,
          before: "Link",
          parse(context, next, position) {
            if ((next !== 104 && next !== 72) || context.hasOpenLink) return -1;
            const localPosition = position - context.offset;
            if (localPosition < 0) return -1;
            const length = singleLabelHostUrlLength(context.text, localPosition);
            return length < 0
              ? -1
              : context.addElement(context.elt(nodeName, position, position + length));
          },
        },
      ],
    },
    toInline(element, text) {
      const url = text.slice(element.from, element.to);
      return { kind: "link", href: url, children: [{ kind: "text", text: url }], autolink: true };
    },
  };
}
