---
type: Reference
title: Recording format
description: >
  What is in the folder of a recording: the video, the log of every input on the
  video's own time, and how to draw the pointer from it.
---

# Recording format

A recording is a folder in `~/Movies/Secondo`, named by its id:

- `viewport.mp4`: the window alone, H.264, constant 30 or 60 frames a second. The
  agent's pointer is not in it, so you can draw your own.
- `events.jsonl`: one JSON object per line, in order.
- `manifest.json`: sizes, checksums and times of the other two. It is written last:
  a folder without it is not a finished recording.
- `secondo.json`, `origin.json`: warnings, and which session and agent filmed it.
  Secondo's own; their shape may change.

[`src/capture/format.ts`](../src/capture/format.ts) is the exact schema of the
first three (`schemaVersion: 2`). A change that breaks readers gets a new version.

## Time and place

- `t` is milliseconds into the video. Paused time is not in the video, so it is not
  in `t` either; each stretch between two pauses is an `epoch`, counted from 0.
- `at` inside a message is the Mac's uptime clock. Use only differences between two
  of them.
- Pointer places are fractions of the window: `0, 0` is its top left, `1, 1` its
  bottom right. `surface.contentRect` says where the window is in the picture, in
  video pixels, so a place in the video is `contentRect.x + x * contentRect.width`,
  and the same for `y`.
- A `box` is in the same fractions. It may reach outside the window.

## Lines

- `keyframe`: the window, its size and place in the picture, and where the pointer
  rests (`pointerSnapshot`, absent before its first move). One opens every epoch,
  so a reader can start at any of them.
- `live`: an input. See below.
- `geometry`: the window moved or changed size. The picture does not follow it.
- `director`, `type: "mark"`: a moment the agent named, with `name` and maybe a `note`.
- `director`, `type: "pause_gap"`: comes right after a keyframe that ends a pause and says how
  long it was.

`control`, `approvalWaiting`, `redacts` and `redactionsBurned` always have the same
value. Other writers of this format use them; ignore them.

A `live` line's `message` is one of:

- `pointer_motion`: a whole move, said as it starts: its `curve`, what it is for
  (`action`), and the target's `box` and `label` when there is one.
- `pointer_motion_end`: where that move (same `id`) really ended. `completed` is
  false when it was interrupted: stop drawing the curve there.
- `pointer_event`: inputs made in one place. `itemTimes` has each one's own `t`.
  - `down`, `up`: a click, with `clickCount` and a `label`.
  - `move`: the pointer jumped (`pace: 'instant'`).
  - `wheel`: `dx`, `dy` in CSS pixels.
  - `input`: `inputKind` is `text`, `press`, `select` or `files`. For text only the
    `count` of characters is told, not the text (nothing above 100,000); `key` is named
    only for keys like Enter, not for letters.

The video shows what the window showed, typed text in ordinary fields included, and
`title` and `label` are the window's and the page's own words.

## Drawing a move

A `curve` is a cubic Bézier from `from` to `to`. Its speed is eased along the
path's length, not along the Bézier's parameter. For `elapsed` ms after the line's
`t`:

```js
const t = Math.min(1, elapsed / curve.durationMs)
const share = t ** 3 * (10 + t * (6 * t - 15)) // of the path's length
```

Then find the point where that share of the length is behind you. `along()` in
[`src/driver/plan.ts`](../src/driver/plan.ts) is the function the pointer itself
used, in twenty lines. `skew` is always 0.
