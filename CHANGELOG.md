# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [SemVer](https://semver.org/).

## [0.1.1] - 2026-12-31

### Changed

- `engines.dsh` widened from `>=0.2.2-rc.5 <0.4.0-0` to `>=0.2.2-rc.5 <0.5.0-0`, so DSH `0.4.0-rc.2` loads the bundle again.
- Checked the DSH `0.4.0-rc.2` upgrade guides (from the last verified `0.3.0-rc.2` line) and the live Host/Client APIs the plugin uses; no surface change was found that requires a code change. Verified on a real `0.4.0-rc.2` install: files and conversation rewind both work.

## [0.1.0] - 2026-12-16

### Added

- Rewind a user message: workspace files return to before that message and the conversation forks back to before it.
- Host recorder: pre-images from `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent`, plus per-turn git records from `workspace/changes` + `ctx.workspaceChanges`.
- Content-addressed (sha256, gzip) blob store under `~/.dsh/dsh-SimpleRewind/`, per-session `journal.jsonl`, retention 7 days / 20 turns / 256 MB.
- Preview panel with modify / restore / delete / conflict lists; conflict default-abort and explicit force-overwrite; backups under `safety/`; intent file + crash recovery; `restore` audit records.
- DSH 0.2.x support: shadow renderer on `conversation.chat.node` (`key=user` / `key=steering`) with copy + rewind icons.
- DSH 0.3.x support: `conversation.chat.user-actions` list entry rendered by the host next to the copy button; `conversation.chat.node` `key=steering` shadow for steering messages; session events read through `readEvents()` with fallbacks.
- `engines.dsh`: `>=0.2.2-rc.5 <0.4.0-0` (covers the 0.2.2-rc.5 and 0.3.0 lines, including 0.3.0 prereleases).
- Offline test suites: `test/logic.test.mjs`, `test/integration.test.mjs`, `test/client.test.mjs`.
- Chinese and English READMEs, user guide, configuration reference, architecture and API docs.

[0.1.0]: https://github.com/Unixs2008/dsh-SimpleRewind/releases/tag/v0.1.0
[0.1.1]: https://github.com/Unixs2008/dsh-SimpleRewind/releases/tag/v0.1.1
