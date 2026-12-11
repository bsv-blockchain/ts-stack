---
id: merge-queue
title: 'Merge Queue Rollout'
kind: reference
version: '1.0.0'
last_updated: '2026-12-02'
last_verified: '2026-12-02'
review_cadence_days: 30
status: experimental
tags: [reference, ci, github-actions]
---

# Merge Queue Rollout

## Combined-result qualification

A merge queue builds each proposed combined commit before merging it. The CI,
CodeQL and conformance workflows receive `merge_group.checks_requested` and
check out that synthetic commit. CI selects work from `merge_group.base_sha` to
`merge_group.head_sha`, including preceding queued changes. PR certificates do
not qualify the combined tree. Selected functional, artifact, platform, coverage,
dependency and security gates retain their normal requirements.

The queue must preserve these seven required checks and their app identities:

| App (ID)                 | Required checks                                                                   |
| ------------------------ | --------------------------------------------------------------------------------- |
| GitHub Actions (15368)   | `merge-gate`, `ts-runner`, `Analyze (actions)`, `Analyze (javascript-typescript)` |
| SonarQube Cloud (12526)  | `SonarCloud Code Analysis`                                                        |
| Socket Security (156372) | `Socket Security: Project Report`, `Socket Security: Pull Request Alerts`         |

Qualified maintainer approval and resolved review threads remain required.
Queue validation replaces strict contributor-branch freshness; it does not
replace review or any security check. The release metadata work in PR1627 is
independent of this rollout.

## Sonar analysis of the exact queue commit

Sonar analysis runs in CI. Keep `SONAR_EXACT_SCAN_ENABLED=true` and keep Automatic
Analysis **off**; the two methods cannot run together. The method changed on
December 2, 2026 because Automatic Analysis stopped its reports and SonarCloud
switched the setting off again each time an operator switched it on. See
[CI analysis](#ci-analysis) for the scan job, its limits and its evidence.

A queue commit has no pull request of its own, and Sonar reports on pull
requests. A trusted `workflow_run` controller therefore creates a temporary
draft PR with its head pointing to the exact combined queue SHA. The queue CI
run scans that exact commit and reports the analysis on the draft. This does
not modify source and does not manufacture a check result.

The controller explicitly checks out this repository using the default
`workflow_run` checkout, then verifies HEAD equals `github.sha`, the protected
default-branch commit for that event. Its job has Actions read, contents write and PR write
permissions. It never executes queue code, downloads queue artifacts, merges a
PR, writes a check result or uses `SONAR_TOKEN`; only the CI scan job holds
that credential. This additional branch/PR write
access and the temporary-PR operational behavior were explicitly approved by
the operator on November 20, 2026.

Before creating a draft, the controller validates the canonical CI run, event,
repository, attempt, queue ref, exact revision and current base ancestry. Each
event supplies only its action, run ID, attempt, revision and ref through explicit
environment fields; the controller does not read or forward event-file contents.
The canonical GitHub run must independently match these advertised fields. Each
run attempt owns a distinct `codex/merge-queue-analysis/` branch. A bot ID, head,
base and body marker identify its PR. Existing changed or unowned objects cause
failure rather than being overwritten. The production command only accepts
`main`; exported helpers allow an explicit disposable base for qualification.

Queue CI has read-only permissions for analysis admission. Its scan job reads
the canonical run, verifies the queue ref and base ancestry, waits up to five
minutes for the controller draft and verifies the draft identity. It then
scans the exact queue commit with that draft as the pull request key. The gate
job runs after the scan. It waits up to ten minutes for that draft's
exact-revision Sonar analysis and the genuine successful
app-owned check, then runs the existing strict zero-findings PR policy. Accepted
or false-positive new findings and unreviewed hotspots still block. The PR569
exception never applies. Analysis identity, PR ownership and queue ancestry are
checked again after inventory collection. Missing, malformed, stale, failed,
cancelled or incomplete results cannot pass. CI retains the analysis identity,
check ID, revision and inventory result in its Sonar evidence artifact.

When CI completes, the trusted controller closes its owned draft and deletes
only the unchanged owned branch, with read-back verification. It refuses to
close a draft that someone promoted for review or delete a changed ref. If a
controller fails between branch and PR creation, an operator must inspect that
run's branch and exact SHA before removing the orphan; a missing owned PR does
not authorize automatic deletion. Reruns use a new attempt identity. Cleanup
failures appear in the controller run and need operator attention.

GitHub may show approval-required Actions runs for bot-created draft PRs.
**Do not approve those auxiliary workflows or merge/edit the analysis drafts.**
The real queue workflows already validate the combined commit. Defensive names
ensure an accidentally approved auxiliary run cannot publish any of the four
required Actions contexts. Normal contributor PRs retain their existing checks.
The controller never approves a workflow or review.

The auxiliary Sonar scan runs alongside combined-result CI. The measured bot
trial took approximately 56 seconds for Sonar; larger changes and service load
can take longer. Total queue latency is governed by the slowest required check,
plus controller startup and inventory verification. Contributors do not update
or rebase their branches merely because an earlier independent PR merged.

## Qualification evidence and current rollout status

[PR1642](https://github.com/bsv-blockchain/ts-stack/pull/1642) merged at
`4be3cebcf512ff3508044e4a9e2bb6b30cef9ab1` after all seven required checks,
strict zero-new-findings Sonar and exact-PR CodeQL analysis passed. The main
CI, CodeQL and conformance workflows then passed. Historical main findings
remain visible; this is not a claim that the entire main baseline has no findings.

Main ruleset **19713320** now requires the merge queue with `ALLGREEN`, two
concurrent builds, `MERGE`, minimum group size one, maximum two, a one-minute
minimum wait and a 60-minute check timeout. Strict contributor-branch freshness
is off. All seven app-bound required contexts and thread resolution are unchanged.

The final isolated pair [1661](https://github.com/bsv-blockchain/ts-stack/pull/1661)
and [1662](https://github.com/bsv-blockchain/ts-stack/pull/1662) queue-merged at
22:34:50 UTC on November 20, 2026, without updating either source head. Their
combined commits were `7e37e006c4df3f715ff59ffa91a76212eca58a53` and
`67e4725d4bdec8b320ca6d69123707a0a36eadd8`. Each passed all seven required checks
and the strict Sonar inventory. Auxiliary drafts 1665/1666 and their refs were
cleaned automatically; the isolated base and ruleset were removed and verified.
This trial exercised the helper exports. The production event adapter was
then exercised on main by the independent documentation PRs below.

| Main verification                                            | Unchanged contributor head                 | Combined queue commit                      |
| ------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------ |
| [1663](https://github.com/bsv-blockchain/ts-stack/pull/1663) | `e0592a80c598b8e7bc5fa6824dc46ad4b407a2d7` | `9a981e20b50fc22df9511900296dac3a33a609bb` |
| [1664](https://github.com/bsv-blockchain/ts-stack/pull/1664) | `ed74922dea9f795e6583dfc64bd1054472033bfa` | `37b9379d161effde34b2a644ed6e797254c8c818` |

The second combined commit has the first combined commit as its first parent;
neither contributor head was rebased. Production controller runs
[44834874722](https://github.com/bsv-blockchain/ts-stack/actions/runs/44834874722)
and [44834873230](https://github.com/bsv-blockchain/ts-stack/actions/runs/44834873230)
created exact-SHA drafts 1669/1670. Sonar app checks 136629269922 and
136629221005 passed; each strict inventory contained **zero issues and zero
hotspots**. Queue CI runs
[44834838762](https://github.com/bsv-blockchain/ts-stack/actions/runs/44834838762)
and [44834841704](https://github.com/bsv-blockchain/ts-stack/actions/runs/44834841704)
passed and retain the `sonar-policy-queue-<SHA>` artifacts. Both auxiliary drafts
were closed and their unchanged refs deleted automatically, with 404 read-back.

Consult the linked PRs and the [final coordination record](https://github.com/bsv-blockchain/ts-stack/discussions/1668)
for terminal CodeQL, automatic merge and resulting-main evidence. A
successful Sonar or CI run alone is not a claim that every required queue check
has finished. The rollout used an explicitly authorized administrator review
exception scoped to these verification PRs; the original organization review
policy is restored after verification. The companion rule preserves deletion,
force-push and repository-rename safeguards while that exception is active.
No required check, app identity or finding policy is waived.

The first isolated probes [1639](https://github.com/bsv-blockchain/ts-stack/pull/1639)
and [1640](https://github.com/bsv-blockchain/ts-stack/pull/1640) produced both
Socket checks on their synthetic SHAs but no Sonar check; the queue timed out.
Their resources were removed. PR-only probes 1652/1653 were closed unmerged and
removed without entering the queue.

The subsequent credentialed native scan
[44818122541](https://github.com/bsv-blockchain/ts-stack/actions/runs/44818122541)
failed at queue SHA `1a46dc928a5a6ef179fa2fa0aa779ffb25077a39`: the Node heap
limit was reached and SonarJS 14.6 emitted invalid UTF-8 Protobuf errors. A second
scan was cancelled. SonarSource has
[confirmed that this defect can omit taint-analysis results](https://community.sonarsource.com/t/sonarjs-14-3-invalid-utf-8-protobuf-errors-pr-analysis-times-out-before-upload/190532/3).
Increasing memory alone would not establish complete security analysis.
Automatic Analysis was restored on November 20 at 21:22:40 UTC; the incomplete
Sonar branches were removed. No native queue pass is claimed.

The exact-SHA draft [1658](https://github.com/bsv-blockchain/ts-stack/pull/1658)
then passed genuine Sonar and the repository zero-findings gate at
`ef44be4789010d62d797eb6bdd918a5ee1101b3a`. A fixed disposable workflow
[44821173160](https://github.com/bsv-blockchain/ts-stack/actions/runs/44821173160)
used `GITHUB_TOKEN` to create draft
[1659](https://github.com/bsv-blockchain/ts-stack/pull/1659) at
`1a46dc928a5a6ef179fa2fa0aa779ffb25077a39`. Its genuine Sonar check and strict
zero-findings gate also passed. The resulting auxiliary Actions run required
approval and executed zero jobs. These prove vendor behavior, not complete
production workflow or main queue qualification. The failed native runs remain
visible and are not reclassified by later Sonar results on the same SHAs.
All four R2/R3 trial PRs were subsequently closed unmerged; their six exact
refs and isolated ruleset 27762462 were deleted and read-back verified.

## CI analysis

The `sonar-scan` job in `ci.yml` runs the Sonar scanner for same-repository pull
requests and for queue commits. It checks out the repository and runs the
pinned scanner action only: it installs nothing, builds nothing and runs no
repository script with the credential. `Quality gate — zero new Sonar findings`
needs that job and runs whatever its result is, so a skipped or failed scan
ends in a failed gate. The gate script is unchanged: it still requires an
analysis of the exact commit, an `OK` quality gate, zero new findings and zero
unreviewed hotspots.

`sonar-project.properties` gives the scanner the scope of
`.sonarcloud.properties`, which includes `infra`, `scripts` and the docs site.
`scripts/sonar-config.test.mjs` keeps the two files aligned. The file also
classifies `*.test.mjs`, `*.test.cjs`, `*.test.js` and `*.test.jsx` files as
tests, as Automatic Analysis did; without that, rules for product code report
findings in test files.

Pull request and queue analyses carry no coverage data. The Sonar quality gate
has a coverage condition for new code, so both scans pass
`-Dsonar.coverage.exclusions=**/*`; without it Sonar counts each new line as
uncovered and the gate fails. Automatic Analysis measured no coverage either.
Codecov and the coverage jobs enforce coverage. The `coverage-upload` job still
scans `main` with coverage after each push, and for no other event.

`SONAR_EXACT_SCAN_ENABLED` is a new variable name on purpose. The older
`SONAR_CI_ENABLED` also switched on a late scan with a narrower scope in the
previous workflow, for each pull request branch that still holds that workflow.
Keep `SONAR_CI_ENABLED=false`.

Limits that an operator must know:

- **Fork pull requests need a maintainer-dispatched scan.** They receive no
  Actions secrets, so `ci.yml` cannot scan them and their gate times out. A
  maintainer runs the `Sonar fork pull request scan` workflow from `main` for
  the pull request, then reruns the whole CI run of the same head. See
  [Scan a fork pull request](#scan-a-fork-pull-request).
- **Dependabot pull requests get no scan.** They receive no Actions secrets.
  Their gate stays red until a maintainer pushes the branch to this
  repository, or uses an explicitly authorized bypass.
- **SonarJS 14.6 can miss taint results (SonarSource JS-2753).** The scanner
  logs `Failed to deserialize Protobuf message: Protocol message had invalid
  UTF-8` for a file whose string literal holds a lone surrogate escape. The
  usual rules still run for that file. No fixed analyzer version exists.
  Exception `sonarjs-lone-surrogate-taint-gap` records the accepted limit. The
  scanner treats five files with the pattern as main code: one `@bsv/sdk`
  production module and four wallet-toolbox test-case modules. A repository
  test rejects a new one. This supersedes the November 20 condition that required a verified
  vendor fix before native analysis.
- **The credential expires.** Repository secret `SONAR_TOKEN` holds the
  operator's analysis credential. The operator renewed it on December 3, 2026.
  Renew it before its expiry date; an expired credential fails every scan and
  therefore every gate. Never expose a credential in logs or discussions.

Evidence of December 2 and 3, 2026 (UTC), from disposable draft PRs that were closed
unmerged:

- Draft [1814](https://github.com/bsv-blockchain/ts-stack/pull/1814), run
  [46977024347](https://github.com/bsv-blockchain/ts-stack/actions/runs/46977024347):
  a `pull_request` scan of the full scope indexed 7,731 files, analyzed 5,610
  JavaScript and TypeScript files in 4 minutes 27 seconds and left about 12 GB
  of the 16 GB runner free. The Sonar app posted `SonarCloud Code Analysis` on
  the exact head.
- Draft [1820](https://github.com/bsv-blockchain/ts-stack/pull/1820), run
  [47022986864](https://github.com/bsv-blockchain/ts-stack/actions/runs/47022986864):
  a `push` scan with an explicit pull request key, branch, base and revision,
  as the queue scan passes them, reported on that draft at
  `1fb2c95ffe26ebc02c82a886943eac1194428665`. Sonar app check 143971270272
  passed with the draft number in its details URL, and
  `scripts/sonar-pr-gate.mjs` passed with zero findings and zero hotspots.
- Both scans logged 41 Protobuf deserialization errors (JS-2753).

These prove the scanner and vendor behavior. They do not prove the complete
production queue path: no real `merge_group` run used the scan job before this
change merged. Inspect the first queued PR after the merge as an operator.

To return to Automatic Analysis, set `SONAR_EXACT_SCAN_ENABLED=false` and switch
Automatic Analysis on. The gate then reads the Automatic Analysis result as it
did before; no workflow change is necessary.

### Scan a fork pull request

The `Sonar fork pull request scan` workflow
(`.github/workflows/sonar-fork-scan.yml`) scans the exact head of one open fork
pull request to `main`. Only a user with write access can dispatch it. Review
the pull request before you dispatch the scan. Give the full head SHA that you
reviewed, and dispatch it again after each new head commit:

```bash
gh workflow run sonar-fork-scan.yml --repo bsv-blockchain/ts-stack --ref main -f pull-request=<number> -f head-sha=<reviewed-sha>
```

The job fails if the pull request head is not the reviewed SHA. A fork that
pushes between the review and the dispatch therefore gets no scan and no green
Sonar analysis for the unreviewed head.

When the scan passes, rerun the whole CI run of the same head. Do not rerun
only the failed jobs, because a partial rerun keeps stale coverage evidence.
`Quality gate — zero new Sonar findings` then finds the analysis and judges it
as it judges a same-repository scan.

The job holds the Sonar credential while it reads fork source, so it treats the
fork tree as data:

- It runs only scripts and scanner configuration from the verified `main`
  checkout. A fork properties file could change the server address, the
  Node.js executable or the issue exclusions, so the job deletes every
  `sonar-project.properties` in the fork tree and copies the `main` file.
- It installs nothing, builds nothing and runs no command from the fork tree.
- It removes every symlink and every `node_modules` directory from the fork
  tree before the scan. The repository tracks no symlinks, and a test keeps it
  so. A symlink could point the scanner at a file outside the tree, such as
  the scanner's own environment.
- It confirms that the GitHub API reports the reviewed SHA as the head, and
  that the checked-out head is the same SHA. A push between the review, the
  API read and the checkout fails the job.
- It passes the pull request key, the `owner:branch` label, the base and the
  revision on the command line, as the queue scan does. Draft 1820 above
  proves that a non-`pull_request` scan with these arguments reports on the
  named pull request.

The workflow runs the copy on `main`, so a pull request that changes it cannot
prove the change. Qualify a change with a dispatch after it merges.

## Rollout and rollback

1. Qualify the finished implementation locally and on its exact PR head,
   including strict Sonar and CodeQL findings. Test the actual helper code on
   isolated queue commits with all seven required checks. Keep main unchanged.
2. Obtain the existing qualified maintainer approval, resolve review threads,
   and merge the workflow PR through the approved repository process. Verify main and the
   trusted default-branch controller before enabling queue admission.
3. Save the complete live main ruleset and effective inherited rules. In one
   update, add `merge_queue` and remove strict freshness, preserving every
   required check and app binding, review rule and thread-resolution rule.
   Start with `ALLGREEN`, two concurrent builds, `MERGE`, minimum group size
   one and maximum two. Use a timeout covering observed required CI duration.
4. Enqueue two approved harmless independent PRs from the same base. Record
   their original head SHAs, both combined SHAs and all required results.
   Verify consecutive merges without source-branch updates, resulting main
   checks and auxiliary cleanup. A direct administrator merge does not prove
   queue behavior. Any explicitly authorized review exception must preserve
   all security checks, be limited to the rollout and be restored afterward.
5. If a required result is absent or the controller fails, dequeue pending
   rollout canaries and restore the saved strict ruleset. The Sonar analysis
   method stays as it is and the existing PR merge path remains available. Close only owned
   canary PRs and remove only verified unchanged trial refs/rules. Record the
   failure and remaining resources rather than claim success.

See the [coordination and trial record](https://github.com/bsv-blockchain/ts-stack/discussions/1651),
GitHub's [merge queue guide](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue),
and its [GITHUB_TOKEN event behavior](https://docs.github.com/en/actions/concepts/security/github_token).
