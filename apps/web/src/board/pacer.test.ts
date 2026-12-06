import { describe, expect, it, vi } from "vitest";
import type { LessonEvent } from "@openstudy/shared";
import { LOOK_MAX_MS, LOOK_MIN_MS, Pacer, READ_BASE_MS, READ_MAX_MS, READ_MS_PER_VISUAL, WRITE_RATE, estimateSpeechMs, lookMs, readingPauseMs, visibleChars, type PacedItem } from "./pacer";

type Block = Extract<LessonEvent, { type: "block.add" }>["block"];
const html = (id: string, text = ""): LessonEvent => ({ type: "block.add", block: { id, type: "html", column: 0, html: text } as Block });
const svg = (id: string): LessonEvent => ({ type: "block.add", block: { id, type: "svg", column: 0, svg: "<svg/>" } as Block });
const mark = (id: string, target: string): LessonEvent => ({ type: "block.add", block: { id, type: "annotation", target, kind: "circle" } as unknown as Block });
const append = (id: string, text: string): LessonEvent => ({ type: "block.append", id, html: text });
const say = (text: string): LessonEvent => ({ type: "say", text });

describe("readingPauseMs", () => {
  it("rests a breath after a bare transition, longer after a full board, and never past the cap", () => {
    expect(readingPauseMs({ chars: 0, visuals: 0 })).toBe(READ_BASE_MS);
    const text = readingPauseMs({ chars: 300, visuals: 0 });
    expect(text).toBeGreaterThan(READ_BASE_MS + 3000);
    expect(readingPauseMs({ chars: 300, visuals: 1 })).toBe(text + READ_MS_PER_VISUAL);
    expect(readingPauseMs({ chars: 5000, visuals: 4 })).toBe(READ_MAX_MS);
  });
});

function setup() {
  let t = 0;
  const applied: PacedItem[] = [];
  const spoken: { text: string; done: () => void }[] = [];
  const pacer = new Pacer({
    apply: (i) => applied.push(i),
    speak: (text, done) => {
      spoken.push({ text, done });
      return () => {};
    },
    estimateMs: () => 1000,
    now: () => t,
  });
  const advance = (ms: number) => {
    t += ms;
    pacer.tick();
  };
  const ev = (event: LessonEvent): PacedItem => ({ kind: "event", event });
  return { pacer, applied, spoken, advance, ev };
}

describe("Pacer", () => {
  it("speaks one line at a time and holds the next until the first is heard", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "First line." }));
    pacer.push(ev({ type: "say", text: "Second line." }));
    expect(spoken.map((s) => s.text)).toEqual(["First line."]);
    expect(applied).toHaveLength(1);
    spoken[0].done();
    expect(spoken.map((s) => s.text)).toEqual(["First line.", "Second line."]);
    expect(applied).toHaveLength(2);
    pacer.dispose();
  });

  it("never writes while the voice is speaking, then writes at pen speed", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev(say("A line.")));
    pacer.push(ev(html("b")));
    for (let i = 0; i < 20; i++) pacer.push(ev(append("b", "x".repeat(10))));
    const landed = () => applied.filter((i) => i.kind === "event" && i.event.type !== "say").length;
    expect(landed()).toBe(0);
    // However long the line takes, nothing is written under it.
    advance(5000);
    expect(landed()).toBe(0);
    spoken[0].done();
    // The pen did not save up time while it waited: the block is written, not dropped in whole.
    const appended = () => applied.filter((i) => i.kind === "event" && i.event.type === "block.append").length;
    expect(appended()).toBeLessThan(3);
    advance(1000);
    expect(appended()).toBeGreaterThan(5);
    expect(appended()).toBeLessThan(20);
    advance(Math.ceil((200 / WRITE_RATE) * 1000));
    expect(appended()).toBe(20);
    pacer.dispose();
  });

  it("writes first, gives a moment to look, and only then explains", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev(html("b")));
    for (let i = 0; i < 6; i++) pacer.push(ev(append("b", "x".repeat(10))));
    pacer.push(ev(say("Here is what that means.")));
    const appended = () => applied.filter((i) => i.kind === "event" && i.event.type === "block.append").length;
    expect(spoken).toHaveLength(0);
    advance(1000); // 60 characters are written well within a second
    expect(appended()).toBe(6);
    expect(spoken).toHaveLength(0);
    const look = lookMs(60, 0);
    advance(look - 100);
    expect(spoken).toHaveLength(0);
    advance(100);
    expect(spoken.map((s) => s.text)).toEqual(["Here is what that means."]);
    pacer.dispose();
  });

  it("gives a diagram its own moment before the voice talks about it", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev(svg("loop")));
    pacer.push(ev(say("Follow the arrows.")));
    expect(applied).toHaveLength(1);
    expect(spoken).toHaveLength(0);
    advance(lookMs(0, 1) - 50);
    expect(spoken).toHaveLength(0);
    advance(50);
    expect(spoken).toHaveLength(1);
    pacer.dispose();
  });

  it("lands a mark with the line that points at it, not after it", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev(say("See this word?")));
    pacer.push(ev(mark("m1", "b")));
    pacer.push(ev(html("next", "<p>Next piece</p>")));
    const ids = () => applied.flatMap((i) => (i.kind === "event" && i.event.type === "block.add" ? [i.event.block.id] : []));
    expect(ids()).toEqual(["m1"]); // the mark is there while the line is spoken; the new piece is not
    spoken[0].done();
    expect(ids()).toEqual(["m1", "next"]);
    pacer.dispose();
  });

  it("lands a mark placed before a line with that line, once the look pause is over", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev(html("b", "<p>reward</p>")));
    pacer.push(ev(mark("m1", "b")));
    pacer.push(ev(say("The reward is the feedback.")));
    const ids = () => applied.flatMap((i) => (i.kind === "event" && i.event.type === "block.add" ? [i.event.block.id] : []));
    expect(ids()).toEqual(["b"]);
    advance(lookMs(6, 0));
    expect(ids()).toEqual(["b", "m1"]);
    expect(spoken).toHaveLength(1);
    pacer.dispose();
  });

  it("does not make the voice wait when nothing new was put up", () => {
    const { pacer, spoken, ev } = setup();
    pacer.push(ev(say("One.")));
    pacer.push(ev(mark("m1", "b")));
    pacer.push(ev(say("Two.")));
    spoken[0].done();
    expect(spoken.map((s) => s.text)).toEqual(["One.", "Two."]);
    pacer.dispose();
  });

  it("holds to the rule over a whole turn: no new content while the voice is speaking", () => {
    let t = 0;
    let voice = false;
    const during: string[] = [];
    const ends: (() => void)[] = [];
    const pacer = new Pacer({
      apply: (i) => {
        if (i.kind !== "event" || i.event.type === "say") return;
        const isMark = i.event.type === "block.add" && i.event.block.type === "annotation";
        if (voice && !isMark) during.push(i.event.type);
      },
      speak: (_text, done) => {
        voice = true;
        ends.push(() => {
          voice = false;
          done();
        });
        return () => {};
      },
      estimateMs: () => 2000,
      now: () => t,
    });
    const ev = (event: LessonEvent): PacedItem => ({ kind: "event", event });
    // The old order (say, then its block), the new order (block, then say), a diagram and a section title.
    const turn: LessonEvent[] = [say("Intro."), html("a"), append("a", "y".repeat(80)), say("About a."), { type: "section", title: "Next" }, svg("d"), say("About d."), html("c", "<p>whole block</p>"), mark("m", "c"), say("About c.")];
    for (const e of turn) pacer.push(ev(e));
    pacer.push({ kind: "turn", state: "waiting" });
    for (let i = 0; i < 400 && pacer.pending; i++) {
      t += 50;
      pacer.tick();
      // Each spoken line ends 2 seconds after it started.
      if (voice && i % 40 === 39) ends.shift()?.();
    }
    while (ends.length) ends.shift()?.();
    expect(pacer.pending).toBe(0);
    expect(during).toEqual([]);
    pacer.dispose();
  });

  it("lets 'your turn' wait for the voice, and flush lands everything at once", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "Question?" }));
    pacer.push({ kind: "turn", state: "waiting", options: ["a", "b"] });
    expect(applied.some((i) => i.kind === "turn")).toBe(false);
    spoken[0].done();
    expect(applied.some((i) => i.kind === "turn")).toBe(true);

    pacer.push(ev({ type: "say", text: "More." }));
    pacer.push(ev({ type: "say", text: "And more." }));
    pacer.push({ kind: "turn", state: "waiting" });
    const before = applied.length;
    pacer.flush();
    expect(applied.length).toBe(before + 2);
    expect(spoken).toHaveLength(2); // the third line was never spoken
    pacer.dispose();
  });

  it("moves on if the synthesiser never calls back", () => {
    vi.useFakeTimers();
    const { pacer, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "Lost line." }));
    pacer.push(ev({ type: "say", text: "Next line." }));
    expect(spoken).toHaveLength(1);
    vi.advanceTimersByTime(1000 * 2.5 + 3001);
    expect(spoken).toHaveLength(2);
    pacer.dispose();
    vi.useRealTimers();
  });
});

describe("Pacer pause", () => {
  it("holds lines and turn changes while paused, and carries on after resume", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "One." }));
    pacer.pause();
    spoken[0].done();
    pacer.push(ev({ type: "say", text: "Two." }));
    pacer.push({ kind: "turn", state: "waiting" });
    expect(spoken).toHaveLength(1);
    expect(applied.some((i) => i.kind === "turn")).toBe(false);
    pacer.resume();
    expect(spoken.map((x) => x.text)).toEqual(["One.", "Two."]);
    spoken[1].done();
    expect(applied.some((i) => i.kind === "turn")).toBe(true);
    pacer.dispose();
  });
});

describe("Pacer pictures", () => {
  const picture = (id: string) =>
    ({ type: "block.add", block: { id, type: "image", column: 1, prompt: "a skater", status: "pending" } }) as never;

  it("holds the next spoken line until a pending picture is drawn", () => {
    const { pacer, spoken, advance, ev } = setup();
    pacer.push(ev(picture("skater")));
    pacer.push(ev({ type: "say", text: "See the skater?" }));
    expect(spoken).toHaveLength(0);
    pacer.push(ev({ type: "image.update", id: "skater", status: "ready", url: "/x.png" }));
    // Drawn: the student looks at it first, then the voice talks about it.
    expect(spoken).toHaveLength(0);
    advance(lookMs(0, 1));
    expect(spoken.map((x) => x.text)).toEqual(["See the skater?"]);
    pacer.dispose();
  });

  it("holds the blocks after a drawing picture too, and focuses the picture when it is drawn", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev(picture("skater")));
    pacer.push(ev({ type: "block.add", block: { id: "notes", type: "html", column: 1, html: "" } } as never));
    pacer.push(ev({ type: "say", text: "See the skater?" }));
    const landedIds = () => applied.flatMap((i) => (i.kind === "event" && i.event.type === "block.add" ? [i.event.block.id] : []));
    expect(landedIds()).toEqual(["skater"]);
    pacer.push(ev({ type: "image.update", id: "skater", status: "ready", url: "/s.png" }));
    const order = applied.map((i) => (i.kind === "event" ? i.event.type : i.kind));
    expect(order.indexOf("focus")).toBeGreaterThan(order.indexOf("image.update"));
    expect(landedIds()).toEqual(["skater", "notes"]);
    advance(LOOK_MAX_MS);
    expect(spoken.map((x) => x.text)).toEqual(["See the skater?"]);
    pacer.dispose();
  });

  it("stops waiting for a picture that takes too long", () => {
    const { pacer, spoken, advance, ev } = setup();
    pacer.push(ev(picture("slow")));
    pacer.push(ev({ type: "say", text: "Look at this." }));
    advance(14000);
    expect(spoken).toHaveLength(0);
    advance(1500);
    advance(LOOK_MAX_MS);
    expect(spoken).toHaveLength(1);
    pacer.dispose();
  });

  it("lands a pregenerated picture drawn when it was ready before its frame left the queue", () => {
    const { pacer, applied, spoken, advance, ev } = setup();
    pacer.push(ev({ type: "say", text: "First." }));
    pacer.push(ev({ type: "say", text: "Second." })); // waits for the first line
    pacer.push(ev(picture("pre"))); // queued behind it
    pacer.push(ev({ type: "say", text: "See it?" }));
    pacer.push(ev({ type: "image.update", id: "pre", status: "ready", url: "/p.png" })); // ready before its frame lands
    spoken[0].done();
    spoken[1].done();
    const landed = applied.find((i) => i.kind === "event" && i.event.type === "block.add");
    expect(landed && landed.kind === "event" && landed.event.type === "block.add" && landed.event.block.type === "image" && landed.event.block.status).toBe("ready");
    advance(lookMs(0, 1));
    expect(spoken.map((x) => x.text)).toEqual(["First.", "Second.", "See it?"]);
    pacer.dispose();
  });

  it("does not wait for drawing when the picture was already drawn, only for the look", () => {
    const { pacer, spoken, advance, ev } = setup();
    pacer.push(ev({ type: "block.add", block: { id: "done", type: "image", column: 1, prompt: "p", status: "ready", url: "/d.png" } } as never));
    pacer.push(ev({ type: "say", text: "Here it is." }));
    expect(spoken).toHaveLength(0);
    advance(lookMs(0, 1));
    expect(spoken).toHaveLength(1);
    pacer.dispose();
  });

  it("ignores a late `done` from a line that was discarded or flushed", () => {
    const { pacer, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "One." }));
    pacer.push(ev({ type: "say", text: "Two." }));
    pacer.discard();
    // The voice is stopped after the discard and reports the cut-off line as ended.
    spoken[0].done();
    pacer.push(ev({ type: "say", text: "Three." }));
    expect(spoken.map((x) => x.text)).toEqual(["One.", "Three."]);
    // The stale line ending again must not cut "Three." short or release what follows.
    pacer.push(ev({ type: "say", text: "Four." }));
    spoken[0].done();
    expect(spoken.map((x) => x.text)).toEqual(["One.", "Three."]);
    spoken[1].done();
    expect(spoken.map((x) => x.text)).toEqual(["One.", "Three.", "Four."]);
    pacer.dispose();
  });

  it("a stopped voice cannot start the next line when the pacer flushes first", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev({ type: "say", text: "One." }));
    pacer.push(ev({ type: "say", text: "Two." }));
    pacer.flush();
    spoken[0].done();
    expect(spoken).toHaveLength(1);
    expect(applied).toHaveLength(2);
    pacer.dispose();
  });

  it("hold keeps everything back, apart from the student's pause", () => {
    const { pacer, spoken, ev } = setup();
    pacer.hold(true);
    pacer.push(ev({ type: "say", text: "Hello." }));
    expect(spoken).toHaveLength(0);
    pacer.pause();
    pacer.hold(false);
    expect(spoken).toHaveLength(0); // still paused by the student
    pacer.resume();
    expect(spoken.map((x) => x.text)).toEqual(["Hello."]);
    pacer.dispose();
  });
});

describe("Pacer cut (the student stops the tutor)", () => {
  it("lands what was written for the line being heard and drops everything after it", () => {
    const { pacer, applied, spoken, ev } = setup();
    pacer.push(ev(say("Line one.")));
    pacer.push(ev(html("one")));
    pacer.push(ev(append("one", "The whole block for line one.")));
    pacer.push(ev(say("Line two.")));
    pacer.push(ev(html("two", "<p>never heard</p>")));
    pacer.push({ kind: "turn", state: "waiting", auto: true });
    expect(applied).toHaveLength(1); // only the spoken line so far
    const dropped = pacer.cut();
    const landed = applied.flatMap((i) => (i.kind === "event" ? [i.event.type === "block.add" ? i.event.block.id : i.event.type] : ["turn"]));
    expect(landed).toEqual(["say", "one", "block.append"]);
    expect(dropped).toBe(3);
    expect(pacer.pending).toBe(0);
    // The cut-off line reporting back late starts nothing.
    spoken[0].done();
    expect(spoken).toHaveLength(1);
    pacer.dispose();
  });

  it("never replays a queued turn change", () => {
    const { pacer, applied, ev } = setup();
    pacer.push(ev(say("Last line.")));
    pacer.push(ev(html("last", "<p>kept</p>")));
    pacer.push({ kind: "turn", state: "waiting", auto: true });
    pacer.cut();
    expect(applied.some((i) => i.kind === "turn")).toBe(false);
    expect(applied.filter((i) => i.kind === "event")).toHaveLength(2);
    pacer.dispose();
  });
});

describe("helpers", () => {
  it("scales the look pause with what landed, within a floor and a ceiling", () => {
    expect(lookMs(0, 0)).toBe(0);
    expect(lookMs(5, 0)).toBe(LOOK_MIN_MS);
    expect(lookMs(60, 0)).toBeGreaterThan(LOOK_MIN_MS);
    expect(lookMs(60, 0)).toBeLessThan(LOOK_MAX_MS);
    expect(lookMs(2000, 0)).toBe(LOOK_MAX_MS);
    expect(lookMs(0, 1)).toBeGreaterThan(lookMs(5, 0));
  });
  it("counts only visible characters", () => {
    expect(visibleChars("<b>hi</b> there")).toBe(8);
    expect(visibleChars("<br/>")).toBe(0);
  });
  it("estimates speech time from word count and rate", () => {
    expect(estimateSpeechMs("one two three four five six seven eight nine ten", 1)).toBeGreaterThan(3000);
    expect(estimateSpeechMs("one two", 2)).toBeLessThan(estimateSpeechMs("one two", 1));
  });
});
