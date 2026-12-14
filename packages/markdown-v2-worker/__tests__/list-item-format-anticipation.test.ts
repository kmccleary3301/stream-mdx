import { STREAM_MDX_SCHEMA_VERSION } from "@stream-mdx/core";
import type { Block, InlineNode, Patch, WorkerOut } from "@stream-mdx/core";

import assert from "node:assert";
import { JSDOM } from "jsdom";

import { createRendererStore } from "@stream-mdx/react/renderer/store";
import type { RendererStore } from "@stream-mdx/react/renderer/store";

import { projectConsumerBlocks } from "./consumer-block-projection";
import { createWorkerHarness } from "./worker-test-harness";
import { createMarkdownSnapshotCompiler } from "../src/direct-compile";
import { MarkdownEngine } from "../src/engine/engine";

function applyPatchMessages(store: RendererStore, messages: WorkerOut[]): void {
  for (const message of messages) {
    if (message.type === "PATCH") store.applyPatches(message.patches as Patch[], { captureMetrics: false });
  }
}

function listMarkup(store: RendererStore, needle: string): string {
  const projection = projectConsumerBlocks(store.getBlocks()).find(
    (block) => block.type === "list" && block.raw?.includes(needle),
  );
  assert.ok(projection, `expected a cold list export containing ${JSON.stringify(needle)}`);
  return projection.markup;
}

async function runListAnticipationTest(): Promise<void> {
  const harness = await createWorkerHarness();
  const store = createRendererStore();
  const initMessages = await harness.send({
    type: "INIT",
    schemaVersion: STREAM_MDX_SCHEMA_VERSION,
    initialContent: "",
    prewarmLangs: [],
    docPlugins: {
      footnotes: true,
      html: true,
      mdx: true,
      tables: true,
      callouts: true,
      math: true,
      formatAnticipation: true,
    },
  });
  const init = initMessages.find((message): message is Extract<WorkerOut, { type: "INITIALIZED" }> => message.type === "INITIALIZED");
  assert.ok(init, "worker did not emit INITIALIZED");
  store.resetSnapshot(init.snapshot);

  const targetText = "Handling missing values in nested list emphasis";
  const partialNestedList = ["1. Root item", `   - **${targetText}`].join("\n");
  applyPatchMessages(store, await harness.send({ type: "APPEND", text: partialNestedList }));

  let markup = listMarkup(store, targetText);
  let hasStrong = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const document = new JSDOM(markup).window.document;
    hasStrong = [...document.querySelectorAll("strong")].some((element) => element.textContent?.includes(targetText));
    if (hasStrong || attempt === 2) break;
    applyPatchMessages(store, await harness.send({ type: "SET_CREDITS", credits: 1 }));
    markup = listMarkup(store, targetText);
  }

  const text = new JSDOM(markup).window.document.body.textContent ?? "";
  assert.ok(
    hasStrong || text.includes(`**${targetText}`),
    `nested list emphasis must be rendered or its authored delimiters preserved, got: ${text}`,
  );
  if (hasStrong) {
    assert.ok(!text.includes("**"), `rendered strong content must not expose raw delimiters, got: ${text}`);
  }
}

async function runWorkerBudgetStatus(
  text: string,
  lookaheadBudgets?: { maxScanChars?: number; maxNewlines?: number },
): Promise<unknown> {
  const messages: WorkerOut[] = [];
  const engine = new MarkdownEngine({ post: (message) => messages.push(message) });
  try {
    await engine.handle({
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      initialContent: "",
      docPlugins: {
        formatAnticipation: { inline: true },
        ...(lookaheadBudgets === undefined ? {} : { lookaheadBudgets }),
      },
    });
    await engine.handle({ type: "APPEND", text });
    await engine.handle({ type: "DUMP_BLOCKS" });
  } finally {
    engine.dispose();
  }
  const dump = messages.findLast((message) => message.type === "DUMP_BLOCKS");
  assert.ok(dump?.type === "DUMP_BLOCKS");
  const paragraph = dump.blocks.find((block) => block.type === "paragraph");
  assert.ok(paragraph);
  return paragraph.payload.meta?.inlineStatus;
}

function isInlineNode(value: unknown): value is InlineNode {
  return typeof value === "object" && value !== null && "kind" in value && typeof value.kind === "string";
}

function listItemInline(nested: unknown): InlineNode[][] {
  if (!isRecord(nested)) return [];
  const items: unknown[] = Array.isArray(nested.children) ? nested.children : [];
  return items.map((item) => {
    if (!isRecord(item)) return [];
    const props = isRecord(item.props) ? item.props : null;
    const inline: unknown = props?.inline;
    if (Array.isArray(inline)) return inline.filter(isInlineNode);

    const children: unknown[] = Array.isArray(item.children) ? item.children : [];
    return children.flatMap((child) => {
      if (!isRecord(child) || !isRecord(child.paragraph)) return [];
      const spans: unknown[] = Array.isArray(child.paragraph.spans) ? child.paragraph.spans : [];
      return spans.flatMap((span) => {
        if (!isRecord(span)) return [];
        const nodes: unknown[] = Array.isArray(span.nodes) ? span.nodes : [];
        return nodes.filter(isInlineNode);
      });
    });
  });
}

async function runLongSettledListItems(chunkSize: number): Promise<void> {
  const messages: WorkerOut[] = [];
  const engine = new MarkdownEngine({ post: (message) => messages.push(message) });
  const longTail = "the remaining zero-compute gates before spending GPU hours ".repeat(10);
  const markdown = [
    "Tracks:",
    "",
    `1. **First track:** wire [aperture_export.py](/Users/k/p/aperture_export.py) ${longTail}`,
    `2. **Second track:** drive [wave3_prep.py](/Users/k/p/wave3_prep.py) ${longTail}`,
    "3. **Third track:** short.",
    "",
    "**Cadence:** one milestone at a time.",
  ].join("\n");
  try {
    await engine.handle({
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      initialContent: "",
      docPlugins: { tables: true, math: true, html: true },
    });
    for (let offset = 0; offset < markdown.length; offset += chunkSize) {
      await engine.handle({ type: "APPEND", text: markdown.slice(offset, offset + chunkSize) });
    }
    await engine.handle({ type: "FINALIZE" });
    await engine.handle({ type: "DUMP_BLOCKS" });
  } finally {
    engine.dispose();
  }

  const dump = messages.findLast((message) => message.type === "DUMP_BLOCKS");
  assert.ok(dump?.type === "DUMP_BLOCKS");
  const list = dump.blocks.find((block) => block.type === "list");
  assert.ok(list);
  const items = listItemInline(list.payload.meta?.preparedNested);
  assert.strictEqual(items.length, 3);
  for (const inline of items) {
    assert.strictEqual(inline[0]?.kind, "strong");
    assert.ok(!inline.some((node) => node.kind === "text" && node.text.includes("**")));
  }
  assert.ok(items[0]?.some((node) => node.kind === "link"));
  assert.ok(items[1]?.some((node) => node.kind === "link"));
}

async function runLookaheadBudgetInitTests(): Promise<void> {
  const longInline = `**${"x".repeat(600)}`;
  assert.strictEqual(await runWorkerBudgetStatus(longInline), "raw");
  assert.strictEqual(await runWorkerBudgetStatus(longInline, { maxScanChars: 768 }), "anticipated");
  assert.strictEqual(await runWorkerBudgetStatus("*one\ntwo"), "anticipated");
  assert.strictEqual(await runWorkerBudgetStatus("*one\ntwo", { maxNewlines: 0 }), "raw");

  const compiler = createMarkdownSnapshotCompiler({ extensionId: "inline-lookahead-budget-snapshot" });
  const compiled = await compiler.compile({
    text: longInline,
    init: {
      docPlugins: {
        formatAnticipation: { inline: true },
        lookaheadBudgets: { maxScanChars: 768 },
      },
    },
    finalize: false,
    settleMs: 0,
  });
  const paragraph = compiled.blocks.find((block) => block.type === "paragraph");
  assert.ok(paragraph);
  const inline = paragraphInline(paragraph);
  assert.strictEqual(inline[0]?.kind, "strong");
  assert.ok(!inline.some((node) => node.kind === "text" && node.text.includes("**")));
}

function paragraphInline(block: Block): InlineNode[] {
  if (Array.isArray(block.payload.inline) && block.payload.inline.length > 0) return block.payload.inline;
  const paragraph: unknown = block.payload.meta?.paragraph;
  if (!isRecord(paragraph) || !Array.isArray(paragraph.spans)) return [];
  const spans: unknown[] = paragraph.spans;
  return spans.flatMap((span) => {
    if (!isRecord(span)) return [];
    const nodes: unknown[] = Array.isArray(span.nodes) ? span.nodes : [];
    return nodes.filter(isInlineNode);
  });
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function rawTableRows(blocks: readonly Block[]): string[][] {
  const tableBlock = blocks.find((block) => block.type === "table");
  const table: unknown = tableBlock?.payload.meta?.table;
  if (!isRecord(table) || !Array.isArray(table.rows)) return [];
  return table.rows.map((row: unknown) => {
    if (!isRecord(row) || !Array.isArray(row.cells)) return [];
    return row.cells.flatMap((cell: unknown) =>
      isRecord(cell) && typeof cell.raw === "string" ? [cell.raw] : [],
    );
  });
}

async function runMathAwareTableTests(): Promise<void> {
  const compiler = createMarkdownSnapshotCompiler({ extensionId: "math-pipes-in-table-test" });
  const markdown = "| Left | Formula |\n| --- | --- |\n| x | $P(a|b)$ |";
  const withOption = await compiler.compile({
    text: markdown,
    init: {
      docPlugins: { tables: true, mathPipesInTables: true },
      mathOptions: { singleDollar: "currency-safe" },
    },
  });
  assert.deepStrictEqual(rawTableRows(withOption.blocks)[0], ["x", "$P(a|b)$"]);

  const currency = await compiler.compile({
    text: "| First | Second |\n| --- | --- |\n| $5 | $10 |",
    init: {
      docPlugins: { tables: true, mathPipesInTables: true },
      mathOptions: { singleDollar: "currency-safe" },
    },
  });
  assert.deepStrictEqual(rawTableRows(currency.blocks)[0], ["$5", "$10"]);

  const withoutOption = await compiler.compile({
    text: markdown,
    init: { docPlugins: { tables: true } },
  });
  assert.notDeepStrictEqual(rawTableRows(withoutOption.blocks)[0], ["x", "$P(a|b)$"]);
}
async function runUnmatchedSelfClosingAnchorTest(): Promise<void> {
  const messages: WorkerOut[] = [];
  const engine = new MarkdownEngine({ post: (message) => messages.push(message) });
  const markdown = [
    '- **"Using <A/>"** appears in the header.',
    "",
    "- **Tests:** cover inheritance.",
    "",
    "The remaining work continues later.",
    "",
    'See <a href="https://example.com">the link</a>.',
  ].join("\n");
  try {
    await engine.handle({
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      initialContent: "",
      docPlugins: { html: true, tables: true },
      html: { unmatchedAnchors: "literal-bare" },
    });
    for (let offset = 0; offset < markdown.length; offset += 1) {
      await engine.handle({ type: "APPEND", text: markdown.slice(offset, offset + 1) });
    }
    await engine.handle({ type: "FINALIZE" });
    await engine.handle({ type: "DUMP_BLOCKS" });
  } finally {
    engine.dispose();
  }

  const dump = messages.findLast((message) => message.type === "DUMP_BLOCKS");
  assert.ok(dump?.type === "DUMP_BLOCKS");
  const list = dump.blocks.find((block) => block.type === "list");
  assert.ok(list);
  const header = listItemInline(list.payload.meta?.preparedNested)[0] ?? [];
  assert.ok(
    header.some(
      (node) => node.kind === "strong" && node.children.some((child) => child.kind === "text" && child.text.includes("<A/>")),
    ),
    "the unmatched self-closing anchor stays literal inside the completed list item",
  );

  const laterProse = dump.blocks.find(
    (block) => block.type === "paragraph" && block.payload.raw === "The remaining work continues later.",
  );
  assert.ok(laterProse, "the following paragraph remains a separate block");
  const laterLinkParagraph = dump.blocks.find(
    (block) => block.type === "paragraph" && block.payload.raw?.startsWith("See <a "),
  );
  assert.ok(laterLinkParagraph, "the following anchor remains in its own paragraph");
  const laterLink = laterLinkParagraph.payload.inline?.find(
    (node) => node.kind === "html" && node.tagName === "a",
  );
  assert.ok(laterLink?.kind === "html");
  assert.equal(laterLink.attributes?.href, "https://example.com");
}


await runUnmatchedSelfClosingAnchorTest();


await runLookaheadBudgetInitTests();
for (const chunkSize of [7, 64, 300]) {
  await runLongSettledListItems(chunkSize);
}
await runListAnticipationTest();
await runMathAwareTableTests();
console.log("list-item format anticipation test passed");
