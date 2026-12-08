# Spec: connecting agents to Probe First over MCP

Status: agreed in an interview on 2026-12-08. Steps 1 to 4 of the order of work (the headless core, layout
and the SVG picture, the live link to a tab, then ratings, the run script and `set_firmware`) are built,
for `npm run dev`, the production server and the Docker image; hosted pairing (step 5) is not. Of the checks, ratings exist for resistors, LEDs, transistors and microcontrollers
only, and an output wired to another output is not detected. In the live link, a call
in flight when the tab closes fails with a message rather than returning a partial result, a hidden tab is
stepped as fast as it can go instead of in real time (it draws no frames), and every agent session works
in the connected tab. The layout is greedy, with no look-ahead:
tidy for circuits with a symbol per ground and supply, crowded when many wires share one; see [agents.md](agents.md). Sections marked **Proposal** are my suggestions
and were not asked about.

Differences from this spec in what was built: the protocol layer is written by hand in `server/mcp.mjs`
rather than taken from the SDK, since the endpoint only answers requests; the wiring warnings arrived with
step 1; and compiling a sketch happens on `simulate` start rather than through a `set_firmware` tool.

## Goal

An AI agent designs a circuit together with the user, live: it adds parts and wires into the editor tab
the user has open, runs the simulation, measures, and corrects. The same tools work with no tab open, so
the agent can also build and verify a circuit unattended and show it later.

Out of scope for the first version: reviewing as a separate mode, accounts, PNG pictures, anything on the
hosted site.

## Decisions

| Topic | Decision |
| --- | --- |
| Main job | Design with the user, live in their tab |
| Where it runs | Inside the app's own server: `npm run dev`, the Docker image, later the hosted site. Not a separate program |
| No tab attached | The server keeps the design and simulates it in Node (headless) |
| Tab attached | The tab is the simulator and the source of truth; the server relays |
| Edits | A batch of operations, all applied or none; the reply names the failing step |
| Edit control | Applied at once; one batch is one Undo entry in the tab |
| User and agent editing together | Operations are small and apply to the design as it is now; one that no longer fits fails with a clear message |
| Layout | The server places new parts and routes their wires. Existing parts never move, except through a tidy tool that re-lays out the whole circuit on request |
| Simulation control | The agent may start, stop and reset; operate parts (buttons, pots, sensor sliders, serial input); run a timed stimulus script; edit and upload firmware (sketch or ESPHome YAML) |
| Time | "Run for N seconds" waits for the tab's simulation in real time, capped (30 s of waiting), then reports how far it got |
| Observing | Numbers on request, signal summaries, serial output and part states, a picture |
| Picture | SVG rendered by the server; from the tab when one is attached |
| Checks | Wiring mistakes after every edit; exceeded limits after every run; a note on what the models leave out with results |
| Awareness | The agent gets a list of the user's edits since its last call. No selection, no live interactions |
| Files | The server never touches the user's files. Tools return and accept a design as JSON; the agent saves and loads it with its own file tools |
| Compiling | Whatever the server the user runs can do: local tools under `npm run dev`, the bundled compilers in Docker, the hosted compiler on the hosted site |
| Which tab | The one where the user pressed "Connect an agent" |
| Handover | Opening the editor shows the user's own circuit as always. On Connect, the tab asks: load the agent's circuit, or hand mine to the agent |
| Local access | Requests from the same machine only, no key; pages of other sites are refused |
| Hosted site (second step) | A tab is required: no headless runs on the cluster. Pairing by a code created with "Connect an agent", valid for that tab until it closes or the user disconnects, with a visible badge |
| First version | Local only: live and headless, edits, runs, checks, SVG |

One earlier answer was replaced by a later one: "the file is written back at once when I edit in the tab"
cannot hold once the server does not see the project folder. With "the agent handles the files", a manual
edit reaches a file only when the agent saves again. The change list is what tells the agent that it
should.

## How it fits together

```
agent ──MCP (HTTP, /mcp)──▶ app server ──┬── headless engine in Node      (no tab attached)
                                         └── events + replies ──▶ tab     (tab attached: store, engine, canvas)
```

- **Workspace.** One MCP session works on one workspace. A workspace is either a design held by the
  server, or a link to a connected tab.
- **Tab link.** The same pattern as the Home Assistant bridge (`server/esphome.mjs`,
  `src/components/esphome/link.ts`): the tab keeps a server-sent event stream open and answers with
  POSTs. The stream is the tab's presence; when it closes, the workspace falls back to the design as last
  seen.
- **Connect.** A toolbar button. Locally it attaches the tab to the waiting agent session without a code.
  It shows a badge while an agent is connected, and a Disconnect.
- **Operations in the tab** go through the store, so they are undoable and the running simulation
  rebuilds as it does for a manual edit.

## Tools (**Proposal**)

| Tool | Purpose |
| --- | --- |
| `find_parts` | Search the component registry: type, pins, parameters with units, hint |
| `get_design` | The circuit as a readable netlist, the user's edits since the last call, and whether a tab is attached |
| `edit` | Batch of operations: add part, remove part, set parameters, connect pins, disconnect, rename. Returns the wiring check |
| `tidy` | Re-lay out the whole circuit |
| `set_firmware` | Set a board's sketch or ESPHome YAML and compile it; returns compiler errors |
| `simulate` | Start, stop, reset |
| `run` | Advance by a duration, with an optional stimulus script (at t: press, release, set value, send serial) and a list of things to measure at given times. Returns measurements, limit warnings, the models' caveats |
| `measure` | Voltage at a pin, current through a part, power; probe summaries (min, max, mean, frequency, duty); serial output; part states |
| `picture` | SVG of the canvas with live values |
| `export_design` / `import_design` | The design as JSON, for the agent to save to and load from a file |

Parts are addressed by their reference (`R1`, `U1`) and pins by id (`U1.IO8`). The agent never supplies
coordinates.

## Checks

- **Wiring, after every edit:** pins left unconnected, no ground, a part with no supply, a pin wired only
  to itself, an output wired to another output.
- **Limits, after every run:** the engine's own faults, pin current over a chip's rating, a supply above
  a chip's maximum, an LED or transistor over its current.
- **Caveat with results:** a short, fixed note of what the models leave out (no heating, no breakdown
  voltages, simplified chips), so a clean run is not reported as proof that hardware is safe.

Limit checks need ratings on the parts. Chips have some today (`maxVcc`); LEDs and transistors do not.
Adding ratings to the component contract is part of this work.

## Work this needs that does not exist yet

1. **The engine in Node outside tests.** The simulator and the components are TypeScript with JSX, and the
   server is plain JavaScript. The dev server can load them through Vite, as `scripts/build-examples.mjs`
   does; the production server needs a second build output for the server side.
2. **Automatic placement and wire routing.** New. Place new parts on the grid near what they connect to,
   route wires at right angles around bodies, plus the whole-circuit tidy.
3. **A change log in the store,** so the tab can report the user's edits since the agent's last call.
4. **Ratings in the component contract** for the limit checks.
5. **The MCP endpoint.** **Proposal:** the official `@modelcontextprotocol/sdk` as a server-side
   dependency rather than a hand-written protocol layer.
6. **SVG on the server.** The symbols already render to static markup in `contract.test.ts`; the canvas
   around them (wires, labels, live values) has to render the same way.

## Edge cases settled by the decisions

- **The user deletes a part the agent is about to wire:** the batch fails as a whole and names the step;
  the change list in the next `get_design` shows the deletion.
- **The tab closes mid-run:** the call returns what it has, marked as interrupted; the workspace becomes
  headless with the last design.
- **Simulation slower than real time:** `run` returns at the cap with the simulated time reached.
- **Headless `run`:** runs as fast as the machine allows, with the same cap on waiting.
- **Two tabs connected:** the newest Connect wins; the older tab shows that it was disconnected.

## Open points

- **Docker and "same machine only".** Decided on 2026-12-09: inside a container, requests from the host
  do not come from localhost, so the image goes by the name in the request (`localhost`) and is to be run
  with the port bound to `127.0.0.1`. The endpoint is on by default in the image and switched off with
  `AGENT_ENDPOINT=off`, which the hosted site's deployment sets. No key.
- **Several agents on one workspace.** Not asked. Proposal: allowed; operations are already small.
- **Agents that cannot view SVG.** PNG was set aside to avoid a native image library. Revisit if it
  blocks real use.
- **Hosted limits.** Compile requests from agents share the existing compile queue; whether agents need
  their own, lower limit is undecided.
- **ESPHome boards.** Whether the agent can see the Home Assistant bridge status or act on entities was
  not discussed.

## Order of work (**Proposal**)

1. Engine in Node, `find_parts`, `import_design` / `export_design`, `edit` without layout, `measure`,
   `run`: a headless agent can build and verify.
2. Automatic placement and routing, `tidy`, `picture`.
3. Tab link, Connect button, handover prompt, change log: the live job.
4. Checks with ratings, stimulus scripts, `set_firmware`.
5. Hosted pairing.

Step 3 is the user's main job; steps 1 and 2 come first because the tab link is built on the same
operations and the layout decides whether a live session is pleasant to watch.
