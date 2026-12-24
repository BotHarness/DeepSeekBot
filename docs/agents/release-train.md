# Release train

The [release train workflow](../../.github/workflows/release-train.yml) runs every hour,
after every merge to main, and when a nightly, health or release run ends, because GitHub starts
schedules late. It follows
each fixed issue into a nightly and then a stable release, and prepares the next release once
enough fixes have run in nightly. It reads facts from git, GitHub and npm and applies fixed rules; no model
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

Any open `regression` or `release-blocker` holds the next release. Remove `regression` when a report is
not one; the train does not add it to that issue again. "Still happens" in a comment is not read:
reopen the issue.

The issue titled "Release train status" shows the last decision and what it waits for. It gets a comment
when the nightly has failed twice in a row, because no new fix starts its 48 hours until one succeeds.

When a stable version is npm `latest`, the open issues and PRs in its `v<version>` milestone move to the next open
version milestone, and the finished milestone is closed.

## Branches and versions

- `main` is always the next release. Fixes and small features merge early; keep an unfinished feature
  switched off, and add its `Added` change fragment only when it is switched on.
- A nightly is built from `main` every night and carries the next version: `1.8.2-nightly.<date>`, or
  `1.9.0-nightly.<date>` once `main` holds an `Added` entry. Semver sorts `1.8.1-nightly` below `1.8.1`,
  so a nightly never carries the current version. The number never goes down between nightlies: after a
  feature ships in a patch, nightlies stay on `1.9.0-nightly` even while the next stable release is 1.8.2.
- npm `latest` is the newest stable version. Only that version is maintained; there is no LTS line.
- There is no standing release branch. When an urgent fix can't ship with what is on `main`, a person
  creates `release/<major>.<minor>` from the latest tag, cherry-picks the fix that is already on `main`,
  releases it by hand and stops using the branch.

## When it prepares a release

1. The candidate is the source commit of the newest nightly that has been on npm for 48 hours.
2. It ships when it holds a fix labelled `severity:major` or higher, five user-facing fixes, or one
   user-facing fix seven days after the last stable release. A fix is user-facing when its PR added a
   `Fixed` or `Security` change fragment.
3. `Unreleased` at that commit sets the version. With an `Added` entry it is a minor release, otherwise
   a patch. With `Removed` or `Breaking Changes` the train waits, and Vain decides when and how to
   release it.

The train then commits the archived Release Ledger directly on the candidate commit, so later commits
on main are not in the release, and opens a `chore(release)` PR from `release-train/v<version>`. For
a patch, it merges the PR when `required` and `nightly health` have passed on it, and tags that commit.

A minor release needs Vain's confirmation. When both checks have passed, the train says so on the
status issue and waits. Vain merges the PR, or an agent does after Vain approves in chat. Use a merge
commit: the train tags the release commit itself, and a squash or rebase replaces it. After a merge by
a person, the train still tags only when both checks have passed. While the PR is open, the train
prepares no other release; close it to try again with a newer soaked nightly.

The tag starts `npm-release.yml`, which verifies the commit again and waits for approval.

No real-model test gates a release. Real-model scenarios run from a Claude session, not in CI
([scenario runner](development-scripts.md)). When one fails on a nightly, open a bug issue that names the
nightly version: the train marks it `regression` and holds the next release.

The train merges its own patch PR even when the PR carries `needs-human`: the approval for a patch release
is the publish approval. It merges and tags only when the App opened the PR to `main` for the
next version, the commit is exactly the archive of its parent's Release Ledger, that parent is the
source of a published nightly that has soaked, and `npm-release` has a required reviewer. Any other
commit on that branch stops the train, and the train never overwrites a branch that holds one. The next
release starts only after the last one's `npm release` run has succeeded, if the published tag has one.

## After a stable release is on npm

When npm `latest` is newer than [`scripts/install-release.json`](../../scripts/install-release.json), the
train, whoever made the release:

1. checks that `@botharness/tobs` and `deepseekbot` have that version as `latest`, and that their npm
   provenance, when there is one, names the tagged commit;
2. drafts the GitHub Release in Chinese and English from the Release Ledger, unless one exists;
3. opens a PR from `release-follow-up/v<version>` that runs `install:sync` and replaces the upgrade
   fixture. It keeps the new version and the newest one from an earlier minor line. The fixture comes
   from a job without secrets, because that job runs the published package.

A person reads the prose, merges the PR, publishes the draft and syncs the site; the PR lists these
steps. A PR that was closed is not opened again. If the PR could not be opened, the next run tries again.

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
