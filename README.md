# GateCraft

A digital logic simulator in vanilla HTML, CSS, SVG and JavaScript.

**Live:** https://utkarshcodecom.github.io/gatecraft/

![GateCraft](screenshot.png)

## Features
- Toggle Input, LED, AND, OR, NOT, XOR, plus NOR and Clock
- Drag on a fixed grid, wire from an output pin to an input pin, delete wires and components
- Play, Pause, Single Step and tick speed
- Half Adder and SR-Latch presets
- Export and import JSON, auto-save, undo and redo

## Simulation loop
`stepSimulation()` keeps two buffers. Every component reads `values` (the last tick) and writes to a new map `next`. After all are done, `values = next`. There is no recursion, so loops cannot overflow the stack.

## JSON format
```json
{ "version": 1,
  "nodes": [{ "id": 1, "type": "INPUT", "x": 80, "y": 100, "on": false, "value": 0 }],
  "wires": [{ "id": 7, "from": 1, "to": 3, "pin": 0 }] }
```

## README questions

**1. Two ticks of the SR-Latch, and what breaks without a second buffer?**
In the preset, `values` starts with Q = 0 and not-Q = 1. Turn Set on (`values` for the Set input becomes 1).
- Tick 1: `next` gets Q = NOR(Reset 0, not-Q 1) = 0 and not-Q = NOR(Set 1, Q 0) = 0.
- Tick 2: Q = NOR(0, 0) = 1 and not-Q = NOR(1, 0) = 0.

After that nothing changes, and it stays set when Set goes off. If `stepSimulation` wrote straight into `values`, a gate would see a mix of old and new values, so the result would depend on the order of the `nodes` array. A latch wired from scratch starts with both outputs 0 and flickers until Set or Reset is turned on, because both gates change in the same tick.

**2. Deleting a gate with 3 wires, and IDs after import**
`removeNode()` removes the node from `nodes`, filters out every wire in `wires` whose `from` or `to` is that node, deletes its entry in `values`, and clears `pending` if it was being wired. `draw()` then rebuilds the SVG, so the gate and its 3 wire paths disappear. After import, `restore()` sets `nextId` to the highest node or wire ID in the file plus 1. `parse()` also rejects files with repeated IDs.

## AI use
The code and this README were written with Claude (an AI assistant).
