# Streaming Correctness Contract

_Last updated: 2026-10-21_

This document defines the correctness rules for StreamMDX's streaming renderer.

It exists to prevent a repeat of the current failure class:

- timing-dependent final convergence
- skipped or reordered semantic content
- invalid intermediate semantic DOM
- regression suites that only catch problems after the fact

This contract is normative for:

- `packages/markdown-v2-core`
- `packages/markdown-v2-worker`
- `packages/markdown-v2-react`
- regression and determinism harnesses

Related docs:

- `docs/DETERMINISM.md`
- `docs/STATIC_SNAPSHOT_ARTIFACT_CONTRACT.md`
- `docs/PATCH_CLASSIFICATION_LEDGER.md`
- `docs/REGRESSION_FIX_MATRIX_2026-03-04.md`
- `docs/POST_FINALIZE_MUTATION_LEDGER.md`
- `docs/ESCAPED_BUG_TRACEABILITY_MATRIX.md`
- `docs/PERF_HARNESS.md`
- `docs/SCHEDULING_AND_JITTER.md`
- `docs/CORRECTNESS_GATE_RESIDUALS_2026-04-03.md`

## 1) Core Rule

If a patch changes document meaning, structure, ordering, or finalized visible content, it is a semantic commit.

Semantic commits must be:

- atomic
- ordered
- epoch-guarded
- non-stale
- deterministic under deterministic replay

Anything else is enrichment and may be delayed, coalesced, or dropped.

## 2) Semantic vs Enrichment

The audited patch-family map lives in `docs/PATCH_CLASSIFICATION_LEDGER.md`.

### Semantic commits

Semantic work includes:

- block insertion, deletion, replacement, or reorder
- list topology changes
- table structure changes
- code block line structure changes
- MDX state transitions that change visible meaning
- finalization
- any patch that can make previously committed content disappear or move

Semantic work must never depend on adaptive backpressure or frame-budget heuristics for correctness.

### Enrichment commits

Enrichment work includes:

- syntax highlighting decoration
- non-semantic metadata
- optional diagnostics
- decorative UI-only state derived from already-correct semantic output

Enrichment may be:

- coalesced
- deferred
- superseded by newer enrichment for the same block epoch
- disabled under safety mode

## 3) Block Integrity Invariants

At every committed semantic state:

1. Every committed block must be internally valid for its type.
2. No committed semantic container may exist in an invalid empty state.
3. A committed list container must not exist without committed list items unless that state is valid final markdown output.
4. A committed table row must not have a cell count that conflicts with the committed table shape.
5. A committed code block must preserve stable line ordering and contiguous line identity.
6. A committed MDX block must not silently lose content between states.

Unmanaged generic nodes publish their canonical range and metadata with content.
`setProps.props.range` carries the physical authored range; `props.meta` replaces
the metadata object, `null` clears it, and omission retains it. `Patch.meta` is
the separate ordering/classification envelope. Core and React consume these
reserved fields without turning them into presentation props or mutating earlier
cold values. These fields cannot replace managed code, table or paragraph source
ownership or bypass its guards.

Managed table rows are immutable fixed-range records, not child `NodeRecord`s.
Tail append, provisional-row retraction, and re-extension are atomic under the
owner generation and expected revision; `processedTo` never regresses. The
Live consumers retain one root-owned append-only input document and expose
managed table source through immutable windows capped to each owner's current
range. Standalone cold snapshots without a baseline use honest per-block slices;
they never invent text between blocks.

A native table block in `closed` state has committed source while the document
input session may remain active. This is not worker `FINALIZED`. Dependency
updates may change only affected inline meaning on closed or finalized table
rows/header when owner generation, expected revision, and unchanged source
identity match. These updates remain valid after worker `FINALIZED` under
semantic ordering guards. `appendTableRows` cannot grow a same-generation
finalized table.

Native root paragraphs use owner-scoped source and immutable
`ParagraphSpanRecord`s. `appendParagraph` is a semantic tail transaction guarded
by owner ID, generation, and expected revision. Its required `sourceAppend`
contains exactly authored bytes newly entering the owner's source range, never
the full prefix, and has no optional or legacy whole-raw payload alternative.
`fromSpan` identifies the changed tail; a span-changing append starts at
`completeSpanCount`. Completed span records and authored bytes remain immutable.

Metadata-only progress and closed-to-finalized lifecycle patches carry an empty
suffix and no new span records. Provisional-tail retraction also carries an
empty suffix and cannot remove completed source. The reducer rejects stale
generation or revision, a regressing `processedTo` or completed-span frontier,
a changed owner start, a suffix-length mismatch, and changed retained
provisional bytes on re-extension.

Live `INITIALIZED` roots carry `inputSource: { generation, raw }`, including an
empty baseline, and its generation matches the worker message. Each later
worker-admitted chunk is an ordered, non-coalescable semantic
`appendInputSource` at the root with the exact UTF-16 offset and new bytes.
Consumers validate the generation and point before mutation. Input retention
does not rebuild semantic root children or count as semantic completion,
ordinal progress, or owner progress.


Every live `WorkerOut` PATCH envelope carries the root document generation that
was current when the envelope was created. Consumers reject a generation
mismatch before queue admission and again at commit; reset and detach invalidate
queued batches. Delivery must never assign a generation from the receiver's
current state. This root generation is independent of the `tx`/epoch ordering
tuple and of native owner generations.
Code, table, and paragraph source windows share that one consumer document.
Native owners validate `sourceAppend` against their own root range and carry
only the exact newly owned authored suffix. An owner suffix may include an LF
retained by an earlier root append. Root input generation is separate from
native owner generations. Same-bounds dependency meaning updates retain the
existing source window and cannot absorb later definitions.

Each paragraph span retains its stable ID and index, absolute UTF-16 source
range, source revision, and provisional flag, alongside prepared inline nodes,
attempted-reference labels, and optional typed
`ParagraphSpanChildSnapshot`s. Native mixed children use the `paragraph-text`,
`paragraph-html`, or `paragraph-mdx` type with stable IDs and absolute ranges.
Their prepared order and ranges remain authoritative; consumers do not rebuild
them by reparsing the parent paragraph.

`ParagraphBlockSourceMetadata` records owner ID, generation, revision, state,
`processedTo`, complete and total span counts, and the owned source range. An
open paragraph may retain a provisional tail. A closed paragraph has no
provisional span and may only advance to `finalized` without changing source,
span boundaries, or processing frontier. `closed` is paragraph-owner state, not
the worker's document-level `FINALIZED` message. A same-generation finalized
paragraph cannot accept source growth or reopen. If raw engine input grows a
finalized EOF paragraph, the engine replaces its owner under a fresh generation.
A root paragraph ended by a following root sibling, and a root fenced code block
ended by its closing fence, settle directly to `finalized`: later input cannot
change their source, so worker `FINALIZE` leaves them untouched and costs only
the open tail. A nested paragraph stays `closed` until its container finalizes,
because container finalization can still move its end.

`updateParagraphSpans` is a semantic, source-neutral update. It carries only
dependency-affected prepared spans and requires matching owner generation,
expected revision, next revision, span index, expected span source revision, and
unchanged span source identity. It preserves authored bytes, source ranges, and
span boundaries, and remains valid for closed or finalized owners when ordering
guards pass. A continued reference title may update dependent prepared meaning;
the first definition keeps precedence.

The default public native paragraph append path emits these owner-scoped changes
without a global `getBlocks()` projection or document-wide MDX scan. Consumers
that request a complete `Block` projection perform explicit cold materialization.

Core source preparation uses `AppendSourceDocument.stageAppend(text)` without
mutating canonical source. Its reader combines the captured canonical prefix
and offered suffix; it never chains earlier staged readers or copies the
completed source directory. `commit()` appends once only while its exact base
remains current, returns false for a stale base, and is idempotent after success.
Higher-level semantic guards must all pass before calling it.
`createSourceWindow(snapshot, from, to)` exposes a capped, zero-origin UTF-16
reader for that authored range. Old windows and staged readers remain unchanged
after later appends; full materialization is explicit cold work.

Live source consumers stage the complete baseline and node validation before
resetting prior state. A live snapshot without `inputSource` is an incompatible
producer, not a block-based reconstruction request. Empty input is a valid
baseline; static artifacts remain version 1 and cold block exports do not
materialize the complete root input as routine append work.

Inline JSX tags and expressions belong to their paragraph or list-item projection. They must preserve surrounding prose and component allowlists without gaining block-module evaluation. A complete standalone component owns its source as block MDX and remains inert unless admitted by the restricted policy's host registrations. Registrations use `defineContentComponent`; narrowed source-prop types require a type-predicate validator. Only serializable name/render-condition descriptors cross the worker boundary; component callbacks and native projected children remain host-side.

The trusted lane is separate from native parsing: a host may submit one complete authored-document revision for explicit trusted preparation and evaluation. The worker never compiles or evaluates authored modules. `FINALIZED` means native semantic completion only; it does not promise trusted compilation, projection, or host render commit readiness.

Compiler-authored native phrasing children retain their exact source ranges, whitespace and shared inline preparation without gaining a synthetic paragraph wrapper. One prepared native paragraph may cover an exact contiguous run of compiler inline children; render its body once and use typed continuations only for the covered slots. Document-wide reference definitions may split compiler phrasing differently from a local native parse; this does not justify a whole-document Worker reparse or synthetic per-token owners. Real Markdown block children retain their block views. An exact compiler JSX flow frame owns its body; descendant regions resolve through their own native or compiler child slots, not as additional roots. Canonical prepared children are authoritative, including an empty tree; inactive HTML copies are not additional ownership sources. Missing/duplicate owners, partial coverage, gaps, overlap and crossings of non-inline children remain errors.

Recognized restricted-component headers have a registration-aware native boundary: the completed opening-header line does not absorb the following Markdown heading, paragraph, list or fence merely because there is no blank separator. Preserve any same-line body suffix and document-relative child ranges. This exception does not change ordinary CommonMark HTML blocks or activate component syntax inside code or comments; incomplete and invalid headers remain unadmitted literal source.

`renderWhen: "closed"` suppresses only an open native component. A finalized incomplete body that passes validation remains rendered with its diagnostic; an incomplete opening header remains literal and does not invoke the host component.

Native `InlineCode` spans own their literal contents. Mixed-content projection must not promote braces or tags inside them to MDX or HTML, including multi-backtick spans and code inside prepared quotes or lists. Direct compilation, worker patches, and serialized resets must preserve the same code text.

Registered paragraph wrappers receive their projected inline group through the existing `children` prop and retain their truthful raw, inline, and metadata props. Until the separate approved P6 API migration, the legacy full-source-props path explicitly materializes a cold `Block`; it is not flat append work. Native prepared children remain authoritative, so custom wrappers must consume the supplied `children` projection rather than reconstructing JSX from raw prose.

HTML portions of mixed paragraphs and list items retain owner-prepared sanitized trees through patches and serialization. Registry URL transforms and descendant drop/unwrap policies apply to those trees without reintroducing filtered HTML. Registered quote wrappers remain active while streaming and when the prepared quote is empty.

Quoted prose and lists retain the native cold tree's separate paragraph, list, and list-item children in authored order. Returning from a nested quote to a sibling list must not move that list into the quote or fuse item text into the preceding paragraph. Real worker PATCH consumers and serialized resets must project the same child identities and topology.

## 4) Ordering Invariants

Every semantic envelope must have a strictly monotonic identity tuple:

- `streamSeq`
- `parseEpoch`
- `tx`

The renderer must reject:

- stale epochs
- duplicate semantic transactions
- out-of-order semantic transactions from older epochs

Rejection is not a warning-only event. It is a correctness-preserving action.

## 5) Final-State Parity

When streaming input is complete and finalization has finished:

1. The final streamed semantic output must match a cold parse of the full final content.
2. This parity must hold for normalized block semantics, text content, and final HTML output.
3. No provisional native nodes or pending native semantic transactions may remain.

This is stronger than "looks right in the demo". Final parity is a release requirement.

`FINALIZED` is the native semantic barrier. Trusted whole-document compilation and rendering are a separate host-owned lifecycle and may still be in progress after native finalization. Native final-state parity does not claim trusted-MDX readiness; checks of trusted output must observe that lifecycle separately.

## 6) Intermediate-State Safety

Intermediate output may be incomplete. It may not be semantically wrong.

Allowed:

- truncated paragraph tails
- provisional shells for unstable code/list/table/MDX tails
- delayed enrichment

Not allowed:

- empty hallucinated nested lists
- partially committed invalid table rows
- out-of-order committed code lines
- speculative semantic trees produced from unconfirmed lookahead boundaries

If the system is unsure, the tail remains provisional.

## 7) Stable-Prefix Rules

### Lists

- Nested list containers are committed only when they contain at least one committed item.
- Unstable tail list structure stays provisional.
- If list topology must change, the unstable region is semantically replaced as a unit.

### Tables

- Header and body rows commit only after row integrity is stable.
- Tail rows remain provisional until delimiters and cell boundaries are known.

- Managed table rows use stable owner-derived row/cell identities and exact authored UTF-16 ranges.
- `appendTableRows` replaces only a provisional tail and appends rows; it never resends or materializes the completed prefix.
- `updateTableRows` carries only dependency-affected inline meaning changes. Row/header source identity, raw slices and ranges stay unchanged; a header-only update does not traverse body rows.
- Owner generation, expected revision and row source revision guard each atomic table mutation. Stale commands leave the index and visible snapshot unchanged.
- The fixed-range row index preserves historical readers; explicit cold `getBlocks()` materialization is allowed to read the complete table.
- Configured row virtualization remains available while the table is streaming; streaming state alone does not disable it.
### Code blocks

- Live schema-2 native code uses `NodeSnapshot.code` (`CodeBlockSnapshot`) with
  typed `CodeLineRecord`s.
- `appendCode` commits semantic changed-tail source updates; `decorateCode`
  carries decoration-only row updates.
- Owner generation and semantic source revision are distinct from each row's
  last source-change revision. Unchanged completed rows and historical readers
  remain immutable.
- Exact authored raw source is retained independently of dedented display lines.
  Full source, HTML and cold snapshots are explicit O(N) reads, not routine
  append payloads or finalize repairs.

## 8) Lookahead Rules

Lookahead is parser-internal and context-aware.

It may:

- classify a tail as provisional
- delay commitment of unstable inline structure

It may not:

- create committed semantic identity from speculative closures
- leak invalid semantic structure into the committed DOM

Nested contexts such as list item + emphasis + math + MDX are governed by the same rule: ambiguous tails stay provisional.

### Bounded provisional input in 1.0

The provisional scanner checks source length before completeness scanning and starts its provider timer before the scanning pass. Inputs over `maxScanChars: 512` skip speculative repair, including closed strings. A `raw` decision describes the unresolved tail, not the entire paragraph: completed inline formatting within the scan window remains visible. Open code and math tails and text beyond the window stay literal until more input resolves them or the block finalizes. Oversized finalized/nonprovisional complete content is preserved; within-budget finalized projection keeps its existing behavior rather than globally forbidding repairs.

Declared default caps are `maxNewlines: 2`, `maxSyntheticOps: 6`, `maxNestingDepth: 8`, `maxValidationFailures: 1`, and `maxProviderMs: 5`, alongside `maxScanChars: 512`. The cooperative timer is not a measured latency guarantee. These bounds do not establish the separate ordering-tuple, automatic safety-mode, or metrics requirements elsewhere in this historical contract.

## 9) Scheduler Rules

The scheduler is a correctness-preserving dispatcher, not a semantic arbiter.

### Semantic queue

- strict FIFO
- atomic apply
- no semantic splitting by frame budget
- flushed before enrichment

### Enrichment queue

- coalesced
- frame-budgeted
- droppable under load

If correctness and smoothness conflict, correctness wins.

## 10) Safety Mode

Safety mode must be available in demo, harness, and tests.

Safety mode is triggered by conditions such as:

- stale semantic patch detection
- semantic queue backlog spikes
- store invariant violations
- deterministic replay divergence

In safety mode the system may:

- disable enrichment
- force block-level semantic replacement for risky tails
- surface diagnostics

It must not silently continue with known-invalid semantics.

## 11) Required Metrics

The runtime must expose counters for:

- semantic envelope count
- enrichment envelope count
- stale patch discard count
- epoch mismatch count
- atomic semantic commit duration
- semantic queue backlog max
- enrichment drop count
- store invariant violations
- empty semantic container rejections
- code append guard rejections

These metrics support correctness, not just performance.

## 12) Required Fast Gate

The correctness fast gate must keep these command families green:

```bash
npm run test:regression:seeded-smoke
npm run test:regression:scheduler-parity
npm run test:benchmarks:methodology
```

Supporting merge-time gates still include:

```bash
npm run docs:build
npm run test:regression:html
npm run test:regression:styles
```

`seeded-smoke` owns high-risk final-HTML convergence.

Seeded marker-containing fixtures use their selected ordinary scenario's exact final golden when eligible. Marker-only fixtures use their existing eligible S5 golden. Every seed must match that golden and the first replay; missing goldens remain failures. Replay errors must exit nonzero after page, context, and browser cleanup without replacing the original failure.

`scheduler-parity` owns scheduler-mode final-HTML equivalence for the promoted fixtures.

`test:benchmarks:methodology` owns the public benchmark terminology contract so docs, site copy, and harness settings do not drift silently.

## 13) CI vs Release Discipline

CI-required guards:

- `npm run test:benchmarks:methodology`
- `npm run test:regression:scheduler-parity`
- `npm run test:regression:seeded-smoke:server`
- `npm run docs:build`
- `npm run docs:check-links`

Release-only / characterization commands:

- `npm run perf:characterize:scheduler`
- wider local perf investigations that are intended for analysis rather than merge gating

Policy and operational references:

- [`BASELINE_UPDATE_POLICY.md`](./BASELINE_UPDATE_POLICY.md)
- [`STREAMING_MARKDOWN_RELEASE_CHECKLIST.md`](./STREAMING_MARKDOWN_RELEASE_CHECKLIST.md)

The rule is simple: contract checks and parity checks belong in CI; exploratory characterization does not.

Scheduler-parity and HTML-regression failures must write inspectable artifacts under `tests/regression/artifacts/` so failures can be debugged without rerunning blind.

## 14) Required Test Gates

Every escaped bug class must map to:

- one fixture
- one invariant
- one scenario or deterministic seed

Minimum required gates:

- unit invariants
- worker integration tests
- store/scheduler integration tests
- deterministic replay
- HTML regression checkpoints
- style/computed-geometry checks for high-risk CSS surfaces

## 15) Practical Decision Rule

When evaluating a change:

- If it changes meaning, it is semantic.
- If the state is structurally unsafe, it stays provisional.
- If a patch arrives for the wrong epoch, it is discarded.
- If a test checks only final screenshots, it is not enough.

This contract is the standard for future optimization work. Optimization is allowed only when it preserves this model.
