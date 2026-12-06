import DOMPurify from "dompurify";
import rough from "roughjs";
import type { RoughSVG } from "roughjs/bin/svg";

/**
 * Turn a clean model-authored SVG into a hand-drawn one: every shape is
 * re-drawn with rough.js, geometry gets a shared pencil-noise filter, and text
 * is kept crisp in its own group.
 */
export interface SketchOptions {
  roughness?: number;
  bowing?: number;
  seed?: number;
  noise?: boolean;
}

const GEOMETRY = new Set(["line", "rect", "circle", "ellipse", "polyline", "polygon", "path"]);

/**
 * Whether an attribute of a model-written SVG element may stay. The SVG is put
 * on the page as markup, so an event handler (onclick, onmouseover, ...) would
 * run as script on the board's origin. Links may only point inside the SVG
 * (<use href="#id">); styles may not fetch anything.
 */
export function safeSvgAttr(element: string, name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (n.startsWith("on")) return false;
  if (n === "href" || n === "xlink:href") return element === "use" && value.trim().startsWith("#");
  if (n === "xmlns:xlink") return false;
  if (n === "style" && /url\(|@import|expression|javascript:/i.test(value)) return false;
  return true;
}

/** An animation that would rewrite an event handler or a link is a way around safeSvgAttr. */
function unsafeAnimation(el: Element): boolean {
  const target = (el.getAttribute("attributeName") ?? "").toLowerCase();
  if (target.startsWith("on") || target.endsWith("href")) return true;
  return ["values", "to", "from", "by"].some((a) => /javascript:/i.test(el.getAttribute(a) ?? ""));
}

export function sketchSvg(svgText: string, opts: SketchOptions = {}): string {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const src = doc.documentElement;
  if (src.nodeName !== "svg") return "";

  const out = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const viewBox = src.getAttribute("viewBox") ?? `0 0 ${src.getAttribute("width") ?? 300} ${src.getAttribute("height") ?? 200}`;
  out.setAttribute("viewBox", viewBox);
  out.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  out.style.overflow = "visible";

  const rc: RoughSVG = rough.svg(out, {
    options: { roughness: opts.roughness ?? 0.9, bowing: opts.bowing ?? 1, seed: opts.seed ?? 7, strokeWidth: 1.6 },
  });

  const noiseId = "wb-pencil-noise";
  const geom = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const text = document.createElementNS("http://www.w3.org/2000/svg", "g");
  if (opts.noise !== false) {
    out.appendChild(noiseFilter(noiseId));
    geom.setAttribute("filter", `url(#${noiseId})`);
  }
  geom.setAttribute("data-wb", "geometry");
  text.setAttribute("data-wb", "text");
  text.setAttribute("data-fade", "");

  walk(src, geom, text, rc, new Map());
  out.appendChild(geom);
  out.appendChild(text);
  // Belt and braces: the result is set as innerHTML, so it goes through the
  // same sanitizer as text blocks, with the SVG and filter profiles.
  return DOMPurify.sanitize(new XMLSerializer().serializeToString(out), { USE_PROFILES: { svg: true, svgFilters: true } });
}

/**
 * Each part of a diagram carries a key made from what the tutor wrote for it,
 * so when the same diagram is sent again with more parts the board can tell
 * which parts are new and draw only those. Two identical parts get #1, #2.
 */
function partKey(el: Element, seen: Map<string, number>): string {
  const attrs = Array.from(el.attributes)
    .map((a) => `${a.name}=${a.value}`)
    .sort()
    .join(" ");
  const base = hash(`${el.nodeName.toLowerCase()} ${attrs} ${el.textContent ?? ""}`);
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return `${base}#${n}`;
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Closed shapes a label can sit inside; a mark on that label circles the shape. */
const CLOSED = new Set(["rect", "circle", "ellipse", "polygon"]);

function walk(node: Element, geom: SVGGElement, text: SVGGElement, rc: RoughSVG, keys: Map<string, number>) {
  for (const child of Array.from(node.children)) {
    const name = child.nodeName.toLowerCase();
    if (name === "script" || name === "foreignobject" || name === "image" || name === "a") continue;
    if (name === "text") {
      const t = cleanText(child);
      t.setAttribute("data-k", partKey(child, keys));
      text.appendChild(t);
      continue;
    }
    if (name === "g" || name === "svg") {
      const gg = document.createElementNS("http://www.w3.org/2000/svg", "g");
      copyTransform(child, gg);
      const tg = document.createElementNS("http://www.w3.org/2000/svg", "g");
      copyTransform(child, tg);
      walk(child, gg, tg, rc, keys);
      if (gg.childNodes.length) geom.appendChild(gg);
      if (tg.childNodes.length) text.appendChild(tg);
      continue;
    }
    if (!GEOMETRY.has(name)) continue;
    const drawn = drawShape(child, rc);
    if (drawn) {
      copyTransform(child, drawn);
      drawn.setAttribute("data-k", partKey(child, keys));
      if (CLOSED.has(name)) drawn.setAttribute("data-closed", "");
      geom.appendChild(drawn);
    }
  }
}

function num(el: Element, attr: string, fallback = 0): number {
  const v = parseFloat(el.getAttribute(attr) ?? "");
  return Number.isFinite(v) ? v : fallback;
}

function style(el: Element) {
  const stroke = el.getAttribute("stroke") ?? "#222";
  const fillAttr = el.getAttribute("fill");
  const fill = fillAttr && fillAttr !== "none" ? fillAttr : undefined;
  const strokeWidth = num(el, "stroke-width", 1.6);
  return {
    stroke: stroke === "none" ? "none" : stroke,
    strokeWidth,
    fill,
    fillStyle: "hachure" as const,
    hachureGap: 5,
    fillWeight: 0.8,
  };
}

function drawShape(el: Element, rc: RoughSVG): SVGGElement | null {
  const name = el.nodeName.toLowerCase();
  const s = style(el);
  switch (name) {
    case "line":
      return rc.line(num(el, "x1"), num(el, "y1"), num(el, "x2"), num(el, "y2"), s);
    case "rect":
      return rc.rectangle(num(el, "x"), num(el, "y"), num(el, "width"), num(el, "height"), s);
    case "circle":
      return rc.circle(num(el, "cx"), num(el, "cy"), num(el, "r") * 2, s);
    case "ellipse":
      return rc.ellipse(num(el, "cx"), num(el, "cy"), num(el, "rx") * 2, num(el, "ry") * 2, s);
    case "polyline":
    case "polygon": {
      const pts = parsePoints(el.getAttribute("points") ?? "");
      if (pts.length < 2) return null;
      return name === "polygon" ? rc.polygon(pts, s) : rc.linearPath(pts, s);
    }
    case "path": {
      const d = el.getAttribute("d");
      return d ? rc.path(d, s) : null;
    }
  }
  return null;
}

function parsePoints(points: string): [number, number][] {
  const nums = points.trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push([nums[i], nums[i + 1]]);
  return out;
}

function copyTransform(from: Element, to: Element) {
  const t = from.getAttribute("transform");
  if (t) to.setAttribute("transform", t);
}

function cleanText(el: Element): Element {
  const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
  for (const a of Array.from(el.attributes)) {
    if (!safeSvgAttr("text", a.name, a.value)) continue;
    if (a.name === "font-family") continue;
    t.setAttribute(a.name, a.value);
  }
  t.setAttribute("font-family", "var(--wb-font-head)");
  t.textContent = el.textContent;
  return t;
}

function noiseFilter(id: string): SVGDefsElement {
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  defs.innerHTML = `
    <filter id="${id}" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3" result="noise"/>
      <feColorMatrix in="noise" type="luminanceToAlpha" result="alpha"/>
      <feComponentTransfer in="alpha" result="grain"><feFuncA type="table" tableValues="0 0 0 0.35 0.7 1"/></feComponentTransfer>
      <feComposite in="grain" in2="SourceGraphic" operator="in" result="grainOnShape"/>
      <feFlood flood-color="#ffffff" flood-opacity="0.45" result="white"/>
      <feComposite in="white" in2="grainOnShape" operator="in" result="speckle"/>
      <feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="speckle"/></feMerge>
    </filter>`;
  return defs;
}

/**
 * Animated SVG written by the tutor (@motion): shown as drawn, with SMIL
 * animation kept and anything executable or external stripped.
 */
const MOTION_ALLOWED = new Set([
  "svg", "g", "defs", "line", "rect", "circle", "ellipse", "polyline", "polygon", "path", "text", "tspan", "title",
  "animate", "animatetransform", "animatemotion", "mpath", "set", "lineargradient", "radialgradient", "stop", "clippath", "mask", "use", "style",
]);

export function motionSvg(svgText: string): string {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const root = doc.documentElement;
  if (root.nodeName !== "svg") return "";
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      const name = child.nodeName.toLowerCase();
      const animation = name.startsWith("animate") || name === "set";
      if (!MOTION_ALLOWED.has(name) || (animation && unsafeAnimation(child))) {
        child.remove();
        continue;
      }
      for (const a of Array.from(child.attributes)) {
        if (!safeSvgAttr(name, a.name, a.value)) child.removeAttribute(a.name);
        else if (a.name === "font-family") child.setAttribute("font-family", "var(--wb-font-head)");
      }
      if (name === "style" && /url\(|@import|expression/i.test(child.textContent ?? "")) child.remove();
      else walk(child);
    }
  };
  for (const a of Array.from(root.attributes)) if (!safeSvgAttr("svg", a.name, a.value)) root.removeAttribute(a.name);
  walk(root);
  root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  if (!root.getAttribute("viewBox")) root.setAttribute("viewBox", "0 0 300 200");
  root.removeAttribute("width");
  root.removeAttribute("height");
  return new XMLSerializer().serializeToString(root);
}
