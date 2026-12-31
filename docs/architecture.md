---
type: Reference
title: Architecture
description: >
  The CLI, the daemon, the session processes and Secondo.app: what each one owns,
  how long it lives, and the macOS behaviour that made it so.
---

# Architecture

```mermaid
flowchart LR
  agent[An agent's shell] -->|secondo exec| cli[CLI]
  cli -->|socket| daemon[secondod]
  daemon --> s1[session process]
  daemon --> s2[session process]
  s1 -->|CDP over a pipe| browser[its own browser]
  s1 -->|socket| app[Secondo.app]
  app --> driver[cua-driver]
  app --> screen[frames, displays, windows]
  person([You]) --> app
```

## Who owns what

- **CLI** ([`src/main.ts`](../src/main.ts), [`router.ts`](../src/router.ts)): one request, one
  answer. It starts the daemon when there is none and replaces one of another version
  ([`client.ts`](../src/client.ts)).
- **secondod** ([`src/daemon.ts`](../src/daemon.ts)): keeps sessions by name between calls, on
  a Unix socket.
- **Session** ([`src/driver/session.ts`](../src/driver/session.ts)): one process each, so a script
  stuck in a loop can be killed without touching the others. It holds the script's
  bindings, the pointer, the browser and the recording. All it owns hangs off a pipe
  or a socket and goes with it.
- **Secondo.app** ([`app/`](../app)): the only one that holds macOS permissions. Setup,
  the menu bar, the floating picture, taking over, filming, the virtual display and
  cua-driver. macOS judges a program by the app that started it, so nothing else may
  ask for a permission or run its parts from a shell.
- **`src/capture`**: puts frames and inputs on one timeline and writes the
  [recording](recording-format.md).
- **`src/browse`**: a client of [browse](https://github.com/anomalyco/browse), where that is
  installed ([below](#browse)).

State lives in `~/.agents/secondo` (`$SECONDO_HOME`): sockets, `daemon.log`, `shots/`
(kept for a day), `out/` (results too long to print), and the browser in `chromium/`.
Recordings go to `~/Movies/Secondo`: they are the user's, and only the user deletes them.

## How long things live

- A session closes on `secondo close` or after 15 idle minutes; a recording is finished
  first. The daemon exits 10 seconds after its last session, or on `secondo stop`.
- Killing a `secondo` process cancels its call.
- When a person takes a window over, every call of its session fails with `USER_HAS_CONTROL`
  until they hand it back, however long that takes. Input already on its way is stopped,
  and nothing is filmed.

## Input

Pages are driven over CDP, everything else through cua-driver, but it is one pointer
([`hand.ts`](../src/driver/hand.ts)) that crosses between them. It moves at a pace a person can follow
([`plan.ts`](../src/driver/plan.ts)), because people watch it, live and on film.

Every input is recorded with the time it was really sent. An input whose time is not
known is refused while filming, never estimated: that is why typing into a native app
cannot be filmed yet.

## Filming a covered window

- macOS stops drawing a covered window after a few seconds, and a page in it stands
  still. During calls the app keeps a tiny stream on it
  ([`Awake.swift`](../app/Sources/SecondoHost/Awake.swift)). Chromium's `--disable-frame-rate-limit`
  is no substitute: an animated page then paints hundreds of frames a second and the
  film falls behind.
- macOS does not redraw what opaque windows cover, so filming and screenshots lay an
  invisible, ever-changing window over the picture
  ([`Veil.swift`](../app/Sources/SecondoHost/Veil.swift)).
- The virtual display uses private Core Graphics classes
  ([`CVirtualDisplay`](../app/Sources/CVirtualDisplay)); there is no public way to have one.

## browse

`browse.*` calls the relay's local HTTP API, the one browse's own CLI uses. browse installs,
pairs and updates itself, and secondo never touches its files. A Mac without it has no such
command, and no help or status line names it ([`providers.ts`](../src/providers.ts)).

- A missing relay is started as `browse serve`, as browse's own clients do. `status`
  never starts it. The relay is recognised by its `/version`; others use the same port.
- A session remembers the tab its last call ended in, and every tab it ended in, so
  `close` finds them even after a cancelled call.
- The API is browse's own and may change with it. The stub relay in
  [`browse.test.ts`](../src/browse/browse.test.ts) pins the shapes secondo relies on.
