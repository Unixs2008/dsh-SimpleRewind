# Contributing

Thanks for helping improve SimpleRewind! Issues and pull requests are welcome.

## Development setup

- Node.js 24+ (no build step; the Host half is plain ESM, the browser half is a hand-written module loaded through `__ModuleLoader__`).
- No runtime dependencies; tests use `node:test`-less plain scripts with only Node built-ins.

```bash
node test/logic.test.mjs
node test/integration.test.mjs
node test/client.test.mjs
```

Link your checkout into a test profile:

```bash
dsh plugin --profile desktop add link:/abs/path/to/dsh-SimpleRewind
```

After changing `client.js`, reload the page once (Ctrl+R). After changing Host files, toggle the bundle (or restart DSH) so the Host reloads the module.

## Guidelines

- **Keep it dependency-free.** The plugin is installed into user profiles; adding dependencies increases supply-chain surface. Host code should only use `node:*` built-ins; client code should only `require('react')` / `require('react-dom')` from the shared module table.
- **Keep both DSH lines working.** `0.2.x` uses `session.events` and the shadow `conversation.chat.node` renderer; `0.3.x` uses `readEvents()` and `conversation.chat.user-actions`. When touching either path, run `test/client.test.mjs` (covers both plus the transition) and keep `engines.dsh` honest.
- **Never claim untested compatibility.** If you extend `engines.dsh`, note in the PR which DSH version you actually tested.
- **Safety rules are not negotiable.** Drift aborts by default; force-overwrite requires explicit confirmation; backups and sha256 verification stay before any write; never delete user files that are not in the preview.
- **No telemetry and no hidden network calls.** The only network surface is the local `/api/simplerewind/*` endpoints.
- **Tests.** Add or update tests for behaviour changes. All three suites must pass.
- **Docs.** Update README (both languages when user-visible), CHANGELOG ("Unreleased" section) and the relevant `docs/*.md`.

## Pull request checklist

- [ ] `node test/logic.test.mjs`, `test/integration.test.mjs`, `test/client.test.mjs` pass
- [ ] `npm pack --dry-run` lists the expected files
- [ ] CHANGELOG updated
- [ ] No personal paths or credentials in code, docs or tests

## Commit messages

Short imperative subject, optionally scoped (`client:`, `host:`, `docs:`). Example: `host: read session events through readEvents() on DSH 0.3`.
