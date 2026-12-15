---
"@stream-mdx/worker": patch
---

Snapshot compiles no longer poll timers to decide a worker response is complete. The engine now posts `INITIALIZED` after its initialization patches, clients buffer any patch that arrives before it, and theme-resolution errors are non-terminal. Compiles finish deterministically even when a host installs fake timers, and no longer pay polling ticks per dispatch.
