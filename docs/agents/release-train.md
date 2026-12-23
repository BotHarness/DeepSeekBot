# Release train

The [release train workflow](../../.github/workflows/release-train.yml) runs every hour. It follows
each fixed issue into a nightly and then a stable release, and prepares a patch release once enough
fixes have run in nightly. It reads facts from git, GitHub and npm and applies fixed rules; no model
decides. Publishing still needs one approval in the `npm-release` environment.

The thresholds are in [`scripts/release-train.json`](../../scripts/release-train.json), the rules in
[`scripts/release-train-rules.mjs`](../../scripts/release-train-rules.mjs). The train stays idle until
the version in `after` is the npm `latest`, so releases up to and including that one stay manual.

## What it writes on issues

An issue counts as fixed when it is closed and a merged PR that changed the computer side names it,
with a closing keyword or in its change fragment. Fixes that only touch `apps/mobile` are left to the
mobile release.

| Label                   | Meaning                                                           | Comment                  |
| ----------------------- | ----------------------------------------------------------------- | ------------------------ |
| `fixed:pending-release` | On main, in no published build                                    | none                     |
| `fixed:in-nightly`      | A published nightly contains the fix                              | names the first nightly  |
| `released`              | A stable release contains the fix                                 | names the stable version |
| `regression`            | A fixed issue was reopened, or a report names a published nightly | none                     |
| `release-blocker`       | Set by a person; the train waits for this issue                   | none                     |

Any open `regression` or `release-blocker` holds the next patch. Remove `regression` when a report is
not one; the train does not add it to that issue again. "Still happens" in a comment is not read:
reopen the issue.

The issue titled "Release train status" shows the last decision and what it waits for.

## When it prepares a patch

1. The candidate is the source commit of the newest nightly that has been on npm for 48 hours.
2. It ships when it holds a fix labelled `severity:major` or higher, five user-facing fixes, or one
   user-facing fix seven days after the last stable release. A fix is user-facing when its PR added a
   `Fixed` or `Security` change fragment.
3. If `Unreleased` holds `Added`, `Removed` or `Breaking Changes` at that commit, the next version is
   not a patch. The train waits, and Vain decides when to cut the minor release.

The train then commits the archived Release Ledger directly on the candidate commit, so later commits
on main are not in the release, and opens a `chore(release)` PR from `release-train/v<version>`. It
merges the PR when `required`, `nightly health` and `llm e2e` have passed on it, and tags that commit.
`llm e2e` succeeds without running when the repository has no `OPENCODE_GO_API_KEY` secret, so the train
also checks that its `Run scenarios` step ran; a run limited to some scenarios or models does not count. When the subscription quota behind that key is used up, the
train waits for the reset time and then starts `llm e2e` again.
The tag starts `npm-release.yml`, which verifies the commit again and waits for approval.

The train merges its own PR even when the PR carries `needs-human`: the approval for a patch release
is the publish approval. It merges and tags only when the App opened the PR to `main` for the next
patch version, the commit is exactly the archive of its parent's Release Ledger, that parent is the
source of a published nightly that has soaked, and `npm-release` has a required reviewer. Any other
commit on that branch stops the train, and the train never overwrites a branch that holds one. The next
release starts only after the last one's `npm release` run has succeeded, if the published tag has one.

## Controls

- Stop everything: set the repository variable `RELEASE_TRAIN` to `paused`. This stops the next run,
  not one that has started: also cancel a running `release train` run, and reject or cancel an
  `npm release` run that waits for approval.
- Stop one release: convert its PR to a draft. Skip its commit: close the PR; the train tries again
  with a newer soaked nightly.
- Ship an urgent fix that is already in a nightly: run the workflow by hand with `soak_hours` 0.
  This skips only the soak: label the issue `severity:major` or higher unless another threshold is met.
  The release commit records the shorter soak.
- See the next decision without writing: `GH_TOKEN=<token> node scripts/release-train.mjs observe --dry-run`.

A failed gate stops the release and is named in the status issue. Re-run the failed check, or close
the PR.

## Setup

Status, labels and comments need no setup. Opening, merging and tagging use a GitHub App, because the
workflow token cannot tag a commit whose workflow files differ from main and its pushes start no
other workflow.

1. Create a GitHub App in the BotHarness organization with no webhook and these repository
   permissions: Actions, Contents, Pull requests and Workflows read and write; Checks and Issues read.
   Install it on this repository only.
2. Create the GitHub environment `release-train` with no reviewers, limited to the `main` branch, and
   store the App's private key there as the secret `RELEASE_TRAIN_APP_PRIVATE_KEY`.
3. Store the App's client ID as the repository variable `RELEASE_TRAIN_CLIENT_ID`.
4. Confirm that the `npm-release` environment has a required reviewer.
5. Store the OpenCode Go key as the repository secret `OPENCODE_GO_API_KEY`. Without it the `llm e2e`
   gate fails.

After publication, the registry check, `install:sync`, the site, the GitHub Release and the upgrade
fixture are still manual ([release steps](../npm-prerelease.md)).
