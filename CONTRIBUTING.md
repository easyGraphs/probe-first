# Contributing

Thank you for wanting to improve Probe First. The most useful contributions are new components, fixes
to the models of existing ones, and example circuits.

## Getting set up

```sh
npm install
npm run dev        # editor on http://localhost:5173
npm test           # simulation tests, about half a minute
```

Node 22.12 or newer is needed. The tests and the bundled examples run without any compiler installed.
"Compile & upload" in the editor needs `arduino-cli`; the [README](README.md#running) says what to install.

## Adding or changing a component

A component is one file in `src/components/` and one line in `src/components/index.ts`. The
[README](README.md#adding-a-component) describes the contract, the simulation hooks and the rules every
model has to follow. Please read the rules before writing a model: most bugs found in review so far came
from breaking one of them.

A component is ready when:

- **It has a test** in `src/sim/engine.test.ts` that builds a small circuit around it and checks a voltage,
  a current or a pin level. Look at the existing tests for a part of the same kind.
- **It behaves at its limits**: nothing connected, supply at 0 V, a slider at either end, the simulation
  edited while running.
- **Its values come from a datasheet** where one exists, with the part number named in a comment.
- **It draws on the 10 px grid**, with pins on grid points, using the helpers in `src/components/kit.tsx`.
- If it is worth showing off, **an example** in `src/examples.ts`. Run `npm run build:examples` afterwards
  so the precompiled firmware is included (needs both compilers).

Nothing in `src/sim/` or `src/ui/` should need to know about a particular part. If your component cannot be
built without changing those folders, open an issue first so we can agree on the change to the contract.

## Pull requests

- One topic per pull request, with a sentence on what it does and how you checked it.
- `npx tsc --noEmit`, `npm test` and `npm run build` must pass; CI runs the same three on every pull
  request. A change to `server/` or the `Dockerfile` also builds the image and compiles a sketch for each
  chip inside it.
- `src/sim/contract.test.ts` checks every registered component and every example without any code per
  part: pins on the grid, a default for every param, drawing, simulating with nothing connected, surviving a
  rebuild. Your component is covered by it as soon as it is registered; it does not replace a test of what
  the part actually does.
- Match the style of the code around your change. Comments explain why, not what.
- A bug fix comes with a test that failed before the fix.

## Releasing (maintainers)

1. Set the new version in `package.json` (`npm version 0.2.0 --no-git-tag-version`) and merge that.
2. Tag that commit on `main` and push the tag: `git tag v0.2.0 && git push origin v0.2.0`.

The tag starts `.github/workflows/release.yml`. It stops if the tag and `package.json` disagree, tests the
Docker image, pushes it to `ghcr.io/easygraphs/probe-first` as `0.2.0`, `0.2` and `latest`, and creates
the GitHub release with generated notes. A tag with a suffix, such as `v0.3.0-rc.1`, is published as a
pre-release under its own name and does not move `latest`.

## Reporting bugs

Use the issue templates. For a simulation bug, the fastest route to a fix is a saved design
(toolbar: Save) attached to the issue, with what you expected to see and what you saw.

Security problems go through the private route in [SECURITY.md](SECURITY.md), not a public issue.

## Licence of contributions

The project is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). By submitting a
contribution you confirm that you wrote it or have the right to submit it, and you agree that:

1. it is licensed to everyone under the project's licence, and
2. you also grant the project's author a perpetual, worldwide, non-exclusive, royalty-free, irrevocable
   licence to use, modify, sublicense and relicense your contribution under other terms, including
   commercial ones.

You keep the copyright in your contribution. The second point exists because the public licence forbids
commercial use: without it, the author could not offer the project, with your contribution in it, under any
other licence.

Do not paste in code from elsewhere unless its licence allows it, and say where it came from if you do.
