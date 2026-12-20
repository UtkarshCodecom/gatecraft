"use strict";

const STORAGE_KEY = "gatecraft-v1";
const GRID = 20, WIDTH = 1200, HEIGHT = 640, W = 100, H = 60;
const SVG = "http://www.w3.org/2000/svg";

// Every component: number of input pins, whether it has an output, and its logic.
const TYPES = {
  INPUT: { pins: 0, out: true, logic: (_, node) => (node.on ? 1 : 0) },
  CLOCK: { pins: 0, out: true, logic: (_, node, previous) => 1 - previous },
  LED:   { pins: 1, out: false, logic: ([a]) => a },
  NOT:   { pins: 1, out: true, logic: ([a]) => 1 - a },
  AND:   { pins: 2, out: true, logic: ([a, b]) => a & b },
  OR:    { pins: 2, out: true, logic: ([a, b]) => a | b },
  XOR:   { pins: 2, out: true, logic: ([a, b]) => a ^ b },
  NOR:   { pins: 2, out: true, logic: ([a, b]) => 1 - (a | b) },
};

const $ = (id) => document.getElementById(id);
const board = $("board"), nodeLayer = $("nodes"), wireLayer = $("wires"), preview = $("preview");

let nodes = [];          // { id, type, x, y, on }
let wires = [];          // { id, from: nodeId, to: nodeId, pin: inputIndex }
let values = new Map();  // nodeId -> 0 or 1, the state after the last tick
let nextId = 1;          // one counter for nodes and wires
let ticks = 0;
let playing = true;
let timer = null;
let pending = null;      // id of the node whose output pin was clicked
let drag = null;
let undoStack = [], redoStack = [];

const find = (id) => nodes.find((node) => node.id === id);
const say = (message) => { $("status").textContent = message; };

/* ---------- simulation ---------- */

// Double-buffered: every component reads `values` (last tick) and writes `next`.
// Nothing calls itself, so feedback loops cannot overflow the stack.
function stepSimulation() {
  const next = new Map();
  for (const node of nodes) {
    const inputs = new Array(TYPES[node.type].pins).fill(0);
    for (const wire of wires) {
      if (wire.to === node.id) inputs[wire.pin] = values.get(wire.from) ?? 0;
    }
    next.set(node.id, TYPES[node.type].logic(inputs, node, values.get(node.id) ?? 0));
  }
  values = next;
  ticks += 1;
  paint();
}

function restartClock() {
  clearInterval(timer);
  const speed = Number($("speed").value);
  $("speed-label").textContent = `${speed} ticks/s`;
  $("play").textContent = playing ? "Pause" : "Play";
  if (playing) timer = setInterval(stepSimulation, 1000 / speed);
}

/* ---------- saving and loading ---------- */

function serialize() {
  return JSON.stringify({
    version: 1,
    nodes: nodes.map((node) => ({ ...node, value: values.get(node.id) ?? 0 })),
    wires,
  });
}

// Throws on anything that is not a valid circuit, before the board is touched.
function parse(json) {
  const data = JSON.parse(json);
  if (data?.version !== 1 || !Array.isArray(data.nodes) || !Array.isArray(data.wires)) {
    throw new Error("not a GateCraft file");
  }
  const ids = new Set();
  const freshId = (id) => {
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) throw new Error("bad or repeated ID");
    ids.add(id);
  };
  const byId = new Map();
  for (const node of data.nodes) {
    freshId(node.id);
    if (!Object.hasOwn(TYPES, node.type) || !Number.isFinite(node.x) || !Number.isFinite(node.y)) {
      throw new Error("bad component");
    }
    byId.set(node.id, node);
  }
  const used = new Set();
  for (const wire of data.wires) {
    freshId(wire.id);
    const from = byId.get(wire.from), to = byId.get(wire.to), key = `${wire.to}:${wire.pin}`;
    if (!from || !to || !TYPES[from.type].out || !Number.isInteger(wire.pin) ||
        wire.pin < 0 || wire.pin >= TYPES[to.type].pins || used.has(key)) {
      throw new Error("bad wire");
    }
    used.add(key);
  }
  return data;
}

function restore(json) {
  const data = parse(json);
  nodes = data.nodes.map(({ id, type, x, y, on }) => ({ id, type, x: snapX(x), y: snapY(y), on: Boolean(on) }));
  wires = data.wires.map(({ id, from, to, pin }) => ({ id, from, to, pin }));
  values = new Map(data.nodes.map((node) => [node.id, node.value ? 1 : 0]));
  // New components start above the highest ID in the file, so none can clash.
  nextId = Math.max(0, ...nodes.map((n) => n.id), ...wires.map((w) => w.id)) + 1;
  pending = null;
  draw();
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, serialize());
  } catch (error) {
    say("Could not auto-save: browser storage is full or blocked.");
  }
}

// Call before a change, so Undo can go back to this state.
function remember() {
  undoStack.push(serialize());
  if (undoStack.length > 100) undoStack.shift();
  redoStack = [];
}

function changed() {
  draw();
  save();
}

function travel(source, target) {
  if (!source.length) return;
  target.push(serialize());
  restore(source.pop());
  save();
}

/* ---------- editing ---------- */

const clamp = (n, max) => Math.min(Math.max(Math.round(n / GRID) * GRID, 0), max);
const snapX = (x) => clamp(x, WIDTH - W);
const snapY = (y) => clamp(y, HEIGHT - H);

// First grid spot that no other component covers, starting at the visible area.
function freeSpot() {
  const left = snapX($("scroller").scrollLeft + 40);
  for (let x = left; x <= WIDTH - W; x += 140) {
    for (let y = 40; y <= HEIGHT - H; y += 80) {
      if (!nodes.some((n) => Math.abs(n.x - x) < W + GRID && Math.abs(n.y - y) < H + GRID)) return { x, y };
    }
  }
  return { x: left, y: 40 };
}

function addNode(type) {
  remember();
  nodes.push({ id: nextId++, type, ...freeSpot(), on: false });
  changed();
}

// Removes the component, every wire touching it, and its stored signal.
function removeNode(id) {
  remember();
  nodes = nodes.filter((node) => node.id !== id);
  wires = wires.filter((wire) => wire.from !== id && wire.to !== id);
  values.delete(id);
  if (pending === id) pending = null;
  changed();
}

function removeWire(id) {
  remember();
  wires = wires.filter((wire) => wire.id !== id);
  changed();
}

function toggle(node) {
  remember();
  node.on = !node.on;
  values.set(node.id, node.on ? 1 : 0);
  paint();
  save();
}

function clickPin(id, pin) {
  if (pin === "out") {
    pending = pending === id ? null : id;
    say(pending ? "Now click an input pin (Esc cancels)." : "");
  } else if (pending !== null) {
    remember();
    // An input takes one wire, so a new one replaces the old one.
    wires = wires.filter((wire) => !(wire.to === id && wire.pin === Number(pin)));
    wires.push({ id: nextId++, from: pending, to: id, pin: Number(pin) });
    pending = null;
    say("");
    save();
  } else {
    say("Click an output pin first.");
  }
  draw();
}

/* ---------- drawing ---------- */

function make(tag, attributes = {}, text) {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

const outPin = (node) => ({ x: node.x + W, y: node.y + H / 2 });
const inPin = (node, i) => ({ x: node.x, y: node.y + (H * (i + 1)) / (TYPES[node.type].pins + 1) });

function curve(a, b) {
  const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M${a.x} ${a.y} C${a.x + bend} ${a.y} ${b.x - bend} ${b.y} ${b.x} ${b.y}`;
}

// Rebuilds the board after components or wires change.
function draw() {
  wireLayer.replaceChildren(...wires.map((wire) => {
    const group = make("g", {});
    const d = curve(outPin(find(wire.from)), inPin(find(wire.to), wire.pin));
    group.append(make("path", { d, class: "hit", "data-wire": wire.id }),
                 make("path", { d, class: "wire", "data-from": wire.from }));
    return group;
  }));

  nodeLayer.replaceChildren(...nodes.map((node) => {
    const type = TYPES[node.type];
    const group = make("g", { class: "node", "data-id": node.id, tabindex: 0,
      "aria-label": `${node.type} ${node.id}`, transform: `translate(${node.x} ${node.y})` });
    group.append(make("rect", { class: "body", width: W, height: H, rx: 10 }));
    if (node.type === "LED" || node.type === "INPUT") {
      group.append(make("circle", { class: "lamp", cx: W / 2, cy: 20, r: 9 }),
                   make("text", { x: W / 2, y: 48 }, node.type === "LED" ? "LED" : "INPUT"));
    } else {
      group.append(make("text", { x: W / 2, y: 35 }, node.type));
    }
    const pins = Array.from({ length: type.pins }, (_, i) => [String(i), inPin(node, i)]);
    if (type.out) pins.push(["out", outPin(node)]);
    for (const [pin, at] of pins) {
      group.append(make("circle", { class: "pin", r: 7, cx: at.x - node.x, cy: at.y - node.y,
        "data-pin": pin, tabindex: 0, "aria-label": pin === "out" ? "output pin" : `input pin ${+pin + 1}` }));
    }
    const remove = make("g", { class: "remove", tabindex: 0, "aria-label": "Delete component" });
    remove.append(make("circle", { cx: W - 6, cy: 0, r: 9 }), make("text", { x: W - 6, y: 4 }, "×"));
    group.append(remove);
    return group;
  }));
  preview.removeAttribute("d");
  paint();
}

// Only recolours, so a tick does not rebuild the board.
function paint() {
  const high = (id) => values.get(id) === 1;
  for (const path of wireLayer.querySelectorAll(".wire")) {
    path.classList.toggle("high", high(Number(path.dataset.from)));
  }
  for (const group of nodeLayer.children) {
    const id = Number(group.dataset.id);
    group.classList.toggle("high", high(id));
    for (const pin of group.querySelectorAll(".pin")) {
      const source = pin.dataset.pin === "out" ? id :
        wires.find((w) => w.to === id && w.pin === Number(pin.dataset.pin))?.from;
      pin.classList.toggle("high", high(source));
      pin.classList.toggle("pending", pin.dataset.pin === "out" && pending === id);
    }
  }
  $("ticks").textContent = ticks;
  $("undo").disabled = !undoStack.length;
  $("redo").disabled = !redoStack.length;
}

/* ---------- pointer and keyboard ---------- */

function point(event) {
  const box = board.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

board.addEventListener("pointerdown", (event) => {
  const target = event.target;
  if (target.dataset.wire) return removeWire(Number(target.dataset.wire));
  const group = target.closest(".node");
  if (!group) {
    pending = null;
    preview.removeAttribute("d");
    return paint();
  }
  const id = Number(group.dataset.id);
  if (target.closest(".remove")) return removeNode(id);
  if (target.dataset.pin) return clickPin(id, target.dataset.pin);
  const node = find(id), at = point(event);
  drag = { node, dx: at.x - node.x, dy: at.y - node.y, x: node.x, y: node.y, before: serialize() };
  board.setPointerCapture(event.pointerId);
});

board.addEventListener("pointermove", (event) => {
  const at = point(event);
  if (pending !== null) preview.setAttribute("d", curve(outPin(find(pending)), at));
  if (!drag) return;
  const x = snapX(at.x - drag.dx), y = snapY(at.y - drag.dy);
  if (x === drag.node.x && y === drag.node.y) return;
  drag.node.x = x;
  drag.node.y = y;
  drag.moved = true;
  draw();
});

function endDrag() {
  if (!drag) return;
  const { node, moved, before } = drag;
  drag = null;
  if (moved) {
    undoStack.push(before);
    redoStack = [];
    changed();
  } else if (node.type === "INPUT") {
    toggle(node);
  }
}
board.addEventListener("pointerup", endDrag);
board.addEventListener("pointercancel", endDrag);

board.addEventListener("keydown", (event) => {
  const group = event.target.closest(".node");
  if (!group) return;
  const id = Number(group.dataset.id), node = find(id), target = event.target;
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  const press = event.key === "Enter" || event.key === " ";
  const { pin } = target.dataset;

  if (press && target.closest(".remove")) removeNode(id);
  else if (press && pin) clickPin(id, pin);
  else if (press && node.type === "INPUT") toggle(node);
  else if (event.key === "Delete" || event.key === "Backspace") removeNode(id);
  else if (move) {
    remember();
    node.x = snapX(node.x + move[0] * GRID);
    node.y = snapY(node.y + move[1] * GRID);
    changed();
  } else return;

  event.preventDefault();
  // Redrawing replaces the elements, so put the focus back.
  const again = nodeLayer.querySelector(`[data-id="${id}"]`);
  (pin ? again?.querySelector(`[data-pin="${pin}"]`) : again)?.focus();
});

document.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (key === "escape") {
    pending = null;
    say("");
    preview.removeAttribute("d");
    paint();
  } else if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
    event.preventDefault();
    if (key === "y" || event.shiftKey) travel(redoStack, undoStack);
    else travel(undoStack, redoStack);
  }
});

/* ---------- presets ---------- */

// parts: [type, x, y, value]; links: [from, to, pin] using positions in parts.
function preset(parts, links) {
  const list = parts.map(([type, x, y, value = 0], i) => ({ id: i + 1, type, x, y, on: false, value }));
  return JSON.stringify({ version: 1, nodes: list,
    wires: links.map(([from, to, pin], i) => ({ id: parts.length + i + 1, from: from + 1, to: to + 1, pin })) });
}

const PRESETS = {
  // A, B -> XOR = Sum, AND = Carry
  half: preset(
    [["INPUT", 80, 100], ["INPUT", 80, 300], ["XOR", 340, 120], ["AND", 340, 300],
     ["LED", 600, 120], ["LED", 600, 300]],
    [[0, 2, 0], [1, 2, 1], [0, 3, 0], [1, 3, 1], [2, 4, 0], [3, 5, 0]]),
  // Two cross-coupled NOR gates. Starts with Q = 0 and not-Q = 1.
  latch: preset(
    [["INPUT", 80, 100], ["INPUT", 80, 340], ["NOR", 340, 120], ["NOR", 340, 320, 1],
     ["LED", 600, 120], ["LED", 600, 320, 1]],
    [[0, 2, 0], [3, 2, 1], [1, 3, 1], [2, 3, 0], [2, 4, 0], [3, 5, 0]]),
};
const HINTS = {
  half: "Half Adder: click the two inputs. Top LED is Sum, bottom LED is Carry.",
  latch: "SR-Latch: top input is Reset, bottom is Set. Turn one on and off again. Top LED is Q.",
};

/* ---------- controls ---------- */

for (const button of document.querySelectorAll("[data-add]")) {
  button.addEventListener("click", () => addNode(button.dataset.add));
}
for (const button of document.querySelectorAll("[data-preset]")) {
  button.addEventListener("click", () => {
    remember();
    restore(PRESETS[button.dataset.preset]);
    save();
    say(HINTS[button.dataset.preset]);
  });
}
$("play").addEventListener("click", () => { playing = !playing; restartClock(); });
$("step").addEventListener("click", () => { playing = false; restartClock(); stepSimulation(); });
$("speed").addEventListener("input", restartClock);
$("undo").addEventListener("click", () => travel(undoStack, redoStack));
$("redo").addEventListener("click", () => travel(redoStack, undoStack));
$("clear").addEventListener("click", () => {
  remember();
  nodes = [];
  wires = [];
  values = new Map();
  pending = null;
  changed();
});

$("export").addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([serialize()], { type: "application/json" }));
  link.download = "circuit.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
$("import").addEventListener("click", () => $("file").click());

async function importFile(file) {
  if (!file) return;
  try {
    const json = await file.text();
    parse(json); // check first, so a bad file changes nothing
    remember();
    restore(json);
    save();
    say(`Imported ${file.name}.`);
  } catch (error) {
    say(`Could not import: ${error.message}.`);
  }
}
$("file").addEventListener("change", (event) => {
  importFile(event.target.files[0]);
  event.target.value = ""; // the same file can be picked again
});

window.addEventListener("pagehide", save);

/* ---------- start ---------- */

try {
  const stored = localStorage.getItem(STORAGE_KEY);
  restore(stored ?? PRESETS.half);
  say(stored ? "Restored your last circuit." : HINTS.half);
} catch (error) {
  restore(PRESETS.half);
  say("Saved circuit was unreadable, so the Half Adder was loaded.");
}
restartClock();
