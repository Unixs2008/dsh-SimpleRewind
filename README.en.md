# dsh-simplerewind (SimpleRewind)

English | [中文](README.md)

Undo a user message in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH): **workspace files return to the state before that message, and the conversation forks back to before it**.

No shadow git and no whole-workspace scanning. SimpleRewind reuses DSH's own per-turn change records (`workspace/changes` events + `ctx.workspaceChanges`) and grabs pre-images before file-tool writes via `fs/*-intent`. Content is deduplicated by sha256 and gzip-compressed; by default only **7 days / 20 turns** are kept.

## Compatibility

| DSH | Status | Entry point |
|---|---|---|
| `0.2.2-rc.5` | ✅ Verified on a real install (files + conversation rewind) | Shadow renderer on `conversation.chat.node` / `key=user`, own "copy + ↶" row |
| `0.3.0` (`0.3.0-rc.x` line) | ✅ Verified on a real install (files + conversation rewind) | `conversation.chat.user-actions` list slot; the host renders it next to the copy button |
| `0.4.0-rc.2` | ✅ Verified on a real install (files + conversation rewind) | Same as 0.3.x (`conversation.chat.user-actions` + `key=steering` shadow) |
| Others | Untested | `engines.dsh` range is `>=0.2.2-rc.5 <0.5.0-0` |

No config change is needed when upgrading DSH: the client detects the slot with `ctx.slots.spec('conversation.chat.user-actions')` and picks the matching registration; session events are read as `readEvents()` (0.3.x) → `session.events` (0.2.x) → `snapshotEvents()` → `sessionQuery.readSession()`.

## Install

Requires Node.js 24+ and DSH `>=0.2.2-rc.5 <0.5.0-0`.

```bash
# From npm (after publication)
dsh plugin --profile desktop add dsh-simplerewind

# Or link a local checkout
git clone <this repo> dsh-SimpleRewind
dsh plugin --profile desktop add link:$PWD/dsh-SimpleRewind
```

You can also use "Settings → Plugins → Add plugin" and pick this directory.

> After installing or upgrading, reload the page once (Ctrl+R / ⌘R) if the ↶ icon does not show up. In environments where the client HMR event stream is unavailable, client modules only update on a full reload.

## Usage

1. Hover a message **you sent**:
   - DSH 0.3.x: a **↶ Rewind** icon appears next to the copy button;
   - DSH 0.2.x: "copy / rewind" icons appear under the message.
2. Click ↶ → a preview panel lists the files to modify / restore / delete. If files changed outside the Harness (drift), conflicts are shown and the default is to abort.
3. Click "Rewind":
   - files are restored to the state before the message (current content is backed up under `safety/<id>/`, each file is checked by sha256, failures roll back);
   - the conversation forks back to before the message (cut = the last `turn/end` before it) and the new child session opens automatically;
   - the consumed turn records are removed, an audit `restore` record is written, and the same message cannot be rewound twice.

The original session is kept by default (`archiveOriginal: false`). Rewind only rolls back — it never re-runs, copies or deletes messages.

## What is recorded (and what is not)

| Source | Coverage |
|---|---|
| `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent` pre-images | Files touched by file tools (`write`, `edit`, `apply_patch`, move, delete), including binaries |
| `workspace/changes` + `ctx.workspaceChanges.diff` | Per-turn change list; in a git repository this also includes files changed by shell commands |

- Shell-only edits in a **non-git workspace** are out of scope (same as DSH's own change cards).
- Subagent changes are accounted to the parent session; in a non-git workspace files changed directly by subagents are not recorded.
- Only turns after the plugin is enabled are recorded; turns not yet flushed before a Host restart cannot be backfilled.
- Retention (days / turns / bytes) and consumed records are irreversible: those turns can't be rewound again.
- Single files larger than `maxFileBytes` (8 MB) are not recorded; binary or coarse diffs are treated as conflicts.
- Messages inserted while the agent is running (steering) can also be rewound: the conversation goes back to before the message, and files are rolled back from the turn it belongs to onward.

## Conflicts and safety

- Before rewinding, the latest recorded after-hash of every path is checked against the disk. A mismatch (out-of-band change) **aborts by default** and lists conflicted files and reasons.
- After confirmation you can "overwrite and rewind"; current content is first backed up under `safety/<id>/`.
- An intent file `intents/<id>.json` is written before execution; after a Host crash, recovery re-applies it idempotently; any failure rolls back in reverse order.
- All data stays locally under `~/.dsh/dsh-SimpleRewind/`. **No telemetry, no outbound network**, not tied to any account. Delete that directory to remove everything.

## Configuration

Edit your DSH profile's `cordis.patch.yml` by restating the whole row for `id: simplerewind` and changing `config` (patch replaces a row's config; it does not deep-merge). Or use the plugin card under Settings → Plugins.

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Turn off to stop recording and hide the entry |
| `retentionDays` | `7` | Days to keep change records |
| `retentionTurns` | `20` | Max turns to keep (whichever limit triggers first) |
| `maxFileBytes` | `8388608` | Per-file size cap for recorded content |
| `maxWorkspaceBytes` | `268435456` | Per-workspace content store cap; oldest turns are evicted first |
| `preImage` | `true` | Grab pre-images before file-tool writes/edits/deletes |
| `archiveOriginal` | `false` | Whether to archive the original session after a rewind |

Detailed docs (Chinese) live in [docs/](docs/): [GUIDE.md](docs/GUIDE.md), [CONFIG.md](docs/CONFIG.md), [ARCHITECTURE.md](docs/ARCHITECTURE.md), [API.md](docs/API.md).

## Development

Three offline test suites; none needs a DSH runtime, and each cleans up its temp dirs:

```bash
node test/logic.test.mjs        # hunk inversion, content store, retention, plan and execute
node test/integration.test.mjs  # full chain with a stub ctx + stub workspaceChanges
node test/client.test.mjs       # client module: 0.2.x shadow path / 0.3.x user-actions path
```

## Contributing & License

Issues and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). For security reports, follow [SECURITY.md](SECURITY.md).

[MIT](LICENSE) © SimpleRewind contributors
