import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { build } from "tsup";

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), "stream-mdx-inline-"));
  const videos = process.env.STREAM_MDX_VIDEO_DIR;
  if (videos) await mkdir(videos, { recursive: true });
  const browser = await chromium.launch();
  try {
    await build({
      entry: { replay: "scripts/regression/inline-continuity-fixture.tsx" }, outDir: dir,
      platform: "browser", format: "iife", target: "chrome120", minify: true,
      replaceNodeEnv: true, dts: false, config: false, silent: true,
    });
    const file = (await readdir(dir)).find((name) => name.endsWith(".js"));
    assert.ok(file);
    const size = { width: 760, height: 590 };
    const errors: string[] = [];
    for (const speed of [1, 4, 16, 0]) {
      const label = speed ? `${speed}x` : "reduced";
      const page = await browser.newPage({
        viewport: size, reducedMotion: speed ? "no-preference" : "reduce",
        ...(videos ? { recordVideo: { dir: videos, size } } : {}),
      });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setContent(`<style>
        body { background:#201f1e; color:#eee; font:16px/1.45 system-ui; margin:16px 24px }
        h2 { color:#aaa; font:14px system-ui } section { min-height:270px }
        code { background:#393736; padding:1px 4px } a { color:inherit }
        @keyframes arrive { from { opacity:0 } }
        .arrival { animation:arrive 150ms ease-out }
      </style><body></body>`);
      await page.addScriptTag({ path: path.join(dir, file) });
      const metrics = await page.evaluate(async (rate) => {
        let frames = 0, losses = 0, replacements = 0, dimmed = 0, restarts = 0, arrivals = 0;
        const sentinels = new Map<Element, Element>();
        const seen = new Set<string>();
        const animatedSections = new Set<Element>();
        const selector = ".arrival, .stream-mdx-anim";
        document.addEventListener("animationstart", (event) => {
          const word = event.target;
          if (!(word instanceof Element) || !word.matches(selector)) return;
          const section = word.closest("section");
          const token = word.textContent?.replace(/[\W_]/g, "");
          if (section && token === "reviewing") animatedSections.add(section);
          if (!token || !["Keep", "visible", "preserve", "existing", "reviewing"].includes(token)) return;
          const key = `${word.closest("section")?.querySelector("h2")?.textContent}:${token}`;
          if (seen.has(key)) restarts++;
          seen.add(key);
          arrivals++;
        });
        let done = false;
        const replay = window.replayInline(rate || 16).finally(() => { done = true; });
        while (!done) {
          await new Promise(requestAnimationFrame);
          if (!document.body.dataset.tracking) continue;
          frames++;
          for (const section of document.querySelectorAll("section")) {
            const code = section.querySelector("code");
            if (code?.textContent !== "firstValue" || section.querySelector("strong")?.textContent !== "preserve") losses++;
            if (code) {
              if (sentinels.has(section) && sentinels.get(section) !== code) replacements++;
              sentinels.set(section, code);
            }
            for (const span of section.querySelectorAll(selector)) {
              if (span.textContent?.trim() === "existing" && Number(getComputedStyle(span).opacity) < 0.99) dimmed++;
            }
          }
        }
        await replay;
        const finalized = [...document.querySelectorAll("section")].filter((section) =>
          section.querySelectorAll("code").length === 3 && section.textContent?.endsWith("Leave `unfinished"),
        ).length;
        return { frames, losses, replacements, dimmed, restarts, arrivals, finalized, animatedSections: animatedSections.size };
      }, speed);
      console.log(label, metrics);
      const video = page.video();
      await page.close();
      if (videos && video) {
        await video.saveAs(path.join(videos, `${label}.webm`));
        await video.delete();
      }
      if (!metrics.frames || metrics.finalized !== 2 || metrics.losses || metrics.replacements || metrics.dimmed ||
          metrics.restarts || Boolean(metrics.arrivals) !== Boolean(speed) || (speed === 1 && metrics.animatedSections !== 2)) {
        errors.push(`${label}: ${JSON.stringify(metrics)}`);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
}

void main();
