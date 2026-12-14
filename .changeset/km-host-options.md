---
"@stream-mdx/core": minor
"@stream-mdx/worker": minor
"@stream-mdx/react": minor
---

Host-configurable streaming and math-safe parsing.

- `docPlugins.lookaheadBudgets` (`RendererConfig.plugins.lookaheadBudgets`) overrides the format-anticipation scan budgets per host.
- `docPlugins.autolinkSingleLabelHosts` (opt-in) autolinks single-label hosts with ports such as `localhost:3166`.
- `docPlugins.mathPipesInTables` (opt-in) keeps `|` inside inline math from splitting table cells.
- Math delimiters inside code spans, literal link labels and URLs no longer open math; currency-like `$` stays text.
- Settled nested leaves (list items, paragraphs, headings) use final inline parsing once later content arrives, so long streamed list items no longer keep raw `**`.
- Root paragraphs report the provisional inline status (`raw` or `anticipated`) when lookahead budgets apply.
- An unmatched self-closing `<A/>` stays literal and no longer swallows later content.
- `@lezer/markdown` and `@lezer/common` are now peer dependencies of core and worker (and `@lezer/lr` of react), so hosts that also use Lezer share one parser instance and delimiter identity.
