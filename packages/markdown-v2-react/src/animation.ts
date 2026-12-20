import type { AnimatedAnimationName, AnimatedProp } from "./types";

const BUILTIN_ANIMATION_NAMES: Record<string, string> = {
  fadeIn: "stream-mdx-fade-in",
  blurIn: "stream-mdx-blur-in",
  slideUp: "stream-mdx-slide-up",
};

export interface ResolvedAnimatedOptions {
  animation: AnimatedAnimationName;
  animationName: string;
  duration: number;
  durationStr: string;
  easing: string;
  sep: "word" | "char";
  stagger: number;
  maxBacklogMs: number;
  scope: "open-blocks" | "last-block";
  className: string;
  animateWhitespace: boolean;
}

export const DEFAULT_ANIMATED_OPTIONS: ResolvedAnimatedOptions = {
  animation: "fadeIn",
  animationName: "stream-mdx-fade-in",
  duration: 150,
  durationStr: "150ms",
  easing: "ease-out",
  sep: "word",
  stagger: 20,
  maxBacklogMs: 320,
  scope: "open-blocks",
  className: "stream-mdx-anim",
  animateWhitespace: true,
};

export function resolveAnimatedOptions(prop: AnimatedProp | undefined): ResolvedAnimatedOptions | null {
  if (!prop) return null;
  if (prop === true) return DEFAULT_ANIMATED_OPTIONS;
  const animation = prop.animation ?? DEFAULT_ANIMATED_OPTIONS.animation;
  const duration = typeof prop.duration === "number" ? prop.duration : DEFAULT_ANIMATED_OPTIONS.duration;
  return {
    animation,
    animationName: prop.className !== undefined && prop.animation === undefined
      ? ""
      : BUILTIN_ANIMATION_NAMES[animation] ?? animation,
    duration,
    durationStr: `${duration}ms`,
    easing: prop.easing ?? DEFAULT_ANIMATED_OPTIONS.easing,
    sep: prop.sep ?? DEFAULT_ANIMATED_OPTIONS.sep,
    stagger: typeof prop.stagger === "number" ? prop.stagger : DEFAULT_ANIMATED_OPTIONS.stagger,
    maxBacklogMs: typeof prop.maxBacklogMs === "number" ? prop.maxBacklogMs : DEFAULT_ANIMATED_OPTIONS.maxBacklogMs,
    scope: prop.scope ?? DEFAULT_ANIMATED_OPTIONS.scope,
    className: prop.className ?? DEFAULT_ANIMATED_OPTIONS.className,
    animateWhitespace: prop.animateWhitespace ?? DEFAULT_ANIMATED_OPTIONS.animateWhitespace,
  };
}

export const STREAM_MDX_ANIMATION_CSS = `
@keyframes stream-mdx-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes stream-mdx-blur-in {
  from {
    opacity: 0;
    filter: blur(4px);
  }
  to {
    opacity: 1;
    filter: blur(0px);
  }
}

@keyframes blurIn {
  from {
    opacity: 0;
    filter: blur(4px);
  }
  to {
    opacity: 1;
    filter: blur(0px);
  }
}

@keyframes stream-mdx-slide-up {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes slideUp {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.stream-mdx-anim {
  display: inline;
  animation-name: var(--sm-anim-name, stream-mdx-fade-in);
  animation-duration: var(--sm-anim-duration, 150ms);
  animation-timing-function: var(--sm-anim-easing, ease-out);
  animation-delay: var(--sm-anim-delay, 0ms);
  animation-fill-mode: both;
}

@media (prefers-reduced-motion: reduce) {
  .stream-mdx-anim {
    animation: none !important;
  }
}
`.trim();

const WHITESPACE_REGEX = /\s/;

export function splitWordSegments(text: string): string[] {
  const result: string[] = [];
  let current = "";
  let inWhitespace = false;
  for (const char of text) {
    const isSpace = WHITESPACE_REGEX.test(char);
    if (isSpace !== inWhitespace && current) {
      if (isSpace) {
        current += char;
        inWhitespace = true;
        continue;
      }
      result.push(current);
      current = "";
    }
    current += char;
    inWhitespace = isSpace;
  }
  if (current) {
    result.push(current);
  }
  return result;
}

export function splitTextSegments(text: string, sep: "word" | "char"): string[] {
  if (sep === "char") {
    return Array.from(text);
  }
  return splitWordSegments(text);
}

/** A render may be abandoned. Only mounted spans can consume stagger time. */
export class AnimationRenderPlan {
  private cursor = 0;
  private readonly textParts: string[] = [];
  private arrivals = 0;
  private delays?: number[];
  private nextDelay = 0;

  constructor(
    readonly blockKey: string,
    private readonly timeline: AnimationTimeline,
    private readonly stagger: number,
    private readonly previousText: string,
  ) {}

  addSegment(text: string, animate: boolean): React.RefCallback<HTMLSpanElement> | undefined {
    this.textParts.push(text);
    const visible = this.matchesPreviousText(text);
    if (!animate) return undefined;
    if (visible) return this.timeline.retainSpan;
    this.arrivals++;
    return this.mountSpan;
  }

  private readonly mountSpan = (element: HTMLSpanElement | null): void => {
    if (!element || !this.timeline.registerSpan(element)) return;
    this.delays ??= this.timeline.schedule(this.arrivals, this.stagger);
    element.style.setProperty("--sm-anim-delay", `${this.delays[this.nextDelay++] ?? 0}ms`);
  };

  getRenderedText(): string {
    return this.textParts.join("");
  }

  private matchesPreviousText(text: string): boolean {
    if (this.cursor >= this.previousText.length) return false;
    if (this.previousText.startsWith(text, this.cursor)) {
      this.cursor += text.length;
      return true;
    }
    // Markdown delimiters and destinations disappear on promotion. Walk the
    // old projection only forward, so repeated words after it are still new.
    let alreadyVisible = false;
    for (const character of text) {
      while (this.cursor < this.previousText.length) {
        const previousCodePoint = this.previousText.codePointAt(this.cursor);
        if (previousCodePoint === undefined) break;
        const previousCharacterLength = previousCodePoint > 0xffff ? 2 : 1;
        if (this.previousText.startsWith(character, this.cursor)) {
          this.cursor += character.length;
          alreadyVisible = true;
          break;
        }
        this.cursor += previousCharacterLength;
      }
    }
    return alreadyVisible;
  }
}

export class AnimationTimeline {
  private now: () => number;
  private maxBacklogMs: number;
  private stagger: number;
  private committedEndTime = 0;
  private cursorEndTime = 0;
  private passActive = false;
  private nodeStates = new Map<string, { count: number; delays: number[] }>();
  private readonly blockText = new Map<string, string>();
  private readonly mountedSpans = new WeakSet<HTMLSpanElement>();
  private readonly committedPlans = new WeakSet<AnimationRenderPlan>();

  constructor(options?: { now?: () => number; maxBacklogMs?: number; stagger?: number }) {
    this.now = options?.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.maxBacklogMs = options?.maxBacklogMs ?? 320;
    this.stagger = options?.stagger ?? 20;
  }

  updateOptions(options: { maxBacklogMs?: number; stagger?: number }): void {
    if (typeof options.maxBacklogMs === "number") this.maxBacklogMs = options.maxBacklogMs;
    if (typeof options.stagger === "number") this.stagger = options.stagger;
  }

  createRenderPlan(blockKey: string, stagger: number = this.stagger): AnimationRenderPlan {
    return new AnimationRenderPlan(blockKey, this, stagger, this.blockText.get(blockKey) ?? "");
  }

  registerSpan(element: HTMLSpanElement): boolean {
    if (this.mountedSpans.has(element)) return false;
    this.mountedSpans.add(element);
    return true;
  }

  // The same native text span can move to another React subtree as a
  // paragraph settles. Never cancel an in-progress animation on a retained
  // element, but don't play it again on its replacement, even for custom CSS.
  readonly retainSpan = (element: HTMLSpanElement | null): void => {
    if (!element || !this.registerSpan(element)) return;
    element.style.animationName = "none";
  };

  commitRenderPlan(plan: AnimationRenderPlan): void {
    if (this.committedPlans.has(plan)) return;
    this.committedPlans.add(plan);
    this.blockText.set(plan.blockKey, plan.getRenderedText());
  }

  beginPass(currentTime: number = this.now()): void {
    if (!this.passActive) {
      this.passActive = true;
      this.cursorEndTime = Math.min(
        Math.max(this.committedEndTime, currentTime),
        currentTime + this.maxBacklogMs,
      );
      if (typeof queueMicrotask === "function") {
        queueMicrotask(() => this.commitPass());
      } else {
        setTimeout(() => this.commitPass(), 0);
      }
    }
  }

  commitPass(): void {
    this.committedEndTime = this.cursorEndTime;
    this.passActive = false;
  }

  schedule(count: number, stagger: number = this.stagger, currentTime: number = this.now()): number[] {
    this.beginPass(currentTime);
    if (count <= 0) return [];
    const d = Math.max(0, stagger);
    const maxDeadline = currentTime + this.maxBacklogMs;
    const start = Math.min(Math.max(this.cursorEndTime, currentTime), maxDeadline);
    const step = count > 1 ? Math.min(d, Math.max(0, maxDeadline - start) / (count - 1)) : d;
    const baseDelay = Math.max(0, start - currentTime);
    this.cursorEndTime = Math.min(start + count * step, maxDeadline);
    const delays: number[] = [];
    for (let i = 0; i < count; i++) {
      delays.push(Math.min(this.maxBacklogMs, Math.round(baseDelay + i * step)));
    }
    return delays;
  }

  getNodeState(key: string): { count: number; delays: number[] } {
    let state = this.nodeStates.get(key);
    if (!state) {
      state = { count: 0, delays: [] };
      this.nodeStates.set(key, state);
    }
    return state;
  }

  reset(): void {
    this.committedEndTime = 0;
    this.cursorEndTime = 0;
    this.passActive = false;
    this.nodeStates.clear();
    this.blockText.clear();
  }

  releasePrefix(prefix: string): void {
    const prefixColon = `${prefix}:`;
    for (const key of this.nodeStates.keys()) {
      if (key === prefix || key.startsWith(prefixColon)) {
        this.nodeStates.delete(key);
      }
    }
    for (const key of this.blockText.keys()) {
      if (key === prefix || key.startsWith(prefixColon)) {
        this.blockText.delete(key);
      }
    }
  }
}

export interface RenderInlineAnimationContext {
  isFinalized?: boolean;
  animated?: ResolvedAnimatedOptions | null;
  timeline?: AnimationTimeline | null;
  nodeKeyPrefix?: string;
}
