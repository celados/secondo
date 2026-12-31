# Secondo

**You and your agent, on one Mac.** Secondo gives an agent windows of its own. It
clicks, types and films behind your work, while your pointer, your keyboard and
the app in front stay with you.

![A note being written in one window while an agent changes prices in a small live picture beside it, with a Take over button](docs/images/secondo.jpg)

- **Windows of its own.** A clean browser that shares nothing with yours, or a
  native app, driven from any agent that can run a command.
- **You can step in.** A small picture shows what the agent is doing. Take the
  window over to sign in or fix something, then hand it back.
- **It films what it does.** A plain 60 fps video of the window, even when yours
  cover it, with every click written beside it.

[Download for Mac](https://static.celados.com/secondo/latest.dmg) ·
[Watch it work](https://celados.com/blog/meet-secondo)

## Start

You need a Mac with Apple silicon and macOS 15 or later. Drag
Secondo into Applications and open it: it walks you through Accessibility and
Screen Recording, and makes a test film so you know both work. Then tell your agent:

```text
Run `secondo --help` and learn to use this Mac.
```

What it writes looks like this:

```bash
secondo exec --session prices --code - <<'EOF'
const app = await secondo.open({ browser: { urls: ['https://example.com/admin'] } })
const { id } = await capture.start({ label: 'Autumn prices' })
await app.fill('Price', '16.50')
await app.click('Save')
capture.stop()
await capture.wait(id)
EOF
```

`secondo guide` prints the whole API ([the same text](src/docs/secondo.md)).
For agents that load skills there is a stub in [`skills/secondo`](skills/secondo);
all it does is send them to `secondo --help`.

From a terminal, `curl -fsSL https://raw.githubusercontent.com/celados/secondo/main/install.sh | sh`
installs the same app. It updates itself.

## Good to know

- **The two permissions are broad.** With them an app can see your screen and
  click anywhere on it. That is a reason for this code to be open.
- **Nothing is uploaded.** Films stay in `~/Movies/Secondo`, and Secondo collects
  no usage data. It goes online to look for its own updates and to fetch the
  agents' browser (Chrome for Testing, about 200 MB). What your agent reads goes
  to whichever model runs it.
- Web pages work best. In a native app an agent can click, type and scroll, but
  while filming one it can only click.
- One recording at a time.
- Clicking through a screen is slow. Where there is an API or a command, an agent
  should use that, and `secondo --help` tells it so.
- If you have [browse](https://github.com/anomalyco/browse), `secondo browse.*`
  also reaches the Chrome you use yourself. Without it, nothing mentions it.

## Inside

- [Architecture](docs/architecture.md): the CLI, the daemon, the app, and why
  each exists.
- [Recording format](docs/recording-format.md): what is in a recording's folder,
  for whoever wants to draw the pointer or cut the film.
- [Development](docs/development.md): build, test, release.

System input goes through [cua-driver](https://github.com/trycua/cua) with
[one small patch](app/driver/README.md), and updates through
[Sparkle](https://sparkle-project.org). The licenses of what the app contains are in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

[Issues](https://github.com/celados/secondo/issues) are welcome, pull requests
from outside are not ([why and how](CONTRIBUTING.md)). [MIT](LICENSE).
