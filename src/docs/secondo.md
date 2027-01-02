---
description: >
  Windows of your own through `exec`, filmed with `capture.*`: opening, targets, acting, recording, what a bundle holds.
---

# Windows of your own, and filming — `exec`, `capture.*`

Opens a window of its own and works in it as a person would: the pointer
travels, scrolls and types at a human pace. The app in front and the real
pointer stay where they are, even when the window is covered. The browser shares
nothing with the user's. Needs Secondo.app; `secondo status` shows whether its two
macOS permissions are on. When one is missing the call fails with
`PERMISSION_MISSING`: the Secondo icon in the menu bar is orange and leads the
user to it.

```bash
secondo exec --session pricing --code - <<'EOF'
const app = await secondo.open({
  browser: { urls: ['./pricing.html', 'https://example.com'] },
  size: { width: 1600, height: 900 },
  display: 'virtual',
})
await app.snapshot()
EOF

secondo exec --session pricing --code - <<'EOF'
const { id } = await capture.start({ label: 'pricing' })
await app.click('Edit')
await app.fill('Price', '64')
await capture.mark('edited')
await app.click({ tab: 'Example' })
capture.stop()
await capture.wait(id)
EOF
```

`const` and `let` persist across calls. The last expression is printed. Files
are named relative to the directory `secondo` runs in; everything printed is
absolute.

## Opening

`secondo.open(options)` returns the `app`:

- `browser: { urls, extensions? }`: a new Chromium profile, thrown away at the
  end. A Mac's first one fetches the browser, about 200 MB. Every URL is a tab of one window, the first in view. A URL may be a file
  path. `extensions` are unpacked folders.
- or `app: 'Numbers', file?`: a native app by full name or bundle id.
- `size`: 1600×900 for a browser.
- `display: 'virtual'`: a sharp 2x display for filming, 1920×1080 points, out of
  the way of whoever works there. It lasts as long as the session. **On a Mac
  without a monitor the first use replaces its screen instead**, visibly to
  whoever watches it remotely; tell them before. It then is the Mac's screen, for
  `'main'` too, until Secondo.app quits. Default `'main'`.
- `pace: 'instant'`: no human timing, for setting up and rehearsing. Switch any
  time with `app.pace = 'human'`.

### Signing in

The profile is new, so nothing is signed in. Use an account made for filming,
and sign in before `capture.start`. A script cannot read secrets; let a program
write it, so the password goes through pipes only, never into a file, a command
line or the log. With 1Password's `op`, or any tool like it:

```bash
op run --env-file signin.env -- bun -e '
const text = JSON.stringify(process.env.PASSWORD.trim())
console.log(`await app.fill("Email", "demo@example.com"); await app.fill("Password", ${text}); await app.click("Sign in")`)' |
  secondo exec --session pricing --code -
```

The session lasts as long as the window. Sign out before you close it.

## Targets

| Target                                            | Where                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `'Save'`                                          | what has this name: exact, then ignoring case, then as a part. In a page, or among a native app's controls |
| `{ role: 'button', name: 'Save' }`, `{ ref: 42 }` | in the page, as `app.snapshot()` prints them                                                               |
| `{ css: '#save' }`                                | in the page                                                                                                |
| `{ in: target, at: { x: 0.2, y: 0.5 } }`          | a place inside an element, by fractions of its box: a canvas, a remote picture                             |
| `{ tab: 'Pricing' }`, `{ tabGroup: 'Trips' }`     | the browser's tab strip                                                                                    |
| `{ control: 'Reload', role? }`, `{ x, y }`        | the window itself, by name or in **window points** from its top left (not screenshot pixels)               |

`{ x, y }` coordinates are **window points** from the window's top-left corner, **not** screenshot pixels. `app.screenshot()` caps the image's longer side at 1600 px (and Retina displays capture at 2x), so when a screenshot is e.g. 1600 px wide for a 1295 pt window, scale pixel coordinates by `app.size.width / screenshotWidth` (e.g. `px * 1295 / 1600`) before passing `{ x, y }`.

Nothing found, or more than one: the error lists what there is. A target is
waited for up to 5 s, and one in a page is scrolled into view with the wheel.
The browser's own controls are named in the Mac's language: “Reload” may be
“重新加载”. A name may be a part: `{ tabGroup: 'Needs help' }` finds “Trips · Needs help”.
Page targets mean the tab in view: after `app.click({ tab })`, that one.

## Acting

```ts
app.size                                  // `{ width, height }` in window points (for `{ x, y }`)
app.snapshot({ of?: 'page' | 'window' })  // text of what can be acted on now
app.screenshot()                          // prints `image: <path>`, the whole window
app.click(target, { count?, button? })
app.hover(target)
app.drag(from, to)
app.fill(target, text)                    // replaces what the field holds
app.type(text, { enter? })                // types where the caret is
app.press('Enter')                        // 'Meta+a', 'Escape', 'ArrowDown'…
app.select(target, option)                // a <select>
app.scroll({ dy: 600 }, target?)          // under the pointer unless given a target
app.waitFor(target, { timeout? })         // 30 s; a tab or a tab group too, as when its title changes
app.evaluate(fnOrSource, arg?)            // runs in the page; reads, or prepares off camera
app.goto(url)
app.dialog({ accept, text? })             // answers alert, confirm, prompt
app.close()
sleep(ms)
```

A native app takes `snapshot`, `screenshot`, `click`, `waitFor`, `type`, `press`,
`scroll` without a target, and `close`; the rest is for pages. In Flutter macOS
apps `app.type()` sends printable ASCII via keystrokes (non-ASCII fails with
`TYPE_UNSUPPORTED`); in other native apps `app.type()` fails with
`TYPE_NOT_DELIVERED` if the driver cannot confirm the text landed.

`await` every action. They run one at a time, and only while the call that
started them runs. Between calls a covered page may stand still, unless it is
being filmed. Read before acting, with `snapshot`, and again after.

`waitFor` waits for something to appear. For something to go, name what is true
then: `app.waitFor({ css: 'body:not(:has(.loading))' })`. A button that changes
its label may pass through a third one: wait for the last.

## Filming

`capture` inside a script and `secondo capture.*` outside do the same:

- `capture.start({ label?, fps? })` films the window opened last; `app` picks
  another. One recording at a time on a Mac.
- `capture.mark(name, note?)` names a moment for the edit.
- `capture.pause()` and `resume()`: paused time is not in the video.
- `capture.stop()` ends it, `capture.wait(id)` waits for the finished bundle:
  the fields of its manifest, with `dir` and `warnings` beside them. For a
  program to read, end the script with `JSON.stringify(await capture.wait(id))`. `secondo capture.wait --id` also answers for a
  session that is closed. It fails if the file does not hold up; film
  again then.
- A script that fails or is cancelled pauses the recording: fix, then
  `capture.resume()`, or `capture.stop()`. One that ends normally keeps filming,
  so a take can span calls.

Rehearse the whole take first, then film it. In a native control only single
clicks can be filmed: typing, keys, scrolling and double clicks there are refused
while recording, because their exact time is unknown. In a page everything can.

`warnings` says what you may want to film again for: another app came to the
front (its title bars change), a stranger's window was in the picture, input
fell outside the window, the window moved, or the user stopped the recording
from the menu bar (`STOPPED_BY_USER`). The film up to there is whole; ask before
filming again.

`~/Movies/Secondo/<id>/` holds `viewport.mp4` without a pointer, `events.jsonl` and
`manifest.json`. Draw the pointer, click effects and zooms from the events
afterwards: https://github.com/celados/secondo/blob/main/docs/recording-format.md.
The events never hold typed text; the video shows what the window showed. Only the
user deletes it. They find it under Recordings in the menu bar, titled by its
`label`, so give it one they would recognise, in their language.

## Sessions

`--session` keeps parallel work apart: its own JavaScript and windows. `secondo
close` ends it; idle for 15 minutes does too. A recording still running is
finished first.

The menu bar shows the user every session, the agent it belongs to and what it
does: the kind of action and the name of the control, never what is typed. Name
sessions for the task, in the user's language, without spaces: `--session 秋季价格`. The user can end a
session there: the call under way, or the next one, then fails with
`STOPPED_BY_USER`. Stop, and ask what they want before opening anything again.

While you work out of the user's sight, a small picture of your window shows in
a corner of their screen. It is never in a recording.

### When the user takes over

The user can take a window over at any moment, to sign in or to put something
right. The call under way, and every one after it, fails with
`USER_HAS_CONTROL`; a recording pauses. Do not open another window to carry on.
Wait for them:

```bash
secondo wait --session pricing   # returns once they hand it back
```

- `control: user`: they are still at it. Wait again.
- `control: agent`: it is yours. The page may be another one: `app.snapshot()`
  first, and only then `capture.resume()`, as nothing resumes the recording for
  you.
- `windows: 0`: they closed the window. Ask before you open another.
- It fails with `STOPPED_BY_USER` or `SESSION_LOST`: the session is over, as above.

Meanwhile you may still end the recording with `secondo capture.stop`.
