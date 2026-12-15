import { STREAM_MDX_SCHEMA_VERSION } from "@stream-mdx/core";

import assert from "node:assert";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compileMarkdownSnapshotDirect } from "../src/direct-compile";
import { compileMarkdownSnapshot } from "../src/node/index";
import {
  compileMarkdownSnapshotDirect as compilePublicDirect,
  createMarkdownSnapshotCompiler,
} from "@stream-mdx/worker/direct";
import { createInlineEngineWorker } from "../src/engine/transport";
import { createWorkerHarness } from "./worker-test-harness";
import { projectConsumerBlocks } from "./consumer-block-projection";


async function runDirectCompileParityTest(): Promise<void> {
  const text = [
    "# Edge-safe compile",
    "",
    "Paragraph with `inline` code and a table.",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| alpha | 1 |",
    "",
    "```ts",
    "export const answer = 42;",
    "```",
    "",
    "## Repeated heading",
    "### Repeated heading",
  ].join("\n");

  const init = {
    docPlugins: {
      footnotes: true,
      html: true,
      mdx: true,
      tables: true,
      callouts: false,
      math: true,
      codeHighlighting: "final" as const,
      outputMode: "html" as const,
    },
    prewarmLangs: ["typescript"],
    themes: { light: "min-light", dark: "nord" },
    syntax: {
      contractVersion: 1 as const,
      inline: [{ name: "ticket", pattern: { source: "#([A-Z]+-\\d+)" }, attrs: { id: 1 } }],
    },
    html: { allowRaw: true, allowedTags: { kbd: [] }, literalTagContent: ["kbd"] },
  };

  const [nodeResult, directResult] = await Promise.all([
    compileMarkdownSnapshot({
      text,
      init,
      hashSalt: "direct-parity",
      workerOptions: {
        workerBundle: resolveTestWorkerBundle(),
      },
    }),
    compileMarkdownSnapshotDirect({ text, init, hashSalt: "direct-parity" }),
  ]);

  assert.deepStrictEqual(projectConsumerBlocks(directResult.blocks), projectConsumerBlocks(nodeResult.blocks), "Direct compile consumer output should match worker_threads compile output");
  assert.deepStrictEqual(directResult.artifact.tocHeadings ?? [], nodeResult.artifact.tocHeadings ?? [], "Direct compile TOC headings should match worker_threads compile");
  assert.strictEqual(directResult.artifact.hash, nodeResult.artifact.hash, "Direct compile hash should match worker_threads compile hash");
  assert.strictEqual(directResult.artifact.configHash, nodeResult.artifact.configHash, "Direct compile config hash should match worker_threads compile config hash");
  assert.strictEqual(directResult.artifact.contentHash, nodeResult.artifact.contentHash, "Direct compile content hash should match worker_threads compile content hash");
  assert.deepStrictEqual(nodeResult.artifact.init, init, "Node snapshot artifacts must preserve every public init field");
  assert.deepStrictEqual(directResult.artifact.init, init, "Direct snapshot artifacts must preserve the same init configuration");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(nodeResult.artifact)).init, init, "Serialized Node artifacts must retain themes, syntax rules and HTML policy");
}

async function runHostWorkerCompletionWithFrozenTimersTest(): Promise<void> {
  const extensionId = "host-worker-frozen-timers";
  const worker = createInlineEngineWorker({ extensionId });
  const compiler = createMarkdownSnapshotCompiler({ extensionId, worker });
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let watchdog: NodeJS.Timeout | undefined;
  try {
    Reflect.set(globalThis, "setTimeout", () => undefined);
    const deadline = new Promise<never>((_, reject) => {
      watchdog = originalSetTimeout(
        () => reject(new Error("Host-worker snapshot compilation relied on a macrotask timer.")),
        2_000,
      );
    });
    const result = await Promise.race([
      compiler.compile({ text: "# Host worker completion" }),
      deadline,
    ]);
    assert.strictEqual(result.artifact.tocHeadings?.length, 1, "host-worker completion must retain the initial TOC patch");
  } finally {
    Reflect.set(globalThis, "setTimeout", originalSetTimeout);
    if (watchdog !== undefined) originalClearTimeout(watchdog);
    worker.terminate();
  }
}


function resolveTestWorkerBundle(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(here, "..");
  const hostedPath = path.join(pkgRoot, "dist/hosted/markdown-worker.js");
  if (!existsSync(hostedPath)) {
    execSync("npm run build:hosted", { cwd: pkgRoot, stdio: "inherit" });
  }
  return hostedPath;
}

async function runDirectTransportIsolationTest(): Promise<void> {
  const text = "Root[^note].\n\n> Nested[^note].\n\n[^note]: Actual definition.\n";
  const init = { prewarmLangs: [], docPlugins: { footnotes: true, html: false, mdx: false, math: false, tables: false, callouts: false } };
  const beforeFirst = ["self", "postMessage"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  try {
    const first = await compilePublicDirect({ text, init });
    for (const [key, descriptor] of beforeFirst) assert.deepStrictEqual(Object.getOwnPropertyDescriptor(globalThis, key), descriptor, `initial direct compilation must not install ${key}`);
    const harness = await createWorkerHarness();
    const transportMessages = await harness.send({ type: "INIT", schemaVersion: STREAM_MDX_SCHEMA_VERSION, initialContent: "Other transport owns its own document.", prewarmLangs: [] });
    assert.ok(transportMessages.some((message) => message.type === "INITIALIZED"));
    const beforeSecond = ["self", "postMessage"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const second = await compilePublicDirect({ text, init });
    assert.deepStrictEqual(
      projectConsumerBlocks(second.blocks),
      projectConsumerBlocks(first.blocks),
      "cached public direct compilation must retain its consumer output across another real worker runtime",
    );
    for (const [key, descriptor] of beforeSecond) assert.deepStrictEqual(Object.getOwnPropertyDescriptor(globalThis, key), descriptor, `direct compilation must not replace ${key}`);
  } finally {
    for (const [key, descriptor] of beforeFirst) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

await runDirectCompileParityTest();
await runHostWorkerCompletionWithFrozenTimersTest();
await runDirectTransportIsolationTest();
console.log("direct compile parity test passed");
