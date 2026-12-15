---
"@stream-mdx/react": patch
---

Paragraphs rendered through mixed segments (display math inside a paragraph, HTML/MDX-mixed paragraphs, and blocks without managed paragraph state) now use the component registry, so `engines.math`, node presentations, element filters, animation context and `urlTransform` apply there as they do elsewhere. Previously these paragraphs fell back to the default KaTeX components and skipped presentations.
