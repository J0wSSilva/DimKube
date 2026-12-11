## What and why

<!-- One change per pull request. Link the issue. -->

## How it was checked

<!-- List the gates you ran and the real result. If you could not run one, say so. Pull requests do not run CI, so do not cite it. -->

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run test:coverage`
- [ ] `npm run test:e2e`
- [ ] `npm run test:rust`, `npm run lint:rust`, `npm run format:rust:check`
- [ ] `npm run format:check`
- [ ] `npm run test:ci-policy`
- [ ] `npm run tauri build -- --no-bundle`

Not run, and why:

## Checklist

- [ ] The tests match the risk (regression, errors, limits, end-to-end journey for visible behaviour), and no assertion was loosened to pass.
- [ ] New interface text is in both message catalogues (`src/lib/messages/pt-BR.ts` and `en.ts`).
- [ ] Nothing in the diff, the tests or this description contains a kubeconfig, token, certificate, private key or Secret value.
- [ ] Tests use synthetic data and never talk to a production cluster.
- [ ] Documents do not claim a platform, Kubernetes version or provider without evidence (`docs/COMPATIBILIDADE.md` still matches).
- [ ] Dependencies and lockfiles are in step, and new dependencies are explained.
- [ ] I agree to license this contribution under Apache-2.0.
