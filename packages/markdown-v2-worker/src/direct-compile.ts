import type { EngineExtensions } from "./engine/types";
import { MarkdownEngine } from "./engine";
import {
  PATCH_ROOT_ID,
  STREAM_MDX_SCHEMA_VERSION,
  applyPatchBatch,
  createInitialSnapshot,
  type Block,
  type DocumentSnapshot,
  type TocHeading,
  type WorkerIn,
  type WorkerOut,
} from "@stream-mdx/core";

type WorkerInitMessage = Extract<WorkerIn, { type: "INIT" }>;

export interface SnapshotArtifactV1 {
  version: 1;
  schemaId: "streammdx.snapshot.v1";
  createdAt: string;
  hash: string;
  contentHash: string;
  configHash: string;
  hashSalt?: string;
  blocks: Block[];
  tocHeadings?: TocHeading[];
  init?: {
    docPlugins?: WorkerInitMessage["docPlugins"];
    contentPolicy?: WorkerInitMessage["contentPolicy"];
    contentComponents?: WorkerInitMessage["contentComponents"];
    prewarmLangs?: string[];
    themes?: WorkerInitMessage["themes"];
    syntax?: WorkerInitMessage["syntax"];
    html?: WorkerInitMessage["html"];
    mathOptions?: WorkerInitMessage["mathOptions"];
    linkDestinations?: WorkerInitMessage["linkDestinations"];
    extensionId?: WorkerInitMessage["extensionId"];
    highlightEngine?: WorkerInitMessage["highlightEngine"];
  };
}

export interface CompileMarkdownSnapshotDirectOptions {
  text: string;
  init?: Omit<WorkerInitMessage, "type" | "initialContent" | "schemaVersion">;
  hashSalt?: string;
  cache?: {
    dir: string;
    key?: string;
    readOnly?: boolean;
  };
  timeoutMs?: number;
  settleMs?: number;
  finalize?: boolean;
}

export interface CompileMarkdownSnapshotDirectResult {
  blocks: Block[];
  snapshot: DocumentSnapshot;
  artifact: SnapshotArtifactV1;
  fromCache: boolean;
}

type InlineWorkerScope = {
  onmessage?: ((event: MessageEvent<WorkerIn>) => void | Promise<void>) | null;
};

type NodeFsLike = {
  readFile(filePath: string, encoding: "utf8"): Promise<string>;
  mkdir(dirPath: string, options: { recursive: true }): Promise<void>;
  writeFile(filePath: string, data: string, encoding: "utf8"): Promise<void>;
};

type NodePathLike = {
  join(...segments: string[]): string;
  dirname(filePath: string): string;
};

type NodeCacheRuntime = {
  fs: NodeFsLike;
  path: NodePathLike;
};

const runtimePromises = new Map<string, Promise<InlineWorkerScope>>();
let nodeCacheRuntimePromise: Promise<NodeCacheRuntime | null> | null = null;
let activeQueue: WorkerOut[] | null = null;
let compileChain: Promise<void> = Promise.resolve();

function withCompileLock<T>(fn: () => Promise<T>): Promise<T> {
  let resolveChain = () => {};
  const next = new Promise<void>((resolve) => {
    resolveChain = resolve;
  });
  const previous = compileChain;
  compileChain = next;

  return previous
    .catch(() => undefined)
    .then(async () => {
      try {
        return await fn();
      } finally {
        resolveChain();
      }
    });
}

async function ensureWorkerRuntimeLoaded(
  extensions?: EngineExtensions,
  extensionId?: string,
): Promise<InlineWorkerScope> {
  const key = extensionId ?? "";
  const existing = runtimePromises.get(key);
  if (existing) return existing;
  const engine = new MarkdownEngine({
    post(message) {
      activeQueue?.push(message);
    },
    ...(extensions === undefined ? {} : { extensions }),
    ...(extensionId === undefined ? {} : { extensionId }),
  });
  const runtime = Promise.resolve({
    onmessage(event: MessageEvent<WorkerIn>) {
      return engine.handle(event.data);
    },
  });
  runtimePromises.set(key, runtime);
  return runtime;
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(value && typeof (value as { then?: unknown }).then === "function");
}

async function dispatchWorkerMessage(
  scope: InlineWorkerScope,
  message: WorkerIn,
  timeoutMs: number,
): Promise<WorkerOut[]> {
  const queue: WorkerOut[] = [];
  activeQueue = queue;
  try {
    const task = scope.onmessage ? scope.onmessage({ data: message } as MessageEvent<WorkerIn>) : undefined;
    const awaited = isPromiseLike(task) ? task.then(() => undefined) : Promise.resolve();
    await withTimeout(awaited, timeoutMs, `[stream-mdx] direct compile timed out during ${message.type}`);
    return queue;
  } finally {
    activeQueue = null;
  }
}

/**
 * One compile's channel to a worker. `send` resolves on the request's terminal message; anything
 * posted after it (INIT's trailing TOC patch) is returned by the next `send` or by `drain`.
 */
interface DispatchSession {
  send(message: WorkerIn, timeoutMs: number): Promise<WorkerOut[]>;
  drain(): WorkerOut[];
  close(): void;
}

function openInProcessSession(loadScope: () => Promise<InlineWorkerScope>): DispatchSession {
  return {
    // The engine posts synchronously inside the awaited message task, so nothing trails it.
    send: async (message, timeoutMs) => await dispatchWorkerMessage(await loadScope(), message, timeoutMs),
    drain: () => [],
    close: () => undefined,
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return await promise;
  }
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function firstWorkerError(messages: WorkerOut[]): string | null {
  const errorMessage = messages.find((message): message is Extract<WorkerOut, { type: "ERROR" }> => message.type === "ERROR");
  if (!errorMessage) return null;
  return `Worker error (${errorMessage.phase}): ${errorMessage.error.message}`;
}

function extractPatches(messages: WorkerOut[], generation: number): Extract<WorkerOut, { type: "PATCH" }>[] {
  return messages.filter(
    (message): message is Extract<WorkerOut, { type: "PATCH" }> =>
      message.type === "PATCH" && message.generation === generation,
  );
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const primitive = JSON.stringify(value);
    return primitive === undefined ? "null" : primitive;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  const body = entries.map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`).join(",");
  return `{${body}}`;
}

function fallbackHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

async function sha256Hex(input: string): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return fallbackHash(input);
    const bytes = new TextEncoder().encode(input);
    const digest = await subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return fallbackHash(input);
  }
}

async function buildHashes(text: string, init: CompileMarkdownSnapshotDirectOptions["init"], hashSalt: string | undefined) {
  const hashPayload = stableStringify({
    schemaVersion: STREAM_MDX_SCHEMA_VERSION,
    text,
    init: init ?? null,
    salt: hashSalt ?? null,
  });
  const configPayload = stableStringify({
    schemaVersion: STREAM_MDX_SCHEMA_VERSION,
    init: init ?? null,
    salt: hashSalt ?? null,
  });
  const [hash, contentHash, configHash] = await Promise.all([
    sha256Hex(hashPayload),
    sha256Hex(text),
    sha256Hex(configPayload),
  ]);
  return { hash, contentHash, configHash };
}

async function getNodeCacheRuntime(): Promise<NodeCacheRuntime | null> {
  if (nodeCacheRuntimePromise) return nodeCacheRuntimePromise;
  nodeCacheRuntimePromise = (async () => {
    try {
      const dynamicImport = new Function("specifier", "return import(specifier);") as (
        specifier: string,
      ) => Promise<unknown>;
      const fsModule = (await dynamicImport("node:fs/promises")) as NodeFsLike;
      const pathModule = await dynamicImport("node:path");
      const pathApi = ((pathModule as { default?: unknown }).default ?? pathModule) as NodePathLike;
      return {
        fs: fsModule,
        path: pathApi,
      };
    } catch {
      return null;
    }
  })();
  return nodeCacheRuntimePromise;
}

async function resolveCachePath(cache: CompileMarkdownSnapshotDirectOptions["cache"], cacheKey: string): Promise<string | null> {
  if (!cache) return null;
  const runtime = await getNodeCacheRuntime();
  if (!runtime) return null;
  return runtime.path.join(cache.dir, `${sanitizeCacheKey(cacheKey)}.json`);
}

async function readSnapshotCache(cachePath: string, hash: string): Promise<SnapshotArtifactV1 | null> {
  const runtime = await getNodeCacheRuntime();
  if (!runtime) return null;
  try {
    const raw = await runtime.fs.readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as SnapshotArtifactV1;
    if (!parsed || parsed.version !== 1 || parsed.hash !== hash || !Array.isArray(parsed.blocks)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeSnapshotCache(cachePath: string, artifact: SnapshotArtifactV1): Promise<void> {
  const runtime = await getNodeCacheRuntime();
  if (!runtime) return;
  try {
    await runtime.fs.mkdir(runtime.path.dirname(cachePath), { recursive: true });
    await runtime.fs.writeFile(cachePath, JSON.stringify(artifact, null, 2), "utf8");
  } catch {
    // ignore cache write failures
  }
}

function sanitizeCacheKey(value: string): string {
  return value.replace(/[^a-z0-9._-]+/gi, "_");
}

/**
 * Compiles markdown in-process without spawning `worker_threads`.
 *
 * This runtime is useful when a platform cannot host workers (for example edge
 * functions that disallow `worker_threads`) but still needs deterministic
 * `Block[]` snapshots from the canonical worker pipeline.
 */
async function compileMarkdownSnapshotWithDispatch(
  options: CompileMarkdownSnapshotDirectOptions,
  openSession: () => DispatchSession,
): Promise<CompileMarkdownSnapshotDirectResult> {
  return await withCompileLock(async () => {
    const session = openSession();
    try {
      return await compileWithSession(options, session);
    } finally {
      session.close();
    }
  });
}

async function compileWithSession(
  options: CompileMarkdownSnapshotDirectOptions,
  session: DispatchSession,
): Promise<CompileMarkdownSnapshotDirectResult> {
  const { text, init, hashSalt, cache, timeoutMs = 30_000, settleMs = 50, finalize = true } = options;
  const { hash, contentHash, configHash } = await buildHashes(text, init, hashSalt);
  const cacheKey = cache?.key ?? hash;
  const cachePath = await resolveCachePath(cache, cacheKey);
  if (cachePath) {
    const cached = await readSnapshotCache(cachePath, hash);
    if (cached) {
      const snapshot = createInitialSnapshot(cached.blocks);
      return {
        blocks: snapshot.getBlocks(),
        snapshot,
        artifact: cached,
        fromCache: true,
      };
    }
  }
  const initMessages = await session.send(
    {
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      initialContent: text,
      ...(init?.prewarmLangs === undefined ? {} : { prewarmLangs: init.prewarmLangs }),
      ...(init?.docPlugins === undefined ? {} : { docPlugins: init.docPlugins }),
      ...(init?.contentPolicy === undefined ? {} : { contentPolicy: init.contentPolicy }),
      ...(init?.contentComponents === undefined ? {} : { contentComponents: init.contentComponents }),
      ...(init?.themes === undefined ? {} : { themes: init.themes }),
      ...(init?.syntax === undefined ? {} : { syntax: init.syntax }),
      ...(init?.html === undefined ? {} : { html: init.html }),
      ...(init?.mathOptions === undefined ? {} : { mathOptions: init.mathOptions }),
      ...(init?.linkDestinations === undefined ? {} : { linkDestinations: init.linkDestinations }),
      ...(init?.highlightEngine === undefined ? {} : { highlightEngine: init.highlightEngine }),
      ...(init?.extensionId === undefined ? {} : { extensionId: init.extensionId }),
    },
    timeoutMs,
  );
  const initError = firstWorkerError(initMessages);
  if (initError) {
    throw new Error(initError);
  }

  const initialized = initMessages.find((message): message is Extract<WorkerOut, { type: "INITIALIZED" }> => message.type === "INITIALIZED");
  if (!initialized) {
    throw new Error("[stream-mdx] direct compile failed: worker did not emit INITIALIZED.");
  }

  if (
    initialized.schemaVersion !== STREAM_MDX_SCHEMA_VERSION ||
    !Number.isSafeInteger(initialized.generation) ||
    initialized.generation < 0 ||
    initialized.snapshot.inputSource?.generation !== initialized.generation ||
    typeof initialized.snapshot.inputSource?.raw !== "string"
  ) {
    throw new Error("Incompatible worker initialization: canonical input baseline is missing or invalid");
  }
  const snapshot = createInitialSnapshot(initialized.snapshot);
  for (const patch of extractPatches(initMessages, initialized.generation)) {
    applyPatchBatch(snapshot, patch.patches);
  }

  if (finalize) {
    const finalizeMessages = await session.send({ type: "FINALIZE" }, timeoutMs);
    const finalizeError = firstWorkerError(finalizeMessages);
    if (finalizeError) {
      throw new Error(finalizeError);
    }
    if (
      !finalizeMessages.some(
        (message) => message.type === "FINALIZED" && message.generation === initialized.generation,
      )
    ) {
      throw new Error("The direct compile worker did not finalize the initialized document generation.");
    }
    for (const patch of extractPatches(finalizeMessages, initialized.generation)) {
      applyPatchBatch(snapshot, patch.patches);
    }
  } else {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    for (const patch of extractPatches(session.drain(), initialized.generation)) {
      applyPatchBatch(snapshot, patch.patches);
    }
  }

  const artifact: SnapshotArtifactV1 = {
    version: 1,
    schemaId: "streammdx.snapshot.v1",
    createdAt: new Date().toISOString(),
    hash,
    contentHash,
    configHash,
    hashSalt: hashSalt ?? undefined,
    blocks: snapshot.getBlocks(),
    tocHeadings: (() => {
      const root = snapshot.nodes.get(PATCH_ROOT_ID);
      const maybe = root?.props?.tocHeadings;
      return Array.isArray(maybe) ? (maybe as TocHeading[]) : undefined;
    })(),
    init: init
      ? {
          ...(init.docPlugins === undefined ? {} : { docPlugins: init.docPlugins }),
          ...(init.contentPolicy === undefined ? {} : { contentPolicy: init.contentPolicy }),
          ...(init.contentComponents === undefined ? {} : { contentComponents: init.contentComponents }),
          ...(init.prewarmLangs === undefined ? {} : { prewarmLangs: init.prewarmLangs }),
          ...(init.themes === undefined ? {} : { themes: init.themes }),
          ...(init.syntax === undefined ? {} : { syntax: init.syntax }),
          ...(init.html === undefined ? {} : { html: init.html }),
          ...(init.mathOptions === undefined ? {} : { mathOptions: init.mathOptions }),
          ...(init.linkDestinations === undefined ? {} : { linkDestinations: init.linkDestinations }),
          ...(init.highlightEngine === undefined ? {} : { highlightEngine: init.highlightEngine }),
          ...(init.extensionId === undefined ? {} : { extensionId: init.extensionId }),
        }
      : undefined,
  };

  if (cachePath && !cache?.readOnly) {
    await writeSnapshotCache(cachePath, artifact);
  }

  return {
    blocks: snapshot.getBlocks(),
    snapshot,
    artifact,
    fromCache: false,
  };
}

export async function compileMarkdownSnapshotDirect(
  options: CompileMarkdownSnapshotDirectOptions,
): Promise<CompileMarkdownSnapshotDirectResult> {
  if (options.init?.extensionId !== undefined) {
    throw new Error("compileMarkdownSnapshotDirect does not accept extension identities; use createMarkdownSnapshotCompiler.");
  }
  return compileMarkdownSnapshotWithDispatch(options, () =>
    openInProcessSession(() => ensureWorkerRuntimeLoaded()),
  );
}

export interface CreateMarkdownSnapshotCompilerOptions {
  extensions?: EngineExtensions;
  extensionId: string;
  worker?: Worker;
  maxQueueSize?: number;
}

export interface MarkdownSnapshotCompiler {
  compile(options: CompileMarkdownSnapshotDirectOptions): Promise<CompileMarkdownSnapshotDirectResult>;
}

export function createMarkdownSnapshotCompiler(
  options: CreateMarkdownSnapshotCompilerOptions,
): MarkdownSnapshotCompiler {
  const { extensions, extensionId, worker, maxQueueSize = 32 } = options;
  if (!extensionId.trim()) throw new TypeError("createMarkdownSnapshotCompiler requires a non-empty extensionId.");
  if (!Number.isSafeInteger(maxQueueSize) || maxQueueSize < 1) {
    throw new RangeError("maxQueueSize must be a positive safe integer.");
  }
  let pending = 0;
  const openSession = worker
    ? () => openHostWorkerSession(worker)
    : () => openInProcessSession(() => ensureWorkerRuntimeLoaded(extensions, extensionId));
  return {
    compile(compileOptions) {
      if (pending >= maxQueueSize) {
        return Promise.reject(new Error(`Markdown snapshot compiler queue is full (maxQueueSize=${maxQueueSize}).`));
      }
      pending += 1;
      const init = { ...(compileOptions.init ?? {}), extensionId };
      return compileMarkdownSnapshotWithDispatch({ ...compileOptions, init }, openSession).finally(() => {
        pending -= 1;
      });
    },
  };
}

// One listener spans the whole compile: the worker answers in FIFO order, so INIT's trailing
// patches arrive before FINALIZED instead of being dropped between requests.
function openHostWorkerSession(worker: Worker): DispatchSession {
  const received: WorkerOut[] = [];
  let pending: { expectedType: "INITIALIZED" | "FINALIZED"; resolve: () => void } | undefined;
  const settle = () => {
    const current = pending;
    pending = undefined;
    current?.resolve();
  };
  const onMessage = (event: MessageEvent<WorkerOut>) => {
    received.push(event.data);
    if (
      event.data.type === pending?.expectedType ||
      (event.data.type === "ERROR" && event.data.meta?.terminal !== false)
    ) {
      settle();
    }
  };
  let phase: WorkerIn["type"] = "INIT";
  const onError = (event: ErrorEvent) => {
    received.push({
      type: "ERROR",
      phase,
      error: { name: "WorkerError", message: event.message || "Host markdown worker failed." },
    });
    settle();
  };
  worker.addEventListener("message", onMessage);
  worker.addEventListener("error", onError);
  return {
    async send(message, timeoutMs) {
      phase = message.type;
      const response = new Promise<void>((resolve) => {
        pending = { expectedType: message.type === "INIT" ? "INITIALIZED" : "FINALIZED", resolve };
      });
      worker.postMessage(message);
      try {
        await withTimeout(response, timeoutMs, `[stream-mdx] snapshot compile timed out during ${message.type}`);
      } finally {
        pending = undefined;
      }
      return received.splice(0);
    },
    drain: () => received.splice(0),
    close() {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    },
  };
}
