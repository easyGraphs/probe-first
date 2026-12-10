# Working with an AI agent (MCP)

Probe First has a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. An AI agent connected
to it can look parts up, build a circuit, write the firmware, run the simulation and measure the result,
either in the editor tab you have open, while you watch and edit beside it, or on its own with no browser.

You need the editor running on your own machine, from the source or from the Docker image. The hosted site
does not offer it.

## Connecting

1. Start the editor on your machine and leave it running. With Docker:

   ```sh
   docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/easygraphs/probe-first
   ```

   Or from the source:

   ```sh
   npm install
   npm run dev
   ```

   The endpoint is the editor's own address with `/mcp` added. It is on the same port as the editor, so
   there is no second port to open or publish, and the port depends on how you started it:

   | Started with | Editor | Endpoint for the agent |
   | --- | --- | --- |
   | Docker | http://localhost:8080 | `http://localhost:8080/mcp` |
   | `npm run dev` | http://localhost:5173 | `http://localhost:5173/mcp` |
   | `npm run build`, then `npm start` | http://localhost:8080 | `http://localhost:8080/mcp` |

   Write the address with `localhost` in it, as here. It answers only programs on the same machine, and
   needs no key.

2. Add the endpoint to your agent. The examples use Docker's address; for `npm run dev` put `5173` in
   place of `8080`.

   **Claude Code**, in the folder you work in:

   ```sh
   claude mcp add --transport http probe-first http://localhost:8080/mcp
   ```

   In a session that was already open, run `/mcp` and reconnect `probe-first`, or start a new session.
   To change the address later, remove the entry first: `claude mcp remove probe-first`.

   **Claude Desktop** starts local programs only, so it needs a bridge to an HTTP endpoint. In
   `claude_desktop_config.json` (Settings, Developer, Edit Config), inside `mcpServers`:

   ```json
   "probe-first": {
     "command": "npx",
     "args": ["-y", "mcp-remote", "http://localhost:8080/mcp", "--transport", "http-only"]
   }
   ```

   Restart Claude Desktop afterwards. This route has not been tested with Probe First.

   **Other clients.** Any client that supports MCP over "streamable HTTP" takes the address above; how it
   is entered differs per client. Only Claude Code has been tested. The endpoint answers each request with
   plain JSON and does not open a stream of its own, so a client that only speaks the older SSE transport
   will not connect.

3. Open the editor at its address from the table and press **Connect an agent** in the toolbar. The button
   reads "Waiting for an agent" until the agent's first call, and "Agent: …" with the tool's name while it
   works. Its tooltip shows the endpoint's address for this editor. Without this step the agent still
   works, on a circuit of its own that the server holds in memory and nobody sees.

4. Ask for something:

   > Add an LED with a resistor to pin D7 and blink it. Run it and tell me the LED current.

## Working in your tab

- The agent's edits appear as it makes them. Each batch of edits is one Undo step.
- You can edit beside it; with its next look at the circuit it is told what you changed.
- Its runs are the tab's simulation, in real time, so "run for 3 seconds" takes 3 seconds.
- Press the button again to disconnect. The agent then carries on with a copy held by the server.
- If the agent built something before you connected, the tab asks whose circuit to work on.
- One tab at a time: the one that connected last.
- The agent cannot read or write your files through Probe First. To keep a circuit, ask it to export the
  design and save it, or use Export in the editor.

## Tools

| Tool | What it does |
| --- | --- |
| `find_parts` | The component library: types, pins, parameters |
| `get_design` | Parts, nets and wiring warnings of the circuit as it is, where it lives, and what you changed |
| `edit` | A list of operations (add, remove, set, connect, disconnect, rename), applied all or none |
| `tidy` | Arrange the whole circuit afresh |
| `picture` | The circuit as an SVG image, with live colours and readings while it runs |
| `set_firmware` | Replace a board's sketch or ESPHome configuration and build it; compiler errors come back |
| `simulate` | Start (compiling sketches first), stop, reset |
| `run` | Advance by simulated seconds, with a script of things done on the way (operate a part, send serial text, take a reading); reports ratings that were exceeded |
| `measure` | Pin voltages, what parts show, power, serial output, probe signals |
| `export_design`, `import_design` | The circuit as the JSON the editor's Export and Import use |

- Pins are written `U1.D13`, by id or by the name printed beside the pin.
- Pressing a button or turning a pot is a `set` operation on that part, also while the circuit runs.
- The agent gives no coordinates. A new part is put beside the pin it is connected to, turned to face it,
  and its wires are routed around the other parts; an edit never moves what is already on the sheet, and
  `tidy` rearranges everything. The layout is greedy: it reads best when each place that needs ground or a
  supply has its own symbol, and gets crowded when many wires run to one.
- Building firmware needs the same compilers as "Compile & upload" in the editor: `arduino-cli` for the
  ATmega328P and the ESP32 RISC-V compiler for the ESP32 chips (see "Running" in the README).

## What a clean run does and does not tell you

Nothing burns out in the simulator, so parts can say what their real counterparts would not survive, and
`run` reports the ratings that were exceeded at about twenty moments of the run. So far these exist for
power in resistors (¼ W) and transistors, LED current, and on microcontrollers the supply, the current per
pin and pins held above the supply. Other parts have no ratings yet, a spike between two checks is missed,
and the models leave out heating, breakdown voltages and much of what chips do at their limits. An empty
list is a hint and not a proof.

## When it does not connect

- **Connection refused.** The editor is not running, or the agent has the wrong port. The endpoint is
  always on the port the editor page itself is on: 8080 for Docker and `npm start`, 5173 for `npm run dev`
  (Vite picks the next free one when 5173 is taken and prints the address it chose). An agent set up for
  one does not find the other.
- **No "Connect an agent" button.** The server does not offer the link: the hosted site, a server started
  with `AGENT_ENDPOINT=off`, or `npm start` without `npm run build` before it.
- **Refused with 403 in Docker.** The server was called under a name other than `localhost` or `127.0.0.1`,
  for example the machine's network name. Inside a container the caller's address tells nothing, so the
  endpoint goes by that name.
- **The agent says the circuit is empty, or is not yours.** No tab is connected, or the tab belongs to
  another server than the one the agent talks to (the Docker one and the `npm run dev` one are separate).
  Reloading the page or restarting the server drops the link; press the button again.
- **The agent has no Probe First tools.** The server was added after the session started: reconnect it, or
  start a new session.
- **A request from another machine or from a page of another site is refused.** This is intended.

## Docker and who can reach the endpoint

Run from the source, the endpoint tells callers on your machine by their address. Inside a container
every caller appears to come from Docker's own network, so the image goes by the name in the request
instead: `localhost` is let in, any other name is refused, and so is a web page of another site. A program
elsewhere on your network can claim to be calling `localhost`. That is why the commands here publish the
port as `-p 127.0.0.1:8080:8080`, which keeps it to your machine. With a plain `-p 8080:8080`, anyone who
can reach the port can drive the endpoint.

`AGENT_ENDPOINT=off` (`docker run -e AGENT_ENDPOINT=off ...`) removes the endpoint and the button. Use it
for any server other people reach. In the server the agent's simulations and firmware builds run on that
machine, and all agents share the one connected tab.

## Where the code is

The tools are `src/agent/workspace.ts`, the layout `src/agent/layout.ts`, the image
`src/agent/picture.tsx`, the tab's side `src/agent/tab.ts`. The protocol is `server/mcp.mjs`, the relay
to the tab `server/agent-link.mjs`, and `server/agent.mjs` puts the two on a server. The production server
loads the simulator from `dist-server/`, the second output of `npm run build`. Ratings are the `limits` hook of a component definition
(`src/core/component.ts`). What was decided and what is planned is in [mcp-spec.md](mcp-spec.md).
