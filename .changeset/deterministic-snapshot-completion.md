---
"@stream-mdx/worker": patch
---

Snapshot compiles no longer poll timers to decide a worker response is complete. Host-worker compiles keep one listener across INIT and FINALIZE, so INIT's trailing TOC patch is collected in FIFO order before `FINALIZED`; in-process compiles already receive every message inside the awaited engine task. Theme-resolution errors are reported as non-terminal. Compiles now finish deterministically when a host installs fake timers, without polling ticks per dispatch.
