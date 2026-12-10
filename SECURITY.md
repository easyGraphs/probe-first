# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use [**Report a vulnerability**](https://github.com/easyGraphs/probe-first/security/advisories/new)
(GitHub private vulnerability reporting). You will get an answer within a week.

Only the latest version on the `main` branch is supported.

## What is worth reporting

The editor runs in the browser and keeps designs in the browser's local storage; there are no accounts and
no stored user data. The part that matters is the compile service (`server/compile.mjs`), which runs
`arduino-cli` / GCC on a sketch sent by anyone who can reach it. Reports of the following are very welcome:

- a sketch that makes the build read a file outside the sketch and the bundled libraries, and returns its
  contents in the firmware or in an error message;
- a sketch that gets past the time, file-size or firmware-size limits, or leaves a process running;
- a request that makes the server write outside its temporary folder;
- a design file or firmware that runs script in the page of someone who opens it.

## What the service does and does not promise

The sketch filter refuses `#include` of paths outside the sketch, inline assembly and a few preprocessor
features that can pull files into a build. It is a filter in front of compilers that were not written for
hostile input, not a sandbox. An instance that strangers can reach should also run with:

- no network access for the container,
- no credentials or tokens in its environment or filesystem,
- a read-only root filesystem and an unprivileged user (the Docker image is built for both),
- a rate limit on `POST /api/compile`,
- the agent endpoint switched off (`AGENT_ENDPOINT=off`).

The agent endpoint (`/mcp`, see [docs/agents.md](docs/agents.md)) has no key and is meant for the machine
the server runs on. From the source it answers callers on that machine only. In the Docker image it cannot
see where a caller is, and answers any caller that names the server `localhost`; publish the port on
`127.0.0.1` only. A way for a web page of another site, or for a caller that does not claim to be local,
to use it is worth reporting.

On a developer's machine, `npm run dev` serves the compile service on localhost. It accepts only JSON
requests from the editor's own page, so that another web site open in the same browser cannot use it.
