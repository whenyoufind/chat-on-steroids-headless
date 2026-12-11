# Standalone Node daemon (no Electron)

The fork retains the browser-workspace changes from `3bd7441` (2.1.57), but the new Linux entry point is `out/headless/main.cjs`. It runs in ordinary Node.js, not Electron in a hidden window and not Electron's Node mode. The same Core MCP, authenticated loopback browser bridge, queues, planner, durable worker broker and recovery code are reused. The browser remains the normal signed-in Firefox/LibreWolf profile.

## Install from a clean checkout

Requirements: Linux, Node.js 22+ (tested with Node 26.12.1), npm, Git, native build prerequisites for npm packages, `secret-tool` and an unlocked desktop Secret Service (GNOME Keyring or compatible service), Firefox/LibreWolf 140+, and your own authorized ChatGPT account and MCP setup. On Debian/Ubuntu the `secret-tool` command is supplied by `libsecret-tools`; other distributions have their own package names.

```sh
git clone --branch headless https://github.com/whenyoufind/chat-on-steroids.git
cd chat-on-steroids
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run headless:build
npm run headless:extension
npm run tunnel
npm run rg
```

The Electron npm development package may be present while building the shared repository, but its executable is not downloaded by the install above. The Node bundle imports no Electron runtime. On a clean deployment checkout, after building and staging the extension, `npm prune --omit=dev` removes development dependencies (including Electron) entirely. Reinstall development dependencies if you later need to rebuild. The tunnel and ripgrep download scripts use the existing pinned native assets. No AppImage, Xvfb or bundled browser is needed.

## Initial local setup

Create a restricted API key and Secure Tunnel for your own account, following [the original Setup guide](setup.md#tunnel-setup). Create a new profile and approve a directory you own:

```sh
node out/headless/main.cjs init --tunnel-id tunnel_REPLACE_WITH_YOUR_ID --folder "$HOME/Projects" --keep-urls
```

Replace the placeholder with your actual tunnel ID (tunnel_ followed by 32 hexadecimal characters) and the folder with an existing directory. Omit `--keep-urls` if you want a new secret MCP URL every restart. With the option enabled, each URL and local port are kept in encrypted storage; keep the URL private. If you have an authorized manually managed tunnel instead, use `init --manual` rather than `--tunnel-id`.

Supply the restricted API key without putting it in the command line or shell history. In Bash:

```bash
read -rs -p 'Restricted OpenAI API key: ' COS_KEY
printf '\n'
printf '%s' "$COS_KEY" | node out/headless/main.cjs key
unset COS_KEY
```

The default Node profile is `${XDG_CONFIG_HOME:-$HOME/.config}/chat-on-steroids-node`. It is independent of the old Electron profile. The private key used to encrypt credentials at rest is held by Secret Service; its encrypted file is not compatible with Electron's `secrets.bin`. The process refuses an unmarked, non-private or already locked profile. To choose another profile, supply `--profile /absolute/path` consistently to all commands. Its parent directory must exist. Never point it at the old Electron profile.

## Start the daemon and browser

1. Stop the old Electron CoS instance completely before using the normal browser bridge ports or connecting the same tunnel. Do **not** operate two independent app processes against the same connector or browser profile. During development, keep a separate test profile and set `CLF_BRIDGE_PORTS=0` for an ephemeral test port.
2. Run `node out/headless/main.cjs serve --show-url` in your own private terminal. The process prints its PID, loopback bridge port, key-file location and Core connection state. When connected, the optional private MCP URL is shown; add the Core custom MCP app in ChatGPT using that URL. Do not copy the URL to a public issue or log. In manual mode use your authorized tunnel's public endpoint rather than the printed loopback address.
3. Open Firefox/LibreWolf's `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `release/firefox-node/<stamp>/manifest.json`. Disable/remove an older CoS companion first, so only one recorder controls the browser. The Node fork's Gecko ID is distinct and has no upstream update URL. Temporary add-ons are removed when the browser restarts; a persistently distributed add-on must be appropriately signed. Do not disable browser security globally.
4. Sign in to your own ChatGPT account. In an existing recorded conversation, open the companion gear, then Workspace or Permissions. Open the local folder permissions link in the account settings panel and select the local `browser-workspace.key` from the daemon profile when prompted. This key is generated locally and must never be pasted into a chat. The first message in a new chat, native attachments and explicit app mentions still use normal ChatGPT Send.
5. Open `https://chatgpt.com/settings/account` (or gear → Permissions) and use the extension-owned Chat On Steroids settings panel to configure worker limits, default models/reasoning, recovery, worktrees, archives, automatic continuation, planner and Goal/Loop backends. Headless always enables waiting for sub-agents and waking the prime on completion, including imported profiles with those old opt-ins disabled. Folder grants and revocations remain in a separate, top-level extension-origin tab; no local paths or workspace key are exposed to the ChatGPT document. The status shows whether Core is connected. New CoS chats and workers reuse one dedicated workspace window in the existing signed-in Firefox/LibreWolf profile. The companion retains ownership through native route transitions and places tabs even when its wake socket is suspended. Only a cold browser launch needs the OS opener. The workspace stays paintable without requesting focus, since Gecko can stall rendering in a minimized window. Fresh worker openings serialize only until the initial Send is proven (native assistant response tied to the clicked user message, exact live request correlation, or the existing user-message receipt), not until the worker finishes. The durable receipt makes a later ACK idempotent. Waiting for the window has a separate bounded 15-minute queue budget, and each actual opening gets its own redemption/bootstrap deadline. A failed or expired opening advances the queue without replaying an uncertain Send.

### Delegated task lifecycle

A prime's native ChatGPT response can end while its workers are still running. In Headless this is a logical wait, not completion of the delegated task: the broker keeps the open prime tab protected from automatic pruning, Goal/Loop waits, and Telegram status can show `Waiting for workers`. When the last slot-holding worker settles, the broker's committed completion/failure reports cause one coalesced browser-only notice in that exact idle prime chat. The prime collects the reports via `agents action=status` and continues the existing task. Sleeping reusable workers do not hold the wait; a failed worker is an outcome to address, not a successful result. No busy polling or uninterrupted provider generation is required. Explicit user Stop, blocked/superseded conversations, deliberate tab closure, and ambiguous browser sends retain their existing safety fences; the daemon does not reopen a deliberately closed prime or replay an uncertain send.

After first setup, the everyday command is simply:

```sh
node out/headless/main.cjs serve
```

This is a foreground process suitable for a terminal, service manager or user session. Stop it with Ctrl+C or SIGTERM, allowing its existing requests, processes and state to drain. To approve a folder from the CLI while stopped, use `node out/headless/main.cjs approve /path/to/folder`. The profile lock prevents configuration edits from a second process. If a hard kill leaves `daemon.lock`, verify the recorded PID no longer belongs to a running daemon before removing that file. Do not remove a live lock.

### Optional systemd user service

After you have paired the browser and registered the connector URL, stop the foreground daemon. Create `~/.config/systemd/user/chat-on-steroids-node.service`:

```ini
[Unit]
Description=Chat On Steroids standalone Node daemon
After=graphical-session.target

[Service]
Type=simple
WorkingDirectory=/absolute/path/to/chat-on-steroids
ExecStart=/absolute/path/to/node /absolute/path/to/chat-on-steroids/out/headless/main.cjs serve
Restart=on-failure
RestartSec=10
TimeoutStopSec=90
UMask=0077

[Install]
WantedBy=graphical-session.target
```

Replace the paths with your own (use `command -v node` to find Node). The user session must already have access to the unlocked Secret Service. Run `systemctl --user daemon-reload` and `systemctl --user start chat-on-steroids-node`. Enable at login only if your desktop starts the graphical session target and the keyring is available. Do not put `--show-url` in the unit because journald retains stdout.

### GNU Guix System / user Shepherd (Guix Home)

On Guix, use the existing **user** Shepherd rather than systemd, OpenRC or the
root Shepherd. Tested with Shepherd 1.0.9 and Node 26.12.1. The Guix Home
`home-dbus-service-type` supplies the user session bus; Secret Service must be
available and unlocked in the same graphical session. Use `libsecret` for
`secret-tool` (it can be added to your Guix Home packages later). No FHS
`/usr/bin/node` or hard-coded Guix store version is required.

Finish the offline migration or initialize a **separate Node profile first**.
Stop the desktop CoS and its bot poller normally. Run the initial foreground
daemon with `serve --show-url` only in a private terminal if you need to
register the connector, pair the companion, and stop it gracefully before
handing ownership to Shepherd. Never use `--show-url` in a supervised service.

From your graphical session, with the keyring unlocked, run:

```bash
cd ~/projects/tools/chat-on-steroids-headless-integration # or your Headless checkout
PROFILE="${XDG_CONFIG_HOME:-$HOME/.config}/chat-on-steroids-node"
SERVICE="${XDG_CONFIG_HOME:-$HOME/.config}/shepherd/chat-on-steroids-node.scm"

# Verify this is the user Shepherd, not root's manager.
herd status dbus
test -f "$PROFILE/cos-node-profile-v1" || exit 1
node scripts/headless-openrc-guard.mjs || exit 1
mkdir -p "$(dirname "$SERVICE")"
umask 077
# guix shell supplies secret-tool without installing or reconfiguring anything.
TMP=$(mktemp "$(dirname "$SERVICE")/.cos-service.XXXXXXXX")
if guix shell libsecret -- node scripts/shepherd/prepare-service.mjs --profile "$PROFILE" >"$TMP"; then
  mv -- "$TMP" "$SERVICE"
else
  rm -f -- "$TMP"
  exit 1
fi
herd load root "$SERVICE"
herd start chat-on-steroids-node
herd status chat-on-steroids-node
```

If the graphical session requires an HTTP proxy for Telegram or the MCP
connection, export its working settings **before generating the service**.
For example (replace the port with your own local proxy):

```bash
export HTTP_PROXY=http://127.0.0.1:10809
export HTTPS_PROXY="$HTTP_PROXY"
export NO_PROXY=localhost,127.0.0.1,::1
export NODE_USE_ENV_PROXY=1
export NODE_USE_SYSTEM_CA=1
```

The generator preserves HTTP(S) proxy settings, enables Node's proxy support,
and adds the loopback bypass so browser/MCP traffic stays local. Conflicting
uppercase/lowercase proxy values and URLs containing credentials are rejected.
Do not place proxy passwords in generated service files. Keep the local proxy
running before starting CoS. Node's environment proxy and system CA options
require a Node version supporting them (tested with 26.12.1).

If `secret-tool` already exists on PATH, use `node scripts/shepherd/prepare-service.mjs`
without `guix shell libsecret --`. Alternatively pass
`--secret-tool /absolute/path/to/secret-tool` if you have a known Guix store
executable. To keep the dependency across garbage collections and upgrades,
include libsecret in the Guix Home profile and regenerate the service after
Node/Guix updates. The generated service captures only the needed session
environment, uses absolute executables and profile paths, requires the user
`dbus` service, and does not inherit test port overrides or arbitrary
credential environment variables. It intentionally does not auto-respawn
on failure (for example a locked keyring or a competing desktop instance).
Inspect the private log instead of allowing an endless restart loop.

```bash
herd status chat-on-steroids-node
tail -n 40 "$PROFILE/shepherd.log"
# Once work is idle:
herd stop chat-on-steroids-node
herd start chat-on-steroids-node
```

The service is registered for the current Shepherd session; it does not
modify Guix Home declarations or automatically start at the next login.
After a new graphical login, regenerate/load the service with the current
D-Bus/display environment and start it once the keyring is unlocked.
Do not place it in the system/root service set. A future declarative
Guix Home integration should retain this separation and avoid starting
before the user's keyring is available. If desired, remove the stopped
service with `herd unload root chat-on-steroids-node` (do not unload all services).

The isolated native Shepherd smoke is available as
`guix shell libsecret -- node scripts/shepherd/smoke.mjs` after building
Headless. It starts a separate test Shepherd socket and a disposable
bridge-only Node profile, then checks real start/stop/restart and lock
release. It does not start the production service, a Telegram poller,
an external tunnel, or touch the working profile.

### Optional OpenRC user service (Gentoo)

The included user service starts the standalone Node daemon, not Electron. After building and initializing the profile, install it with:

```sh
install -Dm755 scripts/openrc/chat-on-steroids-node \
  "${XDG_CONFIG_HOME:-$HOME/.config}/rc/init.d/chat-on-steroids-node"
node out/headless/main.cjs check
```

By default the service uses `$HOME/Projects/chat-on-steroids`, `/usr/bin/node` and the normal Node profile. Override `cos_checkout`, `cos_node` or `cos_profile` in your user OpenRC `conf.d/chat-on-steroids-node` file if needed.

OpenRC filters environment variables. If your desktop session uses D-Bus for Secret Service, allow the following variables in your **user** `~/.config/rc/rc.conf` (merge with an existing allowlist instead of replacing it):

```sh
rc_env_allow="DBUS_SESSION_BUS_ADDRESS DISPLAY WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE XAUTHORITY"
```

Quit the old desktop CoS completely and start the new service from the graphical session:

```sh
rc-service --user chat-on-steroids-node start
rc-service --user chat-on-steroids-node status
rc-service --user chat-on-steroids-node stop
```

The service refuses to start while a desktop CoS process or a normal companion bridge port is active. Its logs are in the private Node profile (`service.log` and `service.err`); connector URLs and keys are not printed by the service. Start it manually after your session bus and keyring are available. Only add it to an automatic runlevel with `rc-update --user add chat-on-steroids-node default` if that runlevel actually starts after the graphical session and Secret Service are ready. PAM-started user OpenRC may start before D-Bus; a desktop-session autostart of the rc-service command is preferable on such systems.

For a Goal provider key, the same private stdin-based setup described above supports `key --provider openrouter` or `key --provider custom` in addition to the default OpenAI key.

## Telegram mobile workspace (optional)

The Node daemon uses the same Telegram backend as the desktop app: chat list, native topics, messages, model selection, Goal/Loop and worker controls, recorded answers and attachments. A bot is not configured by default. Use your own bot from @BotFather and its private chat. Stop the service from your **local terminal** before pairing; the profile lock prevents concurrent polling. A bot token must not be shared with ChatGPT or committed to Git.

```bash
rc-service --user chat-on-steroids-node stop
cd ~/Projects/chat-on-steroids
read -rs -p 'Telegram bot token: ' COS_BOT
printf '\n'
printf '%s' "$COS_BOT" | node out/headless/main.cjs telegram-link --allow-control --include-details --notifications
unset COS_BOT
rc-service --user chat-on-steroids-node start
```

While the link command runs, send the displayed one-time `/start CODE` to the bot in Telegram. The token is stored in the Node profile's encrypted credential store and the linked account is saved locally. `--allow-control` explicitly permits messages and control from the linked account; `--include-details` permits sharing recorded chat titles/content with Telegram; `--notifications` enables phone notifications without ntfy. Omit any opt-in you do not want on a new profile. Existing choices are retained when relinking unless the corresponding opt-in is supplied. The daemon does not measure OS idle time; the upstream notification policy treats unknown idle state as not known to be active. To revoke access or change settings, stop the service and run `telegram-unlink` (or edit `ui.phonePush` in the private config while stopped). `telegram-status` checks the stored link without polling. Never run two instances using the same bot token.

Enable Topics for your bot in @BotFather, then send `/topics` in General (or `/topics all` to synchronize all eligible chats). Use `/topics off` to stop synchronization. See [Telegram mobile validation](telegram-mobile-validation.md) for the upstream manual checks. The code and automated tests do not establish that a real Telegram account has been linked or that live mobile interaction has passed.

## External orchestration

For the native Codex STDIO MCP server, JSON CLI, and explicit local Control API setup, see [COS Orchestrator](orchestrator.md). Codex can delegate directly in an approved local folder without project registration. The headless daemon can optionally register an already-approved local project with `project-add PATH` and configure the local API with `control-api off|read-only|allow-actions` while stopped.

## Scope and compatibility

The daemon retains browser-based Workspace, Core files and shell, MCP, queues, planner, worker orchestration, wake-prime, durable state, skills, plugin runtime and optional local control API. The account settings panel handles operational agent/worker preferences; the separate private extension tab handles folder grants. Goal offers two explicit starts in an existing chat: Start automatically from chat history, or Add specific goal. Selecting Goal alone waits for the choice. History start uses the latest idle native assistant answer, preferring its matching canonical recorded final. If the recorder missed that answer, the explicit click captures the visible answer and its question as a separate Goal source, without inventing transcript events. No history reply is started while the page is generating. A rendered-only selection is bound to the current document and is rechecked before delivery; after a reload or changed answer, select history again. Saving a specific goal sends the user’s own objective as its first question. The native Send authorizes the exact draft before the companion's own Core mention edit; only a proven receipt releases the start fence. For a named chat the daemon durably binds the exact native Send receipt to that objective revision, and only its recorded turn and later turns may drive automatic Goal continuation; an unconfirmed Send or a stale receipt cannot start Goal. Loop keeps its existing helper-driven start. The Node daemon sends desktop notifications for completed chats through `notify-send` when it runs with a desktop D-Bus session and `ui.turnNotifications` is enabled. Install `notify-send` if you want desktop notifications. Native Desktop input, the embedded CoS browser, tray/window UI, sounds, pets, Electron settings/updater and OS sleep-prevention integrations are not provided by the Node daemon. It refuses to enable native Linux Desktop or the embedded CoS browser rather than automatically approving native input. Advanced settings not exposed by the private browser panel can be edited in the Node profile's `config.json` while stopped; do not copy credentials or an entire old profile into it.

The initial implementation targets Linux and is not a validated Windows or macOS build. The previous [Electron background mode](background-electron.md) remains available as a fallback. Only one should run with the normal browser/tunnel at a time.

## Verification

```sh
npm run typecheck
npm run headless:build
npm run headless:extension
npm run headless:smoke
npx vitest run test/headless.test.ts
```

The opt-in smoke creates and deletes a unique temporary profile and Secret Service item, uses OS-assigned loopback ports, and tests actual MCP file read/command execution, pairing, private browser permissions/settings, encrypted credential persistence and clean restart/shutdown. It never uses an external tunnel, opens a ChatGPT conversation or reads a production profile. A live ChatGPT account/tunnel and clean browser installation still need testing on the receiving computer.

## По-русски: переход на версию без Electron

1. Клонируй ветку `headless`, установи зависимости с `ELECTRON_SKIP_BINARY_DOWNLOAD=1`, собери Node-сервер и отдельное расширение командами выше. Установи `secret-tool` и проверь, что хранилище ключей Linux разблокировано.
2. Создай отдельный профиль командой `node out/headless/main.cjs init --tunnel-id СВОЙ_ID --folder СВОЯ_ПАПКА --keep-urls`. Введи собственный ограниченный API-ключ через stdin, как показано выше. Старый профиль Electron не перезаписывается.
3. Останови старое приложение через трей и запусти `node out/headless/main.cjs serve --show-url`. Подключи собственный Core MCP к ChatGPT. В обычной работе убери `--show-url`, чтобы не выводить секретный URL.
4. Установи `release/firefox-node/<stamp>/manifest.json` через `about:debugging` в Firefox/LibreWolf. Отключи старое расширение. При запросе в Workspace/Permissions выбери новый локальный файл `browser-workspace.key`. В Permissions выставь нужное число воркеров (в исходной конфигурации было 5), wake-prime и другие настройки.
5. Теперь работает только обычный браузер и самостоятельный Node-процесс. AppImage и Electron не требуются. Для запуска можно использовать пользовательский OpenRC- или systemd-сервис выше. Для Telegram см. раздел Telegram mobile workspace: токен вводится в своём терминале, а не в чат.

Токены, cookies, переписка, старый `secrets.bin` и приватные данные не входят в форк. Каждый пользователь сам авторизуется и выдаёт разрешения. Headless не увеличивает доступные лимиты аккаунта и не отменяет правила провайдера.

## Offline migration from the desktop fork (R3)

Do not run these commands against an active desktop profile. Finish/cancel pending work and scheduled tasks that must not resume, stop the desktop normally, and make a private backup. Do not copy the whole profile or reuse its credential file. The importer refuses a competing desktop/normal bridge, existing destination, malformed settings, foreign linked Telegram topic ledger and symlinks in imported data. Run from the built Headless checkout in your own terminal:

```bash
OLD=/absolute/path/to/stopped/desktop/userData
NEW="${XDG_CONFIG_HOME:-$HOME/.config}/chat-on-steroids-node"
node out/headless/main.cjs --profile "$NEW" import-desktop "$OLD"
node out/headless/main.cjs --profile "$NEW" activate-import
```

The destination must not exist; its parent must exist. Import copies the session journal, canonical message shards, overflow/assets, input attachments and an explicit allowlist of state ledgers, including project/model settings, outbox, broker, continuation, Telegram link/topic/paused state and delivery receipts. It validates configuration and changes only the embedded browser selection (if present) to Firefox and disables native Linux Desktop input. The private migration receipt records SHA-256 and lengths of every copied file, and config hashes; activation checks the files again. The import does not modify the source. It is not a general profile clone: plugin installation state, keychain entries, bridge/connector credentials, control API bearer keys, browser cookies, native/UI caches and other non-allowlisted state are not copied. Reinstall/reapprove excluded integrations explicitly. Review preserved schedules, automation, queued commands, grants and tunnel settings before serving.

After activation, re-enter the required API/provider credentials privately with the existing `key` command, specifying the new profile. For an existing linked Telegram bot, use the **original** token privately (do not use ordinary `telegram-link`; it creates a new link identity and invalidates the old topic scope):

```bash
read -rs -p 'Original Telegram bot token: ' COS_BOT
printf '\n'
printf '%s' "$COS_BOT" | node out/headless/main.cjs --profile "$NEW" telegram-import-token
unset COS_BOT
node out/headless/main.cjs --profile "$NEW" check
```

This checks only Telegram `getMe`, the token bot ID and the retained username. Older saved links contain a username, not an immutable bot ID; use the actual original bot token, and stop if its username changed. It does not poll, consume updates, recreate topics or change the original link/linkedAt/cursors. An imported link without a saved token blocks normal daemon startup. Other credentials (for example ntfy, plugins and provider keys) need their own supported private setup; don't enable destinations whose required credentials haven't been restored.

Build/stage the companion with `npm run headless:build` and `npm run headless:extension` before cutover. The latter prints the immutable manifest path chosen by the **built daemon**, not by the current source checkout. `node out/headless/main.cjs companion-build` verifies the canonical payload and shows the expected stamp. Disable the desktop companion before loading the Node companion; never keep both recorders running. Then start the daemon with the new profile in your terminal, register the newly printed private connector URL if needed, and confirm the exact matching companion connected. See [Telegram mobile validation](telegram-mobile-validation.md) for the actual phone acceptance. A startup smoke test or mock Bot API is not evidence that the real bot works.

Keep the offline backup and old desktop profile. Until the new service has admitted work, stopping it and switching back is straightforward. After real Telegram delivery or new local work, the profiles have diverged: an old receipt ledger can cause repeat sends or lose newer work. Do not simply start the stale desktop profile with the same bot. Reconcile histories and delivery receipts or leave Telegram disabled before a rollback. No reverse merge is implemented.

### Isolated account-settings browser check

After `npm run headless:build` and `npm run headless:extension`, run `node scripts/verify-gecko-account-settings.mjs` (Linux, LibreWolf and an unlocked Secret Service). This opens one disposable Gecko profile with a synthetic ChatGPT account route, a separate Node profile, a temporary keyring entry and an ephemeral bridge port. It verifies the real iframe, the private permissions tab, a trusted settings Save, durable config and reload, the refusal of embedded folder grants, and SPA navigation. The fixture seeds only its own local workspace key because Gecko BiDi does not support privileged file-picker automation. It does not use or modify a signed-in profile or prove the live ChatGPT settings DOM.

Compact & Resume prefers authenticated Gecko maintenance for successor placement, including when the source document disappears. Once a placement is collected it is not duplicated through the OS opener. Automatic unredeemed workspace openings have a two-minute budget; a pre-Send failure retains the same saved brief for bounded recovery, with the next pickup eligible after 30 seconds. Automatic recovery respects the shared provider pause. Explicit Cancel suppresses automatic refiling for the same native question; manual compaction remains available. A known committed marker remains a read-only acknowledgement after terminal journal retention.
