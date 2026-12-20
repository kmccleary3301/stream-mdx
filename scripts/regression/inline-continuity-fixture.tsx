import { STREAM_MDX_ANIMATION_CSS, StreamingMarkdown, type StreamingMarkdownHandle } from "@stream-mdx/react";
import React from "react";
import { createRoot } from "react-dom/client";

const syntax = { contractVersion: 1, inline: [{ name: "highlight", trigger: "==", pattern: { source: "==([^=\\n]+)==" } }] } as const;
const renderers = [React.createRef<StreamingMarkdownHandle>(), React.createRef<StreamingMarkdownHandle>()];

declare global {
  interface Window {
    replayInline: (speed: number) => Promise<void>;
  }
}

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
createRoot(document.body).render(
  <>
    <style>{STREAM_MDX_ANIMATION_CSS}</style>
    {renderers.map((ref, index) => (
      <section key={index}>
        <h2>{index ? "With inline extension" : "Default parser"}</h2>
        <StreamingMarkdown
          ref={ref}
          engine="main"
          syntax={index ? syntax : undefined}
          animated={index === 0 ? true : !reduced && { scope: "last-block", className: "arrival" }}
          caret={false}
        />
      </section>
    ))}
  </>,
);

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
window.replayInline = async (speed) => {
  const deadline = performance.now() + 10_000;
  while (!renderers.every((ref) => ref.current?.getState().workerReady)) {
    if (performance.now() >= deadline) throw new Error("Inline engine did not start");
    await pause(16);
  }
  const active = renderers.map((ref) => {
    if (!ref.current) throw new Error("Missing renderer");
    return ref.current;
  });
  const append = async (text: string) => {
    for (const handle of active) handle.append(text);
    await Promise.all(active.map((handle) => handle.waitForIdle()));
  };
  await append("Keep `firstValue` visible and **preserve** the existing words. ");
  await pause(400);
  document.body.dataset.tracking = "true";
  await pause(40);
  for (const chunk of [
    "Check `", "line", "Width", "` and `", "tabSize", "` before ", "**reviewing", " changes", "**. ",
    "Then inspect ", "[the report", "](https://example.org/report)", ". ",
    "Each section includes the expected result, the actual result and a reproducible example. ".repeat(6),
    "Leave `", "unfinished",
  ]) {
    await append(chunk);
    await pause(135 / speed);
  }
  await pause(200);
  await Promise.all(active.map((handle) => handle.finalize()));
  await pause(300);
};
