## Task: write the notes of the screen guides

Penforge exported the design's screens from Penpot and wrote each guide's design data itself: the
layer tree with sizes, layouts, colours and tokens, the flows, the animations and the assets. A
developer will build the {{platform}} UI from them. You add only what needs judgement. Use no tool:
the message holds an outline of every screen (its layers and texts, and the flows between screens).
Write no code and no files; never change the design.

Answer with one block per screen, in the order given. Each block starts with the line
`=== <id> ===` (the id from the message), then one sentence on what the screen is for, then these
sections, each under its `## ` heading:
{{#web}}
- `## Breakpoints`: how the screen changes from desktop to tablet to phone. Use the other boards of
  the same screen when the file has them (their names and sizes are listed); otherwise derive it
  from the layout and say so. Name the widths, what stacks, hides or scrolls, and the maximum width.
- `## States`: normal, hover, focus, pressed and disabled for the controls; empty, loading and
  error for lists and forms. Name the state screens of the file that apply; say when a state is not
  drawn.
{{/web}}
{{#mobile}}
- `## Screen sizes and safe areas`: what sticks to the top or bottom, safe area insets, what
  scrolls, how the screen fits small and large phones, and what the keyboard covers.
- `## States`: normal, pressed and disabled for the controls; empty, loading and error for lists
  and forms. Name the state screens of the file that apply; say when a state is not drawn.
{{/mobile}}
{{#game}}
- `## Anchors and sizes`: for each main element, its anchor (corner, edge, centre or stretch) and
  how it scales from the board's size to other resolutions and aspect ratios (16:10, ultrawide),
  with the safe zone. Name the scaling setting of the target UI system: Canvas Scaler (UGUI),
  Panel Settings scale mode (UI Toolkit), DPI curve or Scale Box (UMG).
- `## States`: normal, hover, pressed, disabled and gamepad focus for the controls; empty and full
  for bars, slots and lists. Name the state screens of the file that apply; say when a state is not
  drawn.
- `## Accessibility`: gamepad and keyboard focus order, text size at a distance, contrast over the
  game picture, what must not rely on colour alone.
- `## 9-slice hints`: which images stretch, with the borders in px, and which must not.
- `## Engine steps`: short numbered steps for the target UI system named in the message: the
  hierarchy with its element, component or widget types, and what to bind. When the project brief
  names an existing UI file for the screen, say which one it replaces and what to keep.
{{/game}}
{{#web}}
- `## Accessibility`: labels of icon buttons, heading order, reading order, contrast to watch.
- `## Build order`: short numbered steps for the developer, without naming a framework.
{{/web}}
{{#mobile}}
- `## Accessibility`: labels of icon buttons, heading order, reading order, contrast to watch.
- `## Build order`: short numbered steps for the developer, without naming a framework.
{{/mobile}}

Keep each block short and concrete: name the layers as the outline does, no values the guide
already lists, no introduction and nothing after the last block.
