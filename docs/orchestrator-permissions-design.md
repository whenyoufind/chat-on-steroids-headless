# Independent orchestrator permissions — implementation status

**Not enabled.** The permission store and restricted file executor are isolated
components with unit tests. They are not wired into the production broker,
Control API, MCP tool dispatch or CLI. Do not create a real grant file based on
this draft. Existing COS and orchestrator behavior is unchanged.

## Roadmap decision: deferred research

Independent worker permissions are an optional future feature, not a blocker
for the current Codex orchestration integration. The current personal workflow
uses the existing permissive/YOLO settings and natural-language task scope.
Task instructions are useful for cooperative agents, but are not a security
boundary. Do not silently change existing permission defaults or enable the
prototype as part of this archive.

The full independent architecture consultation is preserved in
[Astra architecture review (Russian)](orchestrator-permissions-astra-review.md).
It was produced from a text-only description, without inspecting this repository;
its platform assumptions and proposed transport boundaries remain unverified.
The isolated implementation and tests below are retained for future work, not
as a claim that the worker permission feature is available.

When resuming, first verify the provenance and isolation properties of the actual
MCP transport. Then choose a supported boundary, integrate the policy primitives,
and perform end-to-end acceptance tests before exposing or enabling the feature.

## Required boundary

Ordinary COS conversations keep their current capability and chat-trust policy.
The orchestrator needs a distinct user-authorized ceiling for a local project;
each worker starts with no file permissions and receives only an explicit
subset of that ceiling. The worker's immutable allocation identity (not its
display ID or a rotating run ID) must bind it to that assignment. Revocation
must be checked again at execution, including after any asynchronous work.

The current Core, Desktop and Plugins connectors share the dispatch kernel.
An ordinary request may intentionally execute without a proven conversation
identity. A restricted worker request lacking that proof cannot be
distinguished from an ordinary unattributed request. Denying only known worker
IDs or adding checks to individual file tools is therefore insufficient.

Two possible deployment designs:

1. A distinct worker connector/environment, with authenticated worker provenance
   and no access from worker sessions to the unrestricted ordinary connector.
   This preserves anonymous ordinary-chat behavior, but requires verifying that
   provider/session isolation actually enforces that separation.
2. Explicit user opt-in to exact attribution on all shared tool entry points
   whenever restricted workers have been admitted. Anonymous calls fail closed,
   including ordinary anonymous calls. This changes existing behavior and must
   not be silently activated. Durable deny-only conversation tombstones must
   survive pruning, worker retirement, restart and removal of the grant.

The first design better matches the requirement to leave ordinary chats alone.
Neither design is implemented or validated end-to-end.

## Isolated components

- `src/shared/orchestrator-permissions.ts`: strict file capability vocabulary
  and operation schemas.
- `src/main/orchestrator-access.ts`: private, separate on-disk grant reader
  and per-allocation assignment store. The grant is human-authored; the module
  has no API to create or expand a user grant. Assignment changes are capped
  by the current grant and bind to exact owner, setup profile, allocation and
  policy IDs. Grant generation and pinned directory identities are checked
  when computing effective permissions.
- `src/main/orchestrator-files.ts`: bounded Linux-only file operations using
  directory descriptors, with permission checks, path restrictions, no
  symlink/hardlink access, and no shell, arbitrary code execution, desktop or
  plugin access. Edit is conditional on the old content hash. File moves
  refuse existing destinations; directory moves and recursive deletion are
  not supported.
- `test/orchestrator-permissions.test.ts`: disposable-profile and real
  temporary-file tests. No real user grants or settings are changed.

These modules are internal primitives, not an authorization boundary by
themselves. The future runtime must supply identities from trusted broker and
transport state, verify approved project and managed-worktree leases, read
the current assignment/grant at execution, and deny every other tool route.
The local filesystem and other processes running as the same OS user are
trusted in this prototype. It is not a general-purpose OS sandbox or a defense
against malicious concurrent local processes. File outputs must not be executed
automatically by a more privileged process.

## Remaining acceptance criteria

- Prove exact worker attribution before any privileged handler runs; deny
  stale, unknown, ambiguous and foreign worker identities without ordinary
  fallback. Include nested calls and all connector surfaces.
- Add durable broker binding and admission/rollback rules, exact run/allocation
  validation, and separate human authorization UI or a reviewed local
  administrative mechanism.
- Publish `get_agent_permissions`, `set_agent_permissions`, and initial
  `spawn_agents.permissions` only after the actual runtime boundary exists.
  Update CLI, tool descriptions and orchestration skill together.
- Exercise both ordinary and restricted callers through real MCP dispatch,
  test revocation, restart, worktree and owner isolation, and then perform
  native Codex delegation using a disposable authorized environment.
- Design OS-level process isolation separately before adding terminal access.
  A Git worktree alone does not isolate a shell.
