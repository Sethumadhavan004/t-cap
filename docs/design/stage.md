# The stage

Tasks is one stage with four screens, drawn by hand on 1 January 2027. This says what each is for, so that a change keeps what matters.

| Screen | Address | What it answers |
|---|---|---|
| Floating | `/` | What should I go on with? Your tools drift in a circle; the chat that takes the least to finish is in the middle. |
| Information | `/tool/<id>` | Where was I in this one? It steps forward with its last chat and **Resume**. The others make room, dimmed. |
| Chats of a tool | `/tool/<id>/sessions` | What is open here? The tool on top, its newest chats under it, each with its checkpoints. |
| Centre stage | `/continue` | What else is nearly done? The easiest chats of all tools. One in the middle, one at each side; they slide. |

`/chats` is the full list with search, for everything older.

## Rules

- **A tool is one element on all four screens** (`pages/Tasks.tsx`). It travels, and is never swapped for a copy. A screen that needs the tools somewhere else gets a new case in `stage/layout.ts`, which has the numbers and nothing else, and a test.
- **Motion says something.** Drifting: you can pick any. Stepping forward: this one. Coming up from the edge: you can let go here. A pulse: it is working now. Nothing else moves by itself. A tile stands still under the mouse, everything rests after three minutes, and who asks for less motion gets none.
- **Two clicks at most to what you were doing.** Resume is on the first screen, on a tool's information and on every card, and asks where only when there is a choice. What you picked last time is first, and has the focus: **Enter**, **Enter**. No screen is a stop on the way to another.
- **Made for a small window,** 480 pixels wide, that opens, does one thing and is gone: it closes by itself once a chat is open, and **Esc** closes it from Tasks. Look at every change at that width first.
- **Colour is who makes the model,** and only tools have rounded corners. What you move is flat.
- **Lines only from a tool to its chats.** Drawn once, when they appear.
- **The order is worked out, not asked for** (`apps/server/src/tasks/next.ts`): a question to you first, then a chat whose tool is at its limit, one that was cut off, one with few steps left. Newer before older, and not three of one project in a row. It says why in one line. No model is asked.

## How it looks

Colour means whose tool it is, and nothing else is coloured. Buttons, links and focus are ink; green, amber and red are for states, with a word. Flat, square corners, one typeface, labels in sentences. `apps/web/src/index.css` has the values and the reasons.
