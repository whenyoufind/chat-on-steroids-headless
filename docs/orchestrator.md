# COS Orchestrator (MVP)

Use an unmodified native Codex client as a prime orchestrator, and delegate work to browser-based COS workers. A local STDIO MCP adapter and JSON CLI share one Control API client. They do not start a second daemon, authenticate to ChatGPT, implement another worker scheduler, or select the Codex model. The Codex account/client must already offer the model you want to use.

## Layout

- `src/orchestrator/client.ts`: local authenticated Control API client and bounded waits.
- `src/orchestrator/types.ts`: task and response contracts.
- `src/orchestrator/mcp.ts`: STDIO MCP tools using the existing MCP SDK.
- `src/orchestrator/cli.ts`: human/script interface.
- `src/main/control-workers.ts`: the existing owner-scoped worker API, extended with projects, worktree metadata and exact Stop.
- `skills/cos-orchestration/SKILL.md`: optional agent instructions, not a Codex plugin yet.
- `scripts/build-orchestrator.mjs`, `scripts/install-orchestrator.mjs`: build and opt-in user install.
- `test/orchestrator.test.ts`, `test/control-api-workers.test.ts`: SDK transport and broker integration tests.

## Build and configure (Linux headless)

From the repository, with Node.js 22+ and dependencies installed:

```sh
npm run headless:build
npm run orchestrator:build
npm run orchestrator:install
```

The optional install creates `~/.local/bin/cos` pointing to `out/orchestrator/cos.cjs`. Set `COS_BIN_DIR` to use a different user bin directory. It will not replace an unrelated existing executable. Keep the checkout and its production dependencies in place. Alternatively run the absolute path to the built executable; no installation is necessary.

Use your existing initialized headless profile. Stop its daemon normally from your own terminal or user service manager before enabling the Control API (if it is not already enabled):

```sh
node out/headless/main.cjs control-api allow-actions
```

Use the same `--profile /absolute/path` on daemon and client if you do not use the default profile. Open Codex in a folder already covered by an approved local root; registration is optional. `cos projects` reports whether the configured current workspace is approved, independently of the registered project list. `project-add` is available for optional catalog grouping; it does not approve a new folder or create a native ChatGPT Project. If necessary, grant the folder explicitly with the existing `approve` command or private permissions UI. To use isolated Git worktrees, approve a parent of the repository, and enable "Isolate new workers in Git worktrees" in COS. Shared checkouts are otherwise possible: worktree allocation is controlled by COS settings, not the client.

**Grant boundary:** `control-api allow-actions` is an explicit opt-in to the existing broad local Control API. Other trusted processes of the same OS user that can read the profile token can also act within this grant. Do not publish the port, token, or profile. `control-api read-only` disables worker control while keeping ordinary read routes; `control-api off` disables the API. These commands apply on the next daemon start. Worker mode must also be enabled in COS. The client never enables permissions or starts a daemon itself.

**Shared worker permissions:** ChatGPT workers spawned by native Codex use the same live COS capability settings, approved folders, Read-only mode, command rules, and existing tool restrictions as chat-spawned workers. There is no separate Codex grant or per-worker capability override. Workspace → Permissions → **YOLO mode** is a shortcut for the existing Full access preset, requiring a local confirmation. It does not change approved folders, command rules, chat trust, connector/Control API settings, or OS consent. Read-only and the individual switches remain available. Native Codex workers have no ChatGPT prime, so strict chat allowlisting prevents their admission; the client cannot change that setting. The optional independent permission design is deferred; see [research archive](orchestrator-permissions-design.md).

Start the rebuilt daemon using your normal service command and ensure the signed-in Firefox/LibreWolf companion and Core connector are working as before. The client reads rotating endpoint/token files from the private profile for each request, uses direct loopback HTTP, and does not print the token or store it in Codex.

```sh
cd /absolute/path/to/your/project
cos health
cos projects
cos owner
cos agents list
```

## Connect native Codex

Register the STDIO server once. For a deterministic project and owner, set an explicit workspace; substitute your actual absolute paths:

```sh
codex mcp add cos -- /absolute/path/to/chat-on-steroids/out/orchestrator/cos.cjs --workspace /absolute/path/to/your/project mcp
codex mcp get cos
```

Or if `cos` is on PATH:

```sh
codex mcp add cos -- cos --workspace /absolute/path/to/your/project mcp
```

Without `--workspace` the adapter uses the launched process's current working directory. Do not assume a particular Codex launch directory. An explicit workspace is recommended for project-specific configurations. You can also configure `--profile` and `--owner` before `mcp`. Example Codex configuration (equivalent to registration):

```toml
[mcp_servers.cos]
command = "/absolute/path/to/chat-on-steroids/out/orchestrator/cos.cjs"
args = ["--workspace", "/absolute/path/to/your/project", "mcp"]
startup_timeout_sec = 10
tool_timeout_sec = 120
```

Start a fresh native Codex session after registration. Select your normal Codex model. Ask it to use COS MCP tools explicitly, for example:

> Delegate the authorized implementation and test review to two COS workers with separate scopes. Check their status, collect reports, verify diffs/tests and do not push changes.

Install the optional skill manually if desired: copy `skills/cos-orchestration` into your Codex user skills directory (normally `~/.codex/skills/`, or the corresponding `CODEX_HOME` directory). This does not install a plugin. Do not replace an existing skill of that name without reviewing it.

## Identity and persistence

A private random owner UUID is persisted per canonical workspace path and profile under `orchestrator-owners/`. CLI and MCP share this identity; restarting either does not terminate the workers. Two Codex instances using the same profile and workspace intentionally share one owner. Use distinct explicit `--owner UUID` values for independent sessions, and keep the UUID to reconnect. Use the same options on CLI and MCP. A run ID and a worker ID identify one broker incarnation; the allocation ID survives reusable worker revival. Keep the latest returned run ID after a follow-up. The owner UUID is a routing identity, not a second authentication factor; the same OS-user Control API token is the existing trust boundary.

## Tools and CLI

| MCP tool | CLI command | Contract |
|---|---|---|
| list_projects | cos projects | Current workspace approval and optional registered approved local projects |
| spawn_agents | cos agents spawn --input assignment.json | Admit a batch of 1–8 assignments |
| list_agents | cos agents list | Status, exact IDs, model, worktree metadata |
| agent_status | cos agents status worker-1 | One worker |
| send_message | cos agents message worker-1 "Clarify this" | Queue a follow-up; wakes reusable worker |
| wait_agents | cos agents wait worker-1 worker-2 --mode all --timeout-ms 30000 | Any/all, up to 60 seconds |
| get_result | cos agents result worker-1 | Status and offered reports for one worker |
| list_reports | cos agents reports | Offered reports; no automatic acknowledgement |
| ack_reports | cos agents ack RECEIPT_ID | Explicit receipt acknowledgement |
| stop_agent | cos agents stop worker-1 | Exact turn Stop or cancel never-bound invitation |

All CLI results are JSON; non-MCP errors go to stderr with nonzero exit. Optional `--run UUID` selects a family. A `spawn` assignment can also be supplied through stdin. Example:

```json
{
  "context": "Use the existing test framework. Do not push or merge.",
  "workers": [
    {
      "name": "implementation",
      "goal": "Add the requested parser behavior.",
      "scope": ["src/parser.ts", "test/parser.test.ts"],
      "acceptanceCriteria": ["Parser unit tests pass", "Report files and test results"]
    },
    {
      "name": "review",
      "goal": "Review the existing parser and suggest edge cases.",
      "scope": ["Read only; no file changes"],
      "acceptanceCriteria": ["Return a short list of concrete findings"]
    }
  ]
}
```

Optionally include `projectId` from `cos projects`. Without it the client selects its exact configured workspace (the current directory by default), even if the project list is empty. The daemon checks the canonical existing folder against current approved local roots before admission and again before commit. No catalog entry or folder grant is created. The source workspace is included in the durable worker task context for unregistered workspace selection, and the existing broker cwd binding applies; managed worktrees retain priority. The combined task text is capped at 4,000 characters, and shared context at 4,000 including the generated workspace note. COS limits and saved model/reasoning defaults still apply. Admission does not prove a browser chat received the task. Rebuild and restart both daemon and MCP client when upgrading to this workspace selection contract.

`wait_agents` waits until any/all selected workers are sleeping, finished or failed. It returns explicit `timedOut` without cancelling work; cancellation of the MCP call only cancels that wait. It does not interpret lifecycle as successful completion. Use reports and actual verification. Results are worker-reported text, not independently verified test or changed-file metadata. Worktree path, base and branch come from the broker's existing lease registry and are metadata, not a fresh validation of its contents. Review Git diff/status and run tests yourself. No automatic merge, cleanup or push.

`get_result` returns the worker state and its currently offered unacknowledged reports. Reports can include prior assignments; inspect IDs/time and text. Acknowledge after consumption, never before. The inbox is not an unlimited historical result store. A failed or interrupted worker may have a failure report rather than a completed result. To stop, the MCP tool requires exact `runId`, `workerId`, `allocationId` and (for a bound running worker) `turnId` from status. CLI Stop observes those IDs immediately before sending. A 202 is a request to stop, not proof of provider cancellation; queued follow-ups may revive a stopped worker. A never-bound invitation can be cancelled; a bound chat without an observed turn is refused rather than stopping an unknown answer. No automatic retries of ambiguous mutations.

## MVP limitations

- Scope and acceptance criteria are **instructions**, not enforced per-worker path ACLs or an OS sandbox. COS approved roots, existing worktree checks and configured capabilities remain the actual permission boundary. A worker with command access can have broader access than its assigned scope. Use least privilege, disjoint tasks and review.
- Worker model/reasoning and isolation are chosen in existing COS settings. No model entitlement changes, provider quota bypass, remote-project orchestration in this client, automatic merging, or hard per-task cancellation of all future messages.
- The client uses bounded polling over the existing API rather than an extra event service. Stop and worktree inspection are not a guarantee of termination of every subprocess; follow the existing COS controls.
- Native Codex live model delegation requires the user's running daemon, browser and account; mocked/fixture tests are not live-account validation. Plugin packaging is deferred.
