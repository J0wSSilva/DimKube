# Contributing to DimKube

Thank you for helping. DimKube can change real clusters with your own permissions, so we ask that every change be tested, explained and clear about what it does not cover.

By taking part you agree to follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md), never in an issue or pull request.

## Before you start

- DimKube's documents are written in Brazilian Portuguese. You can write issues and pull requests in English or Portuguese.
- For anything bigger than a small fix, open an issue first so we can agree on the approach before you write code.
- Out of scope on purpose: a team backend, SSH tunnels, Helm management and an AI assistant. Proposals for those will be closed unless the maintainer changes the scope.

## Set up

Follow [Build from a clean checkout](README.md#build-from-a-clean-checkout) in the README. The tool versions are fixed (Node 24 and npm 11 in `package.json`, Rust 1.99.1 in `rust-toolchain.toml`). Use `npm ci` so you get exactly what the lockfiles say. If you add a dependency, explain why in the pull request; its licence must pass `scripts/ci/licenses.mjs`.

The only platform where the code has been run is Windows 11 x64. If you work on Linux or macOS, say so in your pull request; that is useful evidence, and the [compatibility matrix](docs/COMPATIBILIDADE.md) changes only with evidence in the pull request that names the machine and the result.

## Rules we always keep

- **Never commit** a personal kubeconfig, token, certificate, private key, `.env` file or the content of a Secret, and never paste one into an issue. Tests use synthetic data and disposable clusters. Nothing in the tests may talk to a production cluster.
- **Do not widen what DimKube claims.** Platforms, Kubernetes versions and providers are announced only with evidence. `tests/compatibility.test.ts` fails when the README or the matrix says more than the code shows.
- **The backend is the security boundary**, not the interface: validate in Rust even if the screen already did. Errors shown to the user must not contain credentials.
- Keep Tauri, React, TypeScript and Rust, keep the Apache-2.0 licence, and keep the lockfiles in step with the manifests.

## How to make a change

1. Branch from `main`, one feature or fix per branch and per commit. Name it like `feature/short-name` or `fix/short-name`.
2. Add tests that fit the risk: a regression test for a bug, integration tests for the backend, cases for errors and limits, and an end-to-end test for anything people see. Never weaken a test just to make it pass.
3. Run the local gates listed below.
4. Describe in the pull request the commands you ran, the real results (including failures and what was not run) and the limits. Do not claim a check you did not run.
5. Open a pull request with the template. Say which gates you ran and what you could not run.

### Local gates

The GitHub Actions workflows in `.github/workflows` (`Checks` and `Security`) run on pushes to `main`, not on pull requests, so a pull request has no CI result to rely on. The gates are these commands, run from the repository root:

```powershell
npm run typecheck
npm test
npm run test:coverage
npm run test:e2e
npm run test:rust
npm run lint:rust
npm run format:rust:check
npm run format:check
npm run test:ci-policy
npm run tauri build -- --no-bundle
```

`npm run format` applies Prettier. Set `PLAYWRIGHT_CHANNEL=msedge` to run the end-to-end tests in the installed Edge, otherwise install a Playwright browser with `npx playwright install chromium`. Coverage thresholds live in `.github/coverage-policy.json`: `npm run test:coverage` enforces the frontend ones, and `npm run test:coverage:rust` enforces the Rust ones (it needs `cargo-llvm-cov`; run it when you change Rust code).

Some timing-sensitive Rust and interface tests can fail under heavy load or instrumented coverage runs. If one fails, run it again alone and report both results in the pull request instead of hiding the failure.

## What a reviewer checks

- The change does one thing and the description says what it does and why.
- Behaviour that the person can see has a test at the level where it can fail: unit, component, backend or end-to-end.
- Targets are explicit: a context, namespace, kind, name and UID are revalidated before a write, and an old response never replaces a newer selection.
- Secrets, tokens and kubeconfig content do not reach the interface, logs, error messages, preferences or exports.
- New interface text goes through the message catalogues in `src/lib/messages/` in both languages (`pt-BR.ts` and `en.ts`), works with the keyboard and keeps readable contrast. Translating the screens that are still Portuguese-only is welcome.
- Claims in documents are backed by a test or by evidence in the pull request. "Not verified" is an acceptable answer; "works everywhere" without evidence is not.
- Dependencies, lockfiles and licences are in order.

The maintainer may ask for changes, suggest splitting a pull request, or decline something outside the project's scope. That is about the change, not about you.

## Maintenance and compatibility policy

- **Kubernetes range.** The range is declared in `SUPPORTED_MINOR_MIN` and `SUPPORTED_MINOR_MAX` in `src-tauri/src/lib.rs`. Changing it means changing the matrix in [docs/COMPATIBILIDADE.md](docs/COMPATIBILIDADE.md) in the same commit; the test compares both. The app warns outside the range and does not block anything.
- **Platforms.** A platform moves from "not executed" only after a real run, described in the pull request that changes the matrix with the machine, the versions and the result.
- **Dependencies.** Dependabot proposes npm, Cargo and GitHub Actions updates every week. Update the lockfiles in the same change, and run the gates above. Security exceptions in the `cargo audit` policy carry an expiry date and are reviewed when they expire.
- **Releases.** No release or update channel is published. Unsigned local installers can be built (see the README, "Local packages"), and the signing and verification tooling exists (`docs/ASSINATURA-E-ATUALIZACAO.md`), but no certificate, key or update endpoint does, so nothing is signed, notarised or offered as an update. A release is prepared in the open and published only when the maintainer decides.
- **Response time.** DimKube has a single maintainer. Expect replies in days or weeks, not hours.

## Licence

DimKube is licensed under Apache-2.0 ([LICENSE](LICENSE)). Under section 5 of that licence, a contribution you submit is licensed under the same terms unless you state otherwise in writing. Do not submit code you do not have the right to license, and keep the attribution of anything you copy from another project.
