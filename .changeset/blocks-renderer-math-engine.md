---
"@stream-mdx/react": minor
---

`MarkdownBlocksRenderer` accepts `engines.math`, matching `StreamingMarkdown`. Snapshot and SSR renders with a synchronous math engine typeset on the first commit instead of flashing the `$tex$` fallback while KaTeX lazy-loads. A caller-provided `componentRegistry` keeps its own math engine unless `engines.math` is set.
