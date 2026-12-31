---
type: Guide
title: Development
description: >
  Building Secondo.app and the CLI, the checks before a change goes in, checking
  it for real on a Mac nobody is using, and how a release happens.
---

# Development

## The CLI

[Bun](https://bun.sh) is all it needs, on a Mac or Linux:

```sh
bun install
bun run check          # format, lint, types, dead code, tests
bun run src/main.ts    # the CLI from source
bun run build          # dist/secondo, one file with the guides inside
```

Two development tools, `@celados/argc` and `@celados/harness`, come from
npm.celados.com ([`bunfig.toml`](../bunfig.toml)); both are public.

The tests that need a browser look for a Chromium and are skipped without one.

## The app

Needs Xcode. Its tests run without a certificate:

```sh
swift test --package-path app
```

To build it you also need Rust, `jq`, and a Developer ID certificate in your
keychain. macOS ties the two permissions to the signature, so put your own team in
`scripts/signing-identity.sh` and your own bundle id in `app/support/Info.plist`
first:

```sh
scripts/build-driver.sh   # cua-driver with our patch, about 6 minutes the first time
scripts/build-app.sh      # dist/Secondo.app, signed for this Mac
```

`SECONDO_PICTURES=<folder> swift test --package-path app` keeps a picture of every
state of every window. Look at them after changing one.

## For real

Tests do not prove what happens on a screen. After a change to input, filming or
the app's windows, and before a release, run it on a Mac nobody is using. It takes
that Mac's screen and its pointer for about two minutes:

```sh
scripts/live/run.sh <ssh host> --app dist/Secondo.app   # --film: the whole screen too
```

It checks an agent at work behind other windows, taking over and handing back,
recordings, an agent that hangs or dies, and the settings, with real clicks
([`live.ts`](../scripts/live/live.ts)). Pictures come back to `dist/live/out`. Setup is
not in it: walk through it by hand.

## Release

Bumping `version` in `package.json` on `main` releases. The
[workflow](../.github/workflows/release.yml) builds, signs, notarizes, publishes to
`static.celados.com/secondo`, where installed apps look for updates, and attaches
the same files to a GitHub release.
