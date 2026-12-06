import type { LessonEvent, TurnState } from "@openstudy/shared";

/**
 * Keeps the board and the voice in step, one at a time. A person can read or
 * listen, not both, so the pacer never writes while the voice is speaking:
 * the tutor's events arrive as fast as the model writes them, and the pacer
 * lets them through in order like a teacher at a whiteboard who writes a
 * piece, steps back so it can be read, and then explains it. Writing and
 * diagrams wait for the spoken line before them to end, a spoken line waits
 * for the writing before it plus a moment to look at it, marks land with the
 * line that points at them, and "your turn" waits for the voice to stop.
 */
export type PacedItem = { kind: "event"; event: LessonEvent } | { kind: "turn"; state: TurnState; options?: string[]; auto?: boolean; wait?: boolean };

export interface PacerHooks {
  /** Land an item on the board (state, transcript, caret). */
  apply: (item: PacedItem) => void;
  /** Speak a line and call `done` once it has been heard. Returns a cancel. */
  speak: (text: string, done: () => void) => () => void;
  /** How long a line takes to say, in ms. */
  estimateMs: (text: string) => number;
  now?: () => number;
}

/** Characters per second the pen writes. The voice is silent while it does. */
export const WRITE_RATE = 90;
/** Characters the pen may hold ready while idle, so a new line starts at once. */
const IDLE_BUDGET = 12;
/**
 * After something new lands on the board the voice waits, so the student can
 * look at it before it is explained: a base, plus time per character written,
 * within a floor and a ceiling. A diagram, picture or page counts as a fixed amount.
 */
export const LOOK_BASE_MS = 700;
export const LOOK_PER_CHAR_MS = 20;
export const LOOK_PER_DRAWING_MS = 1500;
export const LOOK_MIN_MS = 1000;
export const LOOK_MAX_MS = 4000;
export const TICK_MS = 50;
/**
 * The tutor puts a picture up and then talks about it ("See the skater?").
 * While a picture is still being drawn, everything after it waits (the next
 * line, the next blocks, so the camera stays on it), up to this long. When it
 * is drawn the camera comes back to it before the lesson carries on.
 */
export const IMAGE_WAIT_MS = 15000;

interface Speaking {
  ended: boolean;
  cancel: () => void;
  guard: ReturnType<typeof setTimeout> | null;
}

export class Pacer {
  private queue: PacedItem[] = [];
  private speaking: Speaking | null = null;
  private paused = false;
  /** Held until the page may play sound (a reload needs a click first). Separate from the student's pause. */
  private held = false;
  /** Pictures placed on the board but not drawn yet, with the time the voice stops waiting for each. */
  private drawing = new Map<string, number>();
  private budget = IDLE_BUDGET;
  /** What has landed since the voice last spoke: characters written and things drawn. */
  private shown = { chars: 0, drawings: 0 };
  /** The voice stays quiet until this time, so what was just written can be looked at. */
  private lookUntil = 0;
  private lastTick: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly hooks: PacerHooks) {
    this.now = hooks.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    this.lastTick = this.now();
  }

  get pending(): number {
    return this.queue.length;
  }

  push(item: PacedItem) {
    // A finished picture does not wait its turn: it fills a frame already on the
    // board, and the speech queued behind it may be waiting for exactly this.
    if (item.kind === "event" && item.event.type === "image.update") {
      const up = item.event;
      const heldForIt = this.drawing.has(up.id);
      this.drawing.delete(up.id);
      // Still queued (a pregenerated picture is ready before its frame lands): fold
      // the result into the queued frame so it lands drawn. Otherwise fill it now.
      const i = this.queue.findIndex((q) => q.kind === "event" && q.event.type === "block.add" && q.event.block.id === up.id);
      const queued = i === -1 ? null : this.queue[i];
      if (queued && queued.kind === "event" && queued.event.type === "block.add" && queued.event.block.type === "image") {
        const block = queued.event.block;
        this.queue[i] = { kind: "event", event: { ...queued.event, block: { ...block, status: up.status, url: up.url ?? block.url } } };
      } else {
        this.hooks.apply(item);
        // The lesson was waiting on this picture: look at it before carrying on.
        if (heldForIt) {
          this.hooks.apply({ kind: "event", event: { type: "focus", id: up.id } });
          this.lookUntil = Math.max(this.lookUntil, this.now() + lookMs(this.shown.chars, Math.max(1, this.shown.drawings)));
        }
      }
      this.drain();
      return;
    }
    this.queue.push(item);
    this.drain();
  }

  /** A picture is on the board but still being drawn, and the voice has not given up on it. */
  private waitingForPicture(): boolean {
    if (!this.drawing.size) return false;
    const t = this.now();
    for (const [id, until] of this.drawing) if (until <= t) this.drawing.delete(id);
    return this.drawing.size > 0;
  }

  /** Hold everything where it is: nothing more lands. The voice is held by its owner. */
  pause() {
    this.paused = true;
    this.stopTimer();
  }

  /** Carry on from where the pause left it. */
  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.lastTick = this.now();
    this.drain();
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Hold everything back without touching the student's pause, e.g. until audio is unlocked. */
  hold(on: boolean) {
    if (this.held === on) return;
    this.held = on;
    if (on) this.stopTimer();
    else {
      this.lastTick = this.now();
      this.drain();
    }
  }

  /** Drop everything pending and stop the voice. For a board that is being replaced or handed to another tab. */
  discard(): number {
    this.paused = false;
    this.drawing.clear();
    this.endSpeech();
    const dropped = this.queue.length;
    this.queue = [];
    this.budget = IDLE_BUDGET;
    this.clearLook();
    this.stopTimer();
    return dropped;
  }

  /**
   * The student stopped the tutor. What belongs to the line they were hearing
   * lands now, silently: the server keeps everything written up to the next
   * spoken line, so the board shows the same. From the next spoken line on,
   * nothing was heard and nothing is shown. Returns how many items were dropped.
   */
  cut(): number {
    this.paused = false;
    this.drawing.clear();
    this.endSpeech();
    const next = this.queue.findIndex((q) => q.kind === "event" && q.event.type === "say");
    const keep = next === -1 ? this.queue : this.queue.slice(0, next);
    const dropped = this.queue.length - keep.length;
    this.queue = [];
    // Turn changes are not replayed: the caller sets "your turn" and the server confirms it.
    for (const item of keep) if (item.kind === "event") this.hooks.apply(item);
    this.budget = IDLE_BUDGET;
    this.clearLook();
    this.stopTimer();
    return dropped;
  }

  /** Everything pending lands now, silently. For reopened boards and new turns. */
  flush() {
    this.paused = false;
    this.drawing.clear();
    this.endSpeech();
    const items = this.queue;
    this.queue = [];
    for (const item of items) this.hooks.apply(item);
    this.budget = IDLE_BUDGET;
    this.clearLook();
    this.stopTimer();
  }

  /** Advance the pen's budget by the time elapsed and release what it covers. */
  tick() {
    const t = this.now();
    const dt = Math.max(0, t - this.lastTick) / 1000;
    this.lastTick = t;
    // The pen only earns time while it may write: the voice is quiet and text is next in line.
    // Otherwise a block held back by a spoken line would land all at once when the line ends.
    const earned = this.budget + dt * WRITE_RATE;
    this.budget = this.penIsNext() ? earned : Math.min(earned, IDLE_BUDGET);
    this.drain();
  }

  dispose() {
    this.endSpeech();
    this.stopTimer();
    this.queue = [];
  }

  private voiceBusy(): boolean {
    return !!this.speaking && !this.speaking.ended;
  }

  /** The voice is quiet and the next thing in line is text to write. */
  private penIsNext(): boolean {
    const head = this.queue[0];
    return !this.voiceBusy() && !!head && head.kind === "event" && head.event.type === "block.append";
  }

  private clearLook() {
    this.shown = { chars: 0, drawings: 0 };
    this.lookUntil = 0;
  }

  private drain() {
    if (this.paused || this.held) return;
    while (this.queue.length) {
      // A picture is still being drawn: nothing after it lands yet.
      if (this.waitingForPicture()) break;
      const item = this.queue[0];
      if (item.kind === "turn") {
        if ((item.state === "waiting" || item.state === "done") && this.voiceBusy()) break;
        this.queue.shift();
        this.hooks.apply(item);
        continue;
      }
      const e = item.event;
      if (e.type === "say") {
        if (this.voiceBusy()) break;
        // Show, then tell: what was just written gets a moment of quiet before it is explained.
        if (this.now() < this.lookUntil) break;
        this.queue.shift();
        this.hooks.apply(item);
        this.clearLook();
        this.startSpeech(e.text);
        continue;
      }
      if (isNewContent(e)) {
        // Never write while the voice is speaking: the student can read or listen, not both.
        if (this.voiceBusy()) break;
        if (e.type === "block.append") {
          const cost = visibleChars(e.html);
          if (cost > this.budget) break;
          this.budget -= cost;
          this.shown.chars += cost;
        } else if (e.type === "block.add") {
          if (e.block.type === "html") this.shown.chars += visibleChars(e.block.html);
          else this.shown.drawings += 1;
        }
        this.queue.shift();
        this.hooks.apply(item);
        this.lookUntil = this.now() + lookMs(this.shown.chars, this.shown.drawings);
        if (e.type === "block.add" && e.block.type === "image" && e.block.status === "pending") this.drawing.set(e.block.id, this.now() + IMAGE_WAIT_MS);
        continue;
      }
      // Marks, focus and removals belong to a spoken line. After one they land with it;
      // before one ("point, then explain") they wait out the look pause and land as the voice starts.
      if (this.now() < this.lookUntil) break;
      this.queue.shift();
      this.hooks.apply(item);
    }
    if (this.queue.length) this.startTimer();
    else this.stopTimer();
  }

  private startSpeech(text: string) {
    this.endSpeech();
    const estMs = this.hooks.estimateMs(text);
    const s: Speaking = { ended: false, cancel: () => {}, guard: null };
    this.speaking = s;
    let finished = false;
    const done = () => {
      // A line that was cut off (discard, flush, a newer line) reports back late
      // when its voice is stopped; that must not release the next line.
      if (finished || this.speaking !== s) return;
      finished = true;
      s.ended = true;
      if (s.guard) clearTimeout(s.guard);
      this.drain();
    };
    s.cancel = this.hooks.speak(text, done);
    // A synthesiser that never reports back must not freeze the lesson (while paused, it waits).
    const arm = () => {
      s.guard = setTimeout(() => (this.paused || this.held ? arm() : done()), estMs * 2.5 + 3000);
    };
    arm();
  }

  private endSpeech() {
    const s = this.speaking;
    if (!s) return;
    if (s.guard) clearTimeout(s.guard);
    if (!s.ended) s.cancel();
    s.ended = true;
    this.speaking = null;
  }

  private startTimer() {
    if (this.timer) return;
    this.lastTick = this.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}

/** Something new to read or look at: text, a diagram, a picture, a page, a section title. Marks that point at what is already there are not. */
function isNewContent(e: LessonEvent): boolean {
  if (e.type === "block.append" || e.type === "section") return true;
  return e.type === "block.add" && e.block.type !== "annotation";
}

/** How long the voice stays quiet after this much landed on the board. Nothing new, no wait. */
export function lookMs(chars: number, drawings: number): number {
  if (chars <= 0 && drawings <= 0) return 0;
  const ms = LOOK_BASE_MS + chars * LOOK_PER_CHAR_MS + drawings * LOOK_PER_DRAWING_MS;
  return Math.min(LOOK_MAX_MS, Math.max(LOOK_MIN_MS, ms));
}

/** Characters a reader sees in a streamed html chunk. Tags cost nothing. */
export function visibleChars(html: string): number {
  return html.replace(/<[^>]*>/g, "").length;
}

/** Rough speaking time at a given synthesiser rate: about 170 words a minute at 1x. */
export function estimateSpeechMs(text: string, rate = 1): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return (words * 60000) / (170 * Math.max(0.5, rate)) + 250;
}

/** A breath after a @continue turn before the lesson carries on, even when nothing was written. */
export const READ_BASE_MS = 800;
/** Reading time per visible character the turn wrote, on top of the narration already heard. */
export const READ_MS_PER_CHAR = 12;
/** A look of its own for each diagram, picture, page or model. */
export const READ_MS_PER_VISUAL = 2500;
export const READ_MAX_MS = 10000;

/** What a turn put on the board. */
export interface TurnLoad {
  chars: number;
  visuals: number;
}

/**
 * How long to rest after a @continue turn: the narration has been heard, but
 * the board is what the student reads, and reading takes longer than
 * listening. The student can always go on sooner.
 */
export function readingPauseMs(load: TurnLoad): number {
  return Math.min(READ_MAX_MS, READ_BASE_MS + load.chars * READ_MS_PER_CHAR + load.visuals * READ_MS_PER_VISUAL);
}
