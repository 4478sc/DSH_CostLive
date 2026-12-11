# Installing DSH_CostLive

This document covers the four supported installation topologies and the four
archives built by CI. In every topology there is **one backend process** and
**one final dataset**; the other machine only opens a browser (or exports a
portable snapshot). Two machines never mean two databases.

If you only want to try the page, run the synthetic demo described in the
"Common first run" section. It never reads your real DSH home.

## Packages

| Archive | Topology | Backend/dataset machine |
|---|---|---|
| `dsh-cost-live-1.2.0-windows-x64.zip` | Windows only | the Windows machine |
| `dsh-cost-live-1.2.0-linux-x64.tar.gz` | Linux only | the Linux machine |
| `dsh-cost-live-1.2.0-mode3-windows-host-linux-vm.tar.gz` | Windows host + Linux VM | the Windows host |
| `dsh-cost-live-1.2.0-mode4-linux-host-windows-vm.tar.gz` | Windows host + Linux VM | the Linux VM |

The two cross-platform archives contain `windows/` and `linux/` folders; use
the folder that matches each machine. The Windows folder is the same payload
as the Windows-only archive (without its own `START-HERE`), and the Linux
folder is the same payload as the Linux-only archive.

The archives contain source code, launchers, configuration examples and these
guides. They do **not** contain Node.js, session logs, credentials, billing
settings, generated reports or a `.git` directory.

## Before you start

- **Node.js 22.15 or newer** on every machine that runs Node. This is the
  runtime, not a package dependency: it is not bundled. Check with
  `node --version`.
- A current browser on the machine where you want to read the dashboard.
- For cross-machine access: an **OpenSSH client** on the client machine, and
  an **OpenSSH server** on the machine that runs the backend. Both are
  prerequisites; the installers neither install nor enable them.
- An archive tool: Explorer or `Expand-Archive` for `.zip`; `tar` (built into
  Windows 10/11 and Linux) for `.tar.gz`.
- No administrator rights for the dashboard itself. Administrator rights are
  only needed if *you* decide to enable an SSH server or change a firewall.

The dashboard reads `sessions/` and `storages/session_projcache/` from the DSH
home. It does not write there. The default home is `%USERPROFILE%\.dsh` on
Windows and `~/.dsh` on Linux; `DSH_HOME` overrides it, and `--home` overrides
both. The precise home is printed at startup and returned by `/api/health`.

## Which mode should I use?

- **Mode 1** - you have one Windows machine and no VM.
- **Mode 2** - you have one Linux machine and no VM.
- **Mode 3** - Windows is the machine that stays on, owns the data and should
  run the backend; the Linux VM occasionally contributes logs.
- **Mode 4** - the Linux VM is the machine that stays on, owns the data and
  should run the backend; Windows contributes logs (automatically if you
  already run the repository's split-deployment push loop, otherwise manually).

"Open the page from both machines" is always the same pattern: keep the
backend on loopback and run an SSH local forward on the client. Do not expose
the dashboard port to the network: it has no login, and its settings API is
deliberately loopback-only.

## Common first run and health check

Windows (any package):

```bat
start-live.cmd
```

Linux (any package):

```sh
./start-live.sh
```

Both print the address, usually `http://127.0.0.1:4173/`. If 4173 is busy the
server tries the next port; always use the printed port. Press `Ctrl+C` in
that window to stop it. No service is registered, so nothing restarts after a
reboot unless you start it again.

Check liveness from another terminal:

```sh
curl http://127.0.0.1:4173/api/health
```

A healthy response has `"ok": true`. The same endpoint reports the data home,
the scan count and the last error.

Synthetic data first (writes only a disposable `demo-home` folder):

```sh
node tools/make-demo-home.mjs demo-home
./start-live.sh --home demo-home
```

```bat
node tools\make-demo-home.mjs demo-home
start-live.cmd --home demo-home
```

## Mode 1 - Windows only

1. Extract the zip to any folder. Spaces in the folder name are supported;
   nothing is installed under `Program Files` and no registry key is written.
2. Double-click `start-live.cmd`, or run it from a terminal to see the log.
3. Open the printed address. Data comes from `%USERPROFILE%\.dsh` (or
   `%DSH_HOME%`), read-only.
4. `Ctrl+C` to stop.

The dashboard may merge more than one home when you pass `--source`; for this
mode the default single home is what you want.

## Mode 2 - Linux only

1. `tar -xzf dsh-cost-live-1.2.0-linux-x64.tar.gz`
2. `cd dsh-cost-live-1.2.0-linux-x64 && ./start-live.sh`
   If the executable bit was lost during transfer, use `sh start-live.sh`.
3. Open the printed address. Data comes from `~/.dsh` (or `$DSH_HOME`),
   read-only.
4. `Ctrl+C` to stop.

On a headless server add `--no-open`, then either use `curl` or forward the
port to your desktop with `./tunnel-to-backend.sh <user>@<server>`.

## Mode 3 - Windows host + Linux VM, backend on Windows

### Topology and data ownership

```text
Windows host                                   Linux VM
one backend, final dataset %USERPROFILE%\.dsh  no backend, no dataset copy
browser: 127.0.0.1:4173                        browser: 127.0.0.1:4173 via SSH forward
        ^                                              |
        +---------- SSH local forward -----------------+
```

Windows is the only backend and the only final dataset. The VM never starts a
second dashboard. VM session logs reach Windows **manually** with a portable
snapshot; this build does not implement a realtime VM-to-Windows push.

### Windows host

1. Extract `windows/` anywhere, double-click `start-live.cmd`.
2. Leave the bind address at its default, `127.0.0.1`.
3. Keep the window open. The address and home are printed at startup.

### Linux VM

1. Extract `linux/` and install Node.js 22.15+ and the OpenSSH client.
2. Create the forward (replace the placeholders):

   ```sh
   ./tunnel-to-backend.sh <windows-user>@<windows-host>
   ```

   This is the same as:

   ```sh
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4173:127.0.0.1:4173 <windows-user>@<windows-host>
   ```

3. Open `http://127.0.0.1:4173/` in the VM browser. Keep the tunnel window
   open; close it or press `Ctrl+C` to stop forwarding.

If the backend printed a port other than 4173, pass it as the third argument:
`./tunnel-to-backend.sh <windows-user>@<windows-host> 4173 <backend-port>`.

#### SSH server on Windows (administrator, manual)

The SSH server must run on Windows because Windows runs the backend. This is
an operating-system feature, not something the package enables:

- Settings > System > Optional features > Add a feature > **OpenSSH Server**,
  or in an elevated PowerShell:
  `Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`.
- Start it for this session with `Start-Service sshd`. Making it start at boot
  (`Set-Service -Name sshd -StartupType Automatic`) is a separate administrator
  decision. The package does neither.
- The feature creates its own inbound firewall rule for TCP 22. Review or
  restrict it to your private network/VPN; do not expose SSH to the internet.
- Add the VM's public key to
  `C:\Users\<windows-user>\.ssh\authorized_keys` and keep that file private.
  Password authentication is possible but key authentication is the safer
  default.

If policy forbids an SSH server on Windows, the fallback is to bind the
dashboard to a private LAN address with `--host <windows-lan-ip>` and let the
VM open `http://<windows-lan-ip>:4173/` directly. That exposes an
unauthenticated page and a loopback-only settings API to the LAN, so only do it
on a trusted network and open the firewall manually for that port and source.
The package never changes the firewall.

### Collecting VM sessions (manual, not live)

Run this **on the VM**:

```sh
./export-snapshot.sh --home ~/.dsh --out vm.dshsnap
```

Copy `vm.dshsnap` to Windows over the same SSH connection or a trusted local
medium. On Windows, in the extracted Windows folder:

```bat
import-snapshot.cmd --in vm.dshsnap --home .\vm-mirror
start-live.cmd --source local=~/.dsh --source vm=.\vm-mirror
```

The importer verifies every SHA-256, refuses absolute paths, `..` segments,
backslashes and symlinks, keeps a newer local file instead of overwriting it,
never deletes anything, and records the archive hash so importing the same file
twice is a no-op. Use `--dry-run` to inspect first.

Only import the VM's home. The dashboard merges sources by path and does not
deduplicate session ids, so importing the Windows home into the mirror (or
adding the same home twice) would count it twice. Snapshots contain session
metadata (including working-directory names): keep them private, transfer them
over SSH, and delete them after import. There is no realtime reverse push; the
page shows VM data only after the next import and refresh.

## Mode 4 - Windows host + Linux VM, backend on the Linux VM

### Topology and data ownership

```text
Linux VM                                       Windows host
one backend, final dataset ~/.dsh              no backend, no dataset copy
browser: 127.0.0.1:4173                         browser: 127.0.0.1:4173 via SSH forward
        ^                                              |
        +---------- SSH local forward -----------------+
```

The VM is the only backend and the only final dataset. Windows never starts a
second dashboard. Windows logs reach the VM manually with a snapshot; if you
already run the repository's split-deployment push loop, that automatic path
keeps working, but this archive does not install it.

### Linux VM

1. Extract `linux/`, run `./start-live.sh`. Keep the default loopback bind.
2. Confirm `curl http://127.0.0.1:4173/api/health` returns `"ok": true`.
3. Open `http://127.0.0.1:4173/` locally if the VM has a browser.

The VM's SSH server must be installed and running (`sudo apt install
openssh-server` on Ubuntu). That is a normal administrator step; the package
does not install or enable it.

### Windows host

1. Extract `windows/` and install Node.js 22.15+ and the OpenSSH client.
2. Open the forward (replace the placeholders):

   ```bat
   tunnel-to-backend.cmd <vm-user>@<vm-host>
   ```

   Equivalent command:

   ```bat
   ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4173:127.0.0.1:4173 <vm-user>@<vm-host>
   ```

3. Open `http://127.0.0.1:4173/` in the Windows browser.

If the VM backend uses a different port, pass it:
`tunnel-to-backend.cmd <vm-user>@<vm-host> 4173 <backend-port>`.

The repository also contains `tools/vm-dashboard.ps1`, a windowless
supervisor that combines this forward with an existing, deployment-specific
host-to-VM push loop. It requires `config/vm-dashboard.local.json` and a push
loop outside this package, so treat it as an optional existing setup, not a
turnkey installer.

### Collecting Windows sessions (manual)

On Windows:

```bat
export-snapshot.cmd --home %USERPROFILE%\.dsh --out host.dshsnap
```

Copy the file to the VM and import it there:

```sh
./import-snapshot.sh --in host.dshsnap --home ~/dsh-host-mirror
./start-live.sh --source local=~/.dsh --source host=~/dsh-host-mirror
```

The same safety rules apply: import only the Windows home, never the VM's own
home, and never add the same home twice. The snapshot is sensitive and can be
deleted after import.

### Automatic split deployment (optional)

`README.md` describes a 20-second SSH push from the Windows host to a
long-running VM, with the VM running the dashboard. That layout is configured
by the deployment itself (push loop, credentials file for OpenCode, optional
cron/watchdog). It is **not** installed by these archives. If it is already
running, the package's tunnel and browser steps still apply; if it is not
running, use the manual snapshot path above and do not describe data as live.

## Data ownership and avoiding double counting

- Decide once which machine owns the final dataset; only that machine runs
  `bin/dsh-cost-live.mjs`.
- The other machine's data is a **copy** in a mirror directory. It is not a
  second database and it has no independent billing state.
- A source list merges by directory. Session ids are not deduplicated across
  sources. Never list a home and a copy of that same home, and never import a
  machine's own home into its mirror.
- A snapshot import is idempotent by path and archive hash; re-importing the
  same file adds nothing.
- The OpenCode official-usage archive is separate from DSH logs. If it exists
  only on one machine, that machine's backend is the one that can apply it;
  copying it is a manual step and is not required for the dashboard to work.

## Security defaults

- The server binds to `127.0.0.1` unless you pass `--host`.
- There is no login. Browser writes to `/api/billing` are accepted only from
  loopback, with a same-origin JSON check.
- Cross-machine access uses an SSH local forward, so the dashboard port stays
  closed on both machines.
- The package never opens a firewall port, installs a service, creates a
  scheduled task, changes `PATH`, or elevates itself.
- If you choose `--host 0.0.0.0` or a LAN address, that is an explicit,
  operator-managed exception. Restrict it with the OS firewall and a trusted
  network; do not expose it to the internet.
- Credentials for the optional OpenCode sync are read from the environment or
  `~/.dsh/.credentials.yaml` at runtime; they are never packaged.

## Paths, spaces and non-administrator accounts

- Windows launchers use `%~dp0` and `cd /d`; Linux launchers resolve their own
  directory with `CDPATH= cd -- "$(dirname -- "$0")"`. Both work when the
  package sits under a path with spaces.
- Quote paths in your own commands, especially `--home`, `--out` and
  `--sources`.
- Everything works from a normal user account. The only privileged actions in
  this document are explicitly marked administrator steps (installing/enabling
  an SSH server, changing a firewall) and are never performed by the package.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `http://127.0.0.1:4173` does not connect | Is the server window still open? Read the printed address: if 4173 was busy it uses another port. Run `curl http://127.0.0.1:<port>/api/health`. |
| Health works locally, client cannot connect | Is the tunnel running? `ssh -v` shows the forward. Are both ports the same as the backend's real port? |
| `ssh: connect to host ... port 22: Connection refused` | The SSH server is not running on the backend machine, or you used the wrong host. On Windows, check the OpenSSH Server feature and `Get-Service sshd`. |
| `bind: Address already in use` | Another process owns the port. Stop it, or pass `--port`; then use that port in the tunnel's third argument. |
| Page opens but shows "data source unavailable" | The configured home does not exist on that machine. Check `/api/health` for `home` and `lastError`. |
| Numbers differ from DSH itself | The dashboard prices local logs; official OpenCode usage is an optional overlay. A mirror that is not re-imported is stale by design. |
| Node error about `zstd` or unknown option | Node is older than 22.15. Run `node --version` and install a current release. |
| PowerShell says scripts are disabled | The provided launchers call Node directly. For the optional sync scripts, use the documented `-ExecutionPolicy Bypass` per invocation; do not change the machine policy just for this tool. |
| VM browser shows its own dashboard or nothing | Without the tunnel, `127.0.0.1` on the VM is the VM itself. Start the forward first. |

Logs go to the terminal that runs the server. For a file, redirect stdout and
stderr when you start it; the package does not create log files by itself.

## Upgrade

1. Stop the dashboard and any tunnel (`Ctrl+C`).
2. Extract the new archive into a new folder. Keep the old folder until the new
   one works.
3. Copy only your local settings and mirrors if you use them:
   `config/*.local.*`, a mirror directory such as `vm-mirror`, and pending
   snapshots. The DSH home itself is never inside the package.
4. Start the new launcher and check `/api/health`.
5. Delete the old folder when satisfied. No data migration is required; the
   dashboard reads the DSH home in place.

## Uninstall

1. Stop the server and tunnel.
2. Delete the extracted folder.
3. Optionally delete mirror directories and `.dshsnap` files you created.
4. The DSH home (`~/.dsh` / `%USERPROFILE%\.dsh`) is untouched by design; remove
   it only if you want to remove DSH data itself.

If you enabled an SSH server or a firewall rule yourself, reverse that
separately with the operating system's tools; the package never created them.

## Building the packages and getting the CI artifacts

From a checkout with Node.js 22.15+:

```sh
npm test
npm run check:readme
npm run check:i18n
node tools/build-packages.mjs --all
```

Archives are written to `dist/`. The builder uses an allowlist, normalises
`.cmd` to CRLF and `.sh` to LF, refuses denied paths, and scans staged text
for tokens, private keys and real local paths. It never copies session data.

CI workflow `.github/workflows/packages.yml` builds the same four archives on
Ubuntu and uploads them as four artifacts
(`dsh-cost-live-windows-x64`, `dsh-cost-live-linux-x64`,
`dsh-cost-live-mode3-windows-host-linux-vm`,
`dsh-cost-live-mode4-linux-host-windows-vm`). Windows and Linux verification
jobs download them, unpack into paths with spaces, run the native launchers,
run the snapshot round-trip and perform a bounded loopback smoke test with
synthetic data. Download artifacts from the workflow run's **Artifacts**
section. Nothing is published as a GitHub release by this workflow.

## Verification status

The package builder, launchers, snapshot tools and loopback smoke test run in
CI on native Windows and Linux runners. SSH forwarding and a real VM-to-host or
host-to-VM end-to-end run require two machines and credentials, so they are
**not** covered by CI and were not executed when this package was prepared.
Treat the tunnel commands as documented, tested-at-the-argument-level
operations, and verify them in your own environment.

## License

MIT. See `LICENSE`.
