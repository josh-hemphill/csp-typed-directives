# Maintaining the 1.x line

Keep the unscoped npm package here until a separate migration review.
Do not enable a second publisher. The next major is planned as ESM-only
from the monorepo. Carry the consumer tests forward before that handoff.

## Prepare a candidate

Use Node 24 and the pnpm version in package.json. Run the same tests on Node 22.
Use a reviewed version bump, changelog and updated package expectations.
Preserve both entry points, the directive order and all existing categories.

```sh
pnpm install --frozen-lockfile
pnpm audit
pnpm build
pnpm test
npm pack --ignore-scripts --json > pack.json
archive=$(node -p "require('./pack.json')[0].filename")
sha256sum "$archive"
pnpm run test:packed "$archive"
npm publish "./$archive" --ignore-scripts --tag next --dry-run
```

The consumer suite fetches the integrity-pinned 1.1.10 archive and installs
both packages in temporary projects. It records raw compiler and editor
results and permitted completion additions in `artifacts/`. The original
CommonJS entry point lacks a matching declaration. After recording TS7016,
the suite copies its original declaration verbatim to the missing path in
the temporary baseline only. The candidate must work as shipped.

TypeScript 4.1 exercises template literals, 4.7 adds Node16 and NodeNext,
5.0 adds bundler resolution, and 7 uses the native language server. The
package keeps the historical JS syntax level. For extra runtime checks,
set `SMOKE_NODE` to an absolute Node 12.22.12 or 14.21.3 executable for
a separate packed run. This mode skips editor checks and cannot replace
the full matrix. CI uploads coverage and consumer evidence.

TypeScript 7.1.2 writes `context canceled` and exits with status 1 on the
LSP exit notification, even after a successful shutdown reply. The suite
waits for the process and records that exact outcome only after all editor
requests and shutdown have succeeded. Other nonzero exits fail the run.
The separate compiler invocation must always pass on the candidate.

In 1.2, Vite and picomatch move to supported transitive versions (#20, #25).
Removing the legacy bundler, linter and release stack removes Rollup (#22),
minimatch (#23), flatted (#24), handlebars (#26) and lodash-es (#27).
Verify every path with `pnpm why` and the lockfile before marking any
update superseded. Track legacy global quoting of sandbox, SRI and referrer
tokens separately from the two newly scoped keywords.

## Release after approval

1. Verify green checks and Council scores on the exact PR head before merge.
   Verify the reviewed commit on latest, agree on the version, confirm
   `npm view csp-typed-directives dist-tags versions --json` and record the
   prior latest and next tags. Never overwrite an existing version.
2. Have the owner verify the npm trusted publisher for
   `josh-hemphill/csp-typed-directives`, workflow `release.yml`, environment
   `npm`. Require independent approval and latest-only deployments in that
   GitHub environment. Confirm authorized dist-tag access and rollback access.
   Do not supply an npm token. Stop if any of these checks is missing.
3. After explicit tag and publish approval, tag the approved latest SHA
   with its v-prefixed version. Dispatch Release on latest with that tag.
   Inspect the new run's pack.json, digest, validation results and identity
   before allowing the environment deployment. The job publishes only to next.
4. Save registry integrity, provenance and fresh-consumer results. Verify
   `npm view csp-typed-directives@1.2.0 dist --json` against pack.json and
   verify the attestation refers to this repository and commit. Install
   the exact version in a clean project, run `npm audit signatures`, and
   rerun the packed suite on the downloaded archive after digest comparison.
   Require separate approval before promoting with
   `npm dist-tag add csp-typed-directives@1.2.0 latest`.
5. If verification fails, hold promotion and restore the recorded tags with
   authorized dist-tag access. Remove next if it did not exist previously.
   Restoring a tag cannot protect semver ranges from a published version.
   Coordinate a warning and corrective patch. Retire legacy credentials
   only after successful OIDC verification and owner authorization.
