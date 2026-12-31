# Secondo

A signed Mac app with a CLI inside (argc, Bun) that lets any shell-capable agent
work in windows of its own on the user's Mac and film them.
[Architecture](docs/architecture.md) says what owns what;
[development](docs/development.md) how to build, check and release.

- No provider registry, no common action API, no alias for a renamed command.
- No per-agent adapters. Agents reach secondo through a shell and the `secondo` skill
  stub; do not add MCP servers, plugins or host hooks.
- Secondo.app alone holds macOS permissions, frames and virtual displays. macOS judges
  a program by the app that started it: ask Secondo.app over its socket
  (`secondo status`) for its permissions, never by running its binary from a shell.
- The bundle id `com.celados.secondo` and the team id carry the grants. Changing
  either makes every person grant them again.
- `src/driver/plan.ts` paces input for people who watch. Keep it that simple: it is not there
  to make an agent pass for a person, and nothing that does belongs in this repository.
- An input whose real send time is unknown is refused while recording, never
  estimated. The cua-driver patch goes away once trycua/cua#11218 lands.
- `src/capture/format.ts` and [recording format](docs/recording-format.md) change together.
  Other programs read recordings: a change that breaks them gets a new `schemaVersion`.
- `browse` exists only where it is installed. Nothing an agent or a person can see
  elsewhere may name it; add a test when you add a surface. secondo is only a client of its
  relay; do not vendor, patch or reimplement it, and keep its docs read live.
- Agent-facing surface: the `summary` in `src/index.ts` (`secondo --help`) routes to
  the guides in `src/docs`. Keep the `skills/secondo/SKILL.md` stub a one-line pointer to it.
- The app's windows are SwiftUI, a pure function of their state; every state is drawn
  by a test in `app/Tests`. Look at the pictures
  ([how](docs/development.md#the-app)) after changing one. Host them in `Face`, never a bare
  `NSHostingView`: it keeps the system's focus ring and title-bar inset out.
- Before push: `bun run check` green. After a change to input, filming or the app's
  windows, also run [the live checks](docs/development.md#for-real), never on the user's own Mac.
- This repository is public. Machine names, people, credentials and internal plans go
  into `AGENTS.local.md`, which git ignores.

@AGENTS.local.md
