---
description: >
  Web pages in the user's own Chrome through `browse.*`: the relay's live API, tabs, browsers and handoffs.
---

# Web pages — `browse.*`

Drives web pages in the user's own Chrome-family browser through the browse
relay and its extension. Tabs open in the background and never take focus.

```bash
secondo browse.exec --code - <<'EOF'
await page.goto('https://news.ycombinator.com')
return await snapshot()
EOF
```

## Relay API

Run `secondo browse.guide` before the first call. It prints the relay's own
documentation, read live; it is the source of truth for `page`, `snapshot()`,
`ref()`, `handoff()` and the rest. Use only APIs it documents. `addInitScript()`
is not supported in `browse.exec`, and `page.evaluate()` runs in the extension's
isolated world (it cannot intercept main-world globals or run before page
scripts); use `secondo exec` when you need main-world evaluation.

## Tabs and browsers

- Every result starts with `tab: <id>`. The session continues in the tab its
  last call ended in; pass `--tab <id>` to work in another one (from
  `secondo browse.tabs`, or a tab the user lent). `context.newPage()` opens another
  tab; the session follows the tab a call ends in.
- Several browsers can be connected, typically one per Chrome profile (each
  with its own logins); `secondo status` lists them. `--browser <id|name>` works
  in that one: the session opens a tab there and stays in it. Without it, the
  first connected browser. `--tab` and `--browser` exclude each other.
- `state` persists with the tab between calls; JavaScript bindings do not.

## The user's browser

- If the browser is not connected, the error says what the user must do; pass
  it on and wait instead of retrying.
- Use the user's own tabs only when they lent them or asked. Logins, 2FA,
  captchas and payments go to the user with `handoff()`.
