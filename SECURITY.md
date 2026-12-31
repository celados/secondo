# Security

Report a vulnerability privately through
[GitHub's private vulnerability reporting](https://github.com/celados/secondo/security/advisories/new),
not in a public issue. Include the version and the steps that show it.

Fixes land in the latest release, and installed apps update to it by themselves; older versions are
not patched.

An agent that uses Secondo runs as you, in your shell, and could already run any command you can.
Secondo's sockets are for your user account alone, but it is not a sandbox for the agent, and other
programs of the same user can reach it too. What we do treat as a vulnerability:

- another user, or something on the network, being able to drive Secondo;
- an update being installed that we did not sign;
- input reaching a window, or a film continuing, after a person has taken it over;
- the text an agent types being written to a recording's `events.jsonl` or to `daemon.log` by Secondo.

A film shows what its window shows, and window titles and the names of controls are recorded as they
are: if a page displays something private, so does the film. Sign in before you film.
