# GitHub development and release workflow

`main` is the integration/release source for EricServices-Repo/Eris. The earlier `dev` promotion model is retired for this workflow. Branch operations and release publication are separate permissions.

## Contributions

- Commit work on a descriptive feature/task branch, normally `codex/...`; rebuilds use `rebuild/vX.Y.Z`.
- Push the named work branch and open/update a PR targeting `main`. Do not commit, merge or push directly to `main` or `dev` as part of the contributor/agent workflow.
- Preserve unrelated working-tree changes. Review the entire PR diff, stage explicit intended paths, and run checks appropriate to the change.
- Keep local skills, credentials, caches, generated build output/installers and scratch push archives out of commits.
- Do not force-push shared history or retarget the integration source to bypass a check. PR creation does not authorize merging or release publication.

## Rebuild versus release

A rebuild bumps package/lock root versions and changelog on a dedicated rebuild branch, qualifies/packages/launches the local macOS app, verifies its version/process and opens a PR to main. It is not a GitHub Release.

Release publication uses the already-integrated package version. Fetch origin/main; require a clean checkout with local HEAD equal to that exact tip, matching committed lock/changelog versions and no existing version tag. The release script creates/pushes the annotated version tag and release shell only. It does not commit or push a branch tip.

Release CI resolves the tag once, validates its integrated source, builds macOS DMG/ZIP and Windows Eris/Eris-Dev installers, runs qualification/packaged launch checks and uploads both production update feeds and source/asset provenance. Verify macOS DMG/ZIP, Windows setup, latest-mac.yml, latest.yml and successful CI before reporting complete distribution.

Source changes require a new version/tag. Explicit `repair_existing` can replace artifacts only for the same immutable source; it cannot silently move the tag. Do not delete/force tags without explicit authorization.

## Repository checks versus hosting configuration

The [branch-policy workflow](../.github/workflows/branch-policy.yml) validates PRs targeting main. It is not evidence that GitHub rulesets prohibit direct pushes. Rulesets, branch protection, environments and merge rights live outside these files and were not audited here. The stricter contributor rules above apply even if hosting permissions technically allow more.

CI runs on PRs and pushes to main. Required checks and release evidence are declared in [CI](../.github/workflows/ci.yml), [release workflow](../.github/workflows/release.yml), [qualification profiles](../tests/qualification-profiles.json) and [release-source validation](../scripts/release-source.cjs).

See [UPDATES.md](UPDATES.md) and [SIGNING.md](SIGNING.md) for updater assets and signing boundaries.

## Read security alerts directly

Open the [repository security dashboard](https://github.com/EricServices-Repo/Eris/security) or use an authenticated GitHub CLI account with access to each alert type. These read-only commands fetch every page and print only alert numbers, severity or rule, and links. The secret scanning command omits secret values.

```sh
gh api --paginate 'repos/EricServices-Repo/Eris/dependabot/alerts?state=open&per_page=100' --jq '.[] | [.number,.security_advisory.severity,.dependency.package.name,.html_url] | @tsv'
gh api --paginate 'repos/EricServices-Repo/Eris/code-scanning/alerts?state=open&per_page=100' --jq '.[] | [.number,.rule.id,.html_url] | @tsv'
gh api --paginate 'repos/EricServices-Repo/Eris/secret-scanning/alerts?state=open&per_page=100' --jq '.[] | [.number,.secret_type,.html_url] | @tsv'
```

An empty successful response means there are no open alerts for that endpoint. A disabled scanner or an access error leaves its status unknown. After a fix merges, check the latest scan on `main` before reporting closure. Keep raw alert responses out of commits, public issues and CI logs.
