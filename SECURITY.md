# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | ✅ |

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Use GitHub's private vulnerability reporting ("Report a vulnerability" under the Security tab) on this repository. Include the DSH version, a minimal reproduction and the affected file(s). We aim to acknowledge within a few days.

## Scope and threat model

SimpleRewind is a local DSH plugin. It runs in the DSH Host process (Node.js) and injects one client module into the DSH Web/Desktop UI.

- **What it writes.** Only the files that DSH itself recorded as changed by the agent, after the user confirms a rewind in the preview panel. Current content is backed up under `safety/<id>/` before overwrite; every file is verified by sha256; a failure rolls back.
- **Data location.** `~/.dsh/dsh-SimpleRewind/` (per-workspace, per-session `journal.jsonl`, content-addressed gzipped blobs). No telemetry, no outbound network connections, no account binding. Delete the directory to remove all data.
- **Network surface.** The Host registers four local `/api/simplerewind/*` POST endpoints (`status`, `preview`, `execute`, `purge`) through DSH's `connection.fetch.register`; the client only talks to those endpoints using the page's own origin. There is no other fetch.
- **Conflict handling.** The default on out-of-band file changes (drift) is to abort and list conflicts. Force-overwrite is explicit and only affects the files listed in the preview.
- **Known limitations that are not vulnerabilities.** Shell-only edits in a non-git workspace are not recorded; turns before the plugin was enabled are not recorded; files above `maxFileBytes` are not recorded and appear as conflicts.

Reports about the DSH platform itself should go to the DSH project; reports about third-party plugins used together with SimpleRewind should go to their authors.
