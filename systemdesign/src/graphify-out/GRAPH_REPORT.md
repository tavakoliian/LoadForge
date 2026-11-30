# Graph Report - src  (2026-11-29)

## Corpus Check
- Corpus is ~24,040 words - fits in a single context window. You may not need a graph.

## Summary
- 243 nodes · 655 edges · 14 communities (9 shown, 5 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 40 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Canvas Rendering
- Metrics Charts
- Inspector & Node Definitions
- App Simulation Loop
- File & Command Controls
- Shareable Link Codec
- Request Engine Core
- Engine Config & RNG
- Canvas Node Model
- Undo & Fault Actions
- Priority Queue
- Arrival RNG Scheduling

## God Nodes (most connected - your core abstractions)
1. `Engine` - 46 edges
2. `wireControls()` - 32 edges
3. `createCanvas()` - 31 edges
4. `renderInspectorSafe()` - 20 edges
5. `createCharts()` - 20 edges
6. `scheduleSave()` - 17 edges
7. `init()` - 15 edges
8. `logEvent()` - 14 edges
9. `renderInspector()` - 13 edges
10. `loadDesign()` - 12 edges

## Surprising Connections (you probably didn't know these)
- `makeNode()` --calls--> `defaultNode()`  [EXTRACTED]
  app.js → nodes.js
- `loadDesign()` --calls--> `Engine`  [EXTRACTED]
  app.js → engine.js
- `rebuildEngine()` --calls--> `Engine`  [EXTRACTED]
  app.js → engine.js
- `createCanvasInstance()` --calls--> `createCanvas()`  [EXTRACTED]
  app.js → canvas.js
- `rebuildEngineLight()` --calls--> `Engine`  [EXTRACTED]
  app.js → engine.js

## Import Cycles
- None detected.

## Communities (14 total, 5 thin omitted)

### Community 0 - "Canvas Rendering"
Cohesion: 0.12
Nodes (37): createCanvas(), applyView(), connectedIds(), fit(), fmtNum(), frame(), hideEdgeDeletes(), nodeAtPoint() (+29 more)

### Community 1 - "Metrics Charts"
Cohesion: 0.17
Nodes (30): areaPath(), COLORS, createCharts(), bindHover(), current(), drawDot(), drawFrame(), drawHoverGuide() (+22 more)

### Community 2 - "Inspector & Node Definitions"
Cohesion: 0.13
Nodes (26): checkRow(), el(), FAULTS, FIELD_SPECS, fieldRow(), fmtVal(), getField(), NO_STALL (+18 more)

### Community 3 - "App Simulation Loop"
Cohesion: 0.16
Nodes (22): COMMANDS, fmtMs(), fmtNum(), fmtSimTime(), init(), loop(), MULTIPLIERS, refreshFromSnapshot() (+14 more)

### Community 4 - "File & Command Controls"
Cohesion: 0.18
Nodes (19): canvasSVGString(), closeAllPopovers(), closeCmdPalette(), commandList(), copyNodes(), cycleSpeed(), download(), loadDesign() (+11 more)

### Community 5 - "Shareable Link Codec"
Cohesion: 0.22
Nodes (13): copyLinkToClipboard(), showLinkPanel(), base64urlDecode(), base64urlEncode(), buildLink(), compactDesign(), copyText(), decodeDesign() (+5 more)

### Community 7 - "Engine Config & RNG"
Cohesion: 0.19
Nodes (7): clamp(), defaultNodeCfg(), gammaSample(), gauss(), mulberry32(), nodeCfg(), percentile()

### Community 9 - "Canvas Node Model"
Cohesion: 0.41
Nodes (12): addNode(), createCanvasInstance(), defaultDesign(), deleteNode(), duplicateNode(), makeNode(), pasteNodes(), pushHistory() (+4 more)

### Community 10 - "Undo & Fault Actions"
Cohesion: 0.38
Nodes (12): applyEdgeFault(), applyFault(), clearFault(), logEvent(), patchNode(), rebuildEngine(), redo(), renderInspectorSafe() (+4 more)

## Knowledge Gaps
- **5 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Engine` connect `Request Engine Core` to `App Simulation Loop`, `File & Command Controls`, `Engine Config & RNG`, `Node Fault Handling`, `Canvas Node Model`, `Undo & Fault Actions`, `Priority Queue`, `Frame Breaker Tracking`, `Arrival RNG Scheduling`?**
  _High betweenness centrality (0.312) - this node is a cross-community bridge._
- **Are the 7 inferred relationships involving `wireControls()` (e.g. with `cycleSpeed()` and `pinRun()`) actually correct?**
  _`wireControls()` has 7 INFERRED edges - model-reasoned connections that need verification._
- **Should `Canvas Rendering` be split into smaller, more focused modules?**
  _Cohesion score 0.11923076923076924 - nodes in this community are weakly interconnected._
- **Why does `createCanvas()` connect `Canvas Rendering` to `Canvas Node Model`, `App Simulation Loop`?**
  _High betweenness centrality (0.206) - this node is a cross-community bridge._
- **Are the 7 inferred relationships involving `createCanvas()` (e.g. with `frame()` and `onKeyDown()`) actually correct?**
  _`createCanvas()` has 7 INFERRED edges - model-reasoned connections that need verification._
- **Should `Inspector & Node Definitions` be split into smaller, more focused modules?**
  _Cohesion score 0.1330049261083744 - nodes in this community are weakly interconnected._
- **Why does `createCharts()` connect `Metrics Charts` to `App Simulation Loop`?**
  _High betweenness centrality (0.129) - this node is a cross-community bridge._