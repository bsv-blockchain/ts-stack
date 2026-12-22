---
id: container-supply-chain
title: 'Container Supply Chain'
kind: reference
version: '1.3.2'
last_updated: '2026-12-20'
last_verified: '2026-12-20'
review_cadence_days: 30
status: stable
tags: [reference, infrastructure, containers, security, releases]
---

# Container Supply Chain

CI obtains its database fixtures from their canonical registry references with
the same immutable digests. Its Node builds use
`scripts/ci-container-base-contexts.mjs` to select the registered discovery
reference for each governed alias. Both sides retain the identical digest.
Dockerfile defaults and release builds keep their existing references. This
separates CI transport from image identity when a mirror refuses anonymous pulls.
It does not change versions, platform, vulnerability gates or runtime assertions.
The helper emits BuildKit named contexts for the shell, or an Actions output with
`--github-output`. [Docker documents this override mechanism](https://docs.docker.com/reference/cli/docker/buildx/build/#build-context).
Base updates still require resolving every governed reference to the same
multi-platform digest before merge.

The infrastructure images are deployable artifacts, so their build inputs,
review gates, provenance, and rollback identity are part of the public release
contract. The controls here do not create another service. They make the
eight service images and four frontend images auditable and ensure the artifact reviewed by CI is the
artifact that reaches a registry.

## Sources of truth

`governance/container-images.json` is the complete release inventory. It owns:

- the service Docker build contexts, the four frontend workspaces served by a shared Dockerfile, and their `linux/amd64` platform;
- the exact digest-pinned Node base and its human-readable expected version;
- the reviewed runtime-package pins needed to remediate vulnerabilities still
  present in that immutable base;
- OCI title, description, the scoped first-party
  `Apache-2.0` license, documentation metadata, and the stable
  incorporated-material notice path; and
- the GHCR or GHCR-plus-Marketplace release route for each component.

`scripts/container-supply-chain.test.mjs`, run by `pnpm health:check`, rejects
unregistered Dockerfiles, mutable bases, `apk upgrade`, uncommitted lockfile
resolution, incomplete OCI metadata, unpinned deployment examples, and loss of
the scan, attestation, signature, Docker Dependabot, or Scorecard controls.

`governance/Dockerfile.container-bases` is dependency-discovery metadata, not a
build context. Its canonical Docker Hub tag lets Dependabot discover Node
releases while its digest lets Scorecard verify pinning. The inventory's
`discoveryReference` records that single automation source; equivalent runtime
registry mirrors remain in `references` and must be resolved and compared
during review. This avoids making routine dependency discovery depend on public
ECR's unauthenticated rate limits without weakening multi-registry verification.
Runtime Dockerfile defaults use Docker's official
`public.ecr.aws/docker/library/node` mirror at the identical governed digest;
CI selects the canonical discovery reference through the named contexts above.
CI's Postgres, MySQL and Mongo service images use canonical Docker Hub references
at their existing immutable digests. Review
must verify the index bytes and selected Linux/amd64 manifest and configuration
against those identities; a registry route change does not authorize an image
upgrade. Docker Hub remains the dependency-discovery source. Registry transport
and availability must be assessed separately from image identity, without adding
credentials or changing service health checks, budgets, platforms or
release/deployment behavior.

MongoDB-dependent qualification jobs use `ubuntu-22.04` with their governed
image/binary pins and all Linux/amd64 checks. Main PR #1259 changes only the
container-runtime service fixture to MongoDB 7.0.45; native package fixtures
retain their original pinned binaries. These are the container runtime
contract, package artifacts (including optional native diagnostics), ordinary and
dependent tests, browser packages, other-package coverage and mutation execution.
The October 18, 2026
Ubuntu 24.04 [runner image](https://github.com/actions/runner-images/blob/ubuntu24/20261018.339/images/ubuntu/Ubuntu2404-Readme.md)
moved to kernel `7.0.0-1017-azure`, where the pinned MongoDB 8.0 native
build refuses startup. MongoDB tracks the allocator incompatibility in
[SERVER-121912](https://jira.mongodb.org/browse/SERVER-121912) and the required
Ubuntu-specific kernel recognition in
[SERVER-131779](https://jira.mongodb.org/browse/SERVER-131779), fixed in 8.0.35.
The current Ubuntu 22.04 [runner image](https://github.com/actions/runner-images/blob/ubuntu22/20261012.322/images/ubuntu/Ubuntu2204-Readme.md)
uses kernel `6.8.0-1064-azure`, outside the affected
range. Return these jobs to Ubuntu 24.04 after reviewed, pinned MongoDB updates
with that fix pass their complete native/runtime contracts on the actual kernel.
This selects a compatible CI host; it changes no deployed database, image,
health check, case, timeout or availability gate.

The package-artifact lane allows 25 minutes for its complete existing workload.
On October 19, 2026, [the 20-minute attempt](https://github.com/bsv-blockchain/ts-stack/actions/runs/39306050557/job/118245360631)
completed all three optional native/property diagnostics (14m01), compiled
examples, packed consumers (5m08), and the npm artifact dry run, then exceeded the
outer limit during cleanup at 20m41. The extra five minutes cover orchestration
and normal variance; every test, seed, assertion, intrinsic deadline, mutation
threshold, CPU/heap/concurrency setting and required merge-gate dependency is retained.

Repository health requires the discovery tag and digest, the registry's
expected version and digest, and every digest-only release `FROM` instruction
to reconcile in one change. Runtime Dockerfiles deliberately omit the tag
because Docker uses the digest as the actual identity. They are excluded from
the deployment-image Dependabot scan so its Docker updater cannot reinterpret
bare digest-only Node references as `latest`; the versioned governance manifest
is the single Node discovery source, while deployment images and database
versions remain monitored.
Automatic Sonar analysis excludes only the non-build metadata file because its
rule rejects tag-and-digest syntax; the executable zero-install repository check
remains authoritative for it.

When a governed immutable base still contains a fixed vulnerability,
`runtimePackagePins` records the exact replacement package, version, and CVE.
Repository health requires every final runtime stage to install every active
pin. A base refresh that incorporates the fix must remove the obsolete runtime
pins and their Dockerfile installs together.

The September 30, 2026 source refresh advances `libcrypto3` and `libssl3` to
`3.5.9-r0` across all seven images. Alpine replaced the previously pinned
`3.5.8-r0` packages in its rolling stable repository, causing exact-version
installs to fail. The reviewed [OpenSSL 3.5.9 security release](https://openssl-library.org/news/openssl-3.5-notes/)
retains the earlier CVE-2026-14456 fix and adds the September security fixes,
including CVE-2026-84782. The official [Alpine v3.24 x86_64 package index](https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz)
retrieved at review names both packages at `3.5.9-r0` from aports commit
`29b9ec24b1b5b39aeef51fa2a044210e2ec5258e`; `libssl3` requires that exact
`libcrypto3` version. Both retain their `.so.3` ABI. This patch changes neither
the immutable Node base nor service APIs, configuration or persistence.
All seven Linux/amd64 build, scan and runtime gates must validate the source
candidate; this record does not claim a publication or deployment. A deployed
rollback uses a previously verified complete image digest; it must not restore
the vulnerable base libraries by removing the pins.

The December 2, 2026 source refresh advances `libcrypto3` and `libssl3` to
`3.5.10-r0` in every governed service and frontend image. The governed base
already contains `3.5.9-r0`, so the earlier pin installed nothing, and Alpine
no longer serves the `3.5.9` builds. Alpine `3.5.9-r1` and `3.5.9-r2`
backported the fixes for CVE-2026-88822, CVE-2026-88823, CVE-2026-95691,
CVE-2026-95692, CVE-2026-107496, CVE-2026-107493 and CVE-2026-124709 (aports
commit
[`451182c954b0df3bb2cfa3072612dddd3563dbe1`](https://gitlab.alpinelinux.org/alpine/aports/-/commit/451182c954b0df3bb2cfa3072612dddd3563dbe1)).
The [OpenSSL 3.5.10 release](https://github.com/openssl/openssl/releases/tag/openssl-3.5.10)
contains those fixes and adds the fixes for CVE-2026-84785, CVE-2026-84786,
CVE-2026-107494, CVE-2026-120666 and CVE-2026-121482 (aports commit
[`cfb6d6707229d0229667025f983ba271d3c02bec`](https://gitlab.alpinelinux.org/alpine/aports/-/commit/cfb6d6707229d0229667025f983ba271d3c02bec)).
The Alpine v3.24 x86_64 package index retrieved at review names both packages
at `3.5.10-r0`; `libssl3` requires that exact `libcrypto3` version. The
`.so.3` ABI does not change. This patch changes neither the
immutable Node base nor service APIs, configuration or persistence, and it
does not claim a publication or deployment.

Alpine 3.24 replaced BusyBox r32 with r34 in December 2026. On December 20
the [x86_64 package index](https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/)
offered r35 and no longer listed r34. Pin `busybox`, `busybox-binsh` and
`ssl_client` to `1.37.0-r35` in every governed service and frontend image.
The three packages come from the same [Alpine build](https://github.com/alpinelinux/aports/commit/6886ccb041fe43c9cf0f1a76ad3d9a1f2a24785c).
The shell package requires the matching BusyBox revision.

The governed base contains `1.37.0-r31`, which the image scan reports for
CVE-2026-140044. Keep the explicit pins when refreshing the image. The
images do not run the BusyBox HTTP daemon, but the scan gate rejects
every fixed high finding.

Wallet Infrastructure and the frontend images use `nginx=1.30.9-r0`
from Alpine v3.24 main. That build includes the HTTP/2 fixes for
CVE-2026-123633 and CVE-2026-123007, and the upstream 1.30.9 security fixes. Wallet Infrastructure explicitly disables
h2c. The frontend serves HTTP on port 8080. Keep the pins current when Alpine
replaces a build or the governed base moves to another Alpine branch.

Alpine replaced `1.30.8-r0` with `1.30.8-r1` on December 1, 2026, and the
exact-version install of the earlier build then failed. Aports commit
[`df82b790b98cfd0c510137ddc8e0440225ff55b0`](https://gitlab.alpinelinux.org/alpine/aports/-/commit/df82b790b98cfd0c510137ddc8e0440225ff55b0)
removes an unsafe file-migration loop from the package upgrade scripts. The
nginx version, its modules and its configuration contract do not change.

Alpine v3.24 main replaced `1.30.8-r1` with `1.30.8-r2` on December 6, 2026,
and the former exact-version install then failed in the Wallet Infrastructure
and frontend image builds. Aports commit
[`271f7eddc5fad3460a88a955855155bba278430a`](https://gitlab.alpinelinux.org/alpine/aports/-/commit/271f7eddc5fad3460a88a955855155bba278430a)
changes only the OpenRC init script, which now gives `/var/lib/nginx`,
`/var/log/nginx` and the PID directory to root when the master process runs as
root, and an upgrade notice. The images do not run OpenRC, so the nginx binary,
its modules and its configuration contract do not change. The
[Alpine v3.24 x86_64 package index](https://pkgs.alpinelinux.org/packages?arch=x86_64&branch=v3.24&name=nginx)
lists `1.30.8-r2`; the upstream nginx version remains `1.30.8`. Both Dockerfiles
pin the available Alpine revision without changing the Node base or nginx
configuration. Linux/amd64 image builds, scans, and runtime checks remain the
qualification gate before publication.

Alpine v3.24 main replaced `1.30.8-r2` with `1.30.9-r0` on December 10, 2026,
and the former exact-version install then failed in the Wallet Infrastructure
and frontend image builds. Aports commit
[`1a45e9aff2d0943d97aebcd7238727c87626622b`](https://gitlab.alpinelinux.org/alpine/aports/-/commit/1a45e9aff2d0943d97aebcd7238727c87626622b)
is a security upgrade to upstream nginx
[1.30.9](https://nginx.org/en/CHANGES-1.30), which fixes worker-process memory
safety issues, including CVE-2026-137663, CVE-2026-141128, CVE-2026-141132,
CVE-2026-141133, CVE-2026-141135 and CVE-2026-141138. The images keep their
nginx configuration contract. The other pinned Alpine packages keep their
versions. Both Dockerfiles pin the new build without changing the Node base.

The frontend build uses the frozen workspace `pnpm-lock.yaml` and builds its
workspace dependencies from the same checkout. Its `rev-<source-commit>` tag
advances with the source even when its private package version is unchanged.

Package locks under `infra/**/package-lock.json` are committed release inputs.
Release workflows never rewrite them. A stale or inconsistent lock therefore
fails `npm ci` before publication instead of silently producing a different
dependency graph.

Every final image contains `LICENSE`, `THIRD_PARTY_NOTICES.md`, and the
complete incorporated-material archive at `/usr/share/licenses/ts-stack`.
`org.bsvblockchain.license.notice` identifies the notice path without
misrepresenting the first-party OCI license label as the only terms in the
image. Production dependency licenses remain in installed packages and in the
generated SPDX SBOM.

## Pull request gates

The infrastructure CI matrix builds and scans only images whose build contexts
changed. Shared image-governance or runtime-contract changes expand to every
registered consumer, while application packages and CI orchestration alone do
not build unrelated images. GitHub's Linux/amd64 runners scan every selected
image with Trivy. Any high or critical OS or library vulnerability, including
one without an upstream fix, blocks the merge. A finding must be fixed or
entered in the repository's time-bounded exception registry with an owner,
evidence, review date, and objective removal condition.

Dependency-discovery references and deployment examples use a readable version
tag plus a content digest; runtime Dockerfile bases use the digest tied to the
registry's expected version. Dependabot proposes reviewed Docker refreshes alongside the
monthly stack-maintenance change. OpenSSF Scorecard runs on `main`, weekly, and
when repository rules change; its SARIF is retained for 90 days and uploaded to
GitHub code scanning.

## GHCR release

`.github/workflows/infra-release.yaml` accepts an `infra/v*` tag reachable from
`main`, a manual dispatch from `main`, or a `workflow_call` from the cascade
npm release in `release.yaml`. A standalone run qualifies its own exact source
with the full mutation campaign. A `release.yaml` call reuses that run's
campaign for `github.sha` and builds from either `github.sha` or the single
generated infra-sync commit whose parent is `github.sha`; that commit may change
only `infra/*/package.json`, `infra/*/package-lock.json`,
`packages/*/package.json`, `pnpm-lock.yaml`, and the generated stack facts.
Images built from it carry that commit as their OCI revision. For every version
not already present in GHCR it:

1. resolves the component from the checked-in registry;
2. builds the image once with commit-derived metadata;
3. rejects high and critical vulnerabilities;
4. creates and retains an SPDX JSON SBOM;
5. after the source is qualified, pushes that exact reviewed image under both
   version and source-commit tags;
6. publishes GitHub-signed SLSA provenance and SBOM attestations to GitHub and
   GHCR;
7. keylessly signs the digest and attaches the reviewed SPDX SBOM with Cosign;
8. verifies the digest, signature, provenance, and both SBOM attestations before
   declaring the release successful.

Steps 2–4 run in a `build-image` job without publishing permissions while the
mutation campaign qualifies the source. It hands the saved image, its tags,
image ID and SBOM to the `release` job as a same-run artifact; `release` starts
only after qualification, loads the image, refuses to publish unless every tag
resolves to the reviewed image ID, and then performs steps 5–8. A component
whose build or scan fails has no image to publish and blocks only itself.

Concurrent releases are serialized and never cancelled midway. Existing
version tags are treated as immutable and skipped rather than overwritten.

For a released digest, verify the evidence from an authenticated environment:

```sh
image_ref='ghcr.io/bsv-blockchain/overlay-server@sha256:<digest>'

docker buildx imagetools inspect "$image_ref"
cosign verify \
  --certificate-identity-regexp \
  '^https://github\.com/bsv-blockchain/ts-stack/\.github/workflows/infra-release\.yaml@refs/(tags/(infra/v.+|release/v.+|v.+)|heads/main)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  "$image_ref"
gh attestation verify "oci://$image_ref" \
  --repo bsv-blockchain/ts-stack \
  --signer-workflow bsv-blockchain/ts-stack/.github/workflows/infra-release.yaml
gh attestation verify "oci://$image_ref" \
  --repo bsv-blockchain/ts-stack \
  --signer-workflow bsv-blockchain/ts-stack/.github/workflows/infra-release.yaml \
  --predicate-type 'https://spdx.dev/Document/v2.3'
```

## AWS Marketplace

WAB's Marketplace workflow applies the same trusted-source, single-build,
Trivy, SPDX, digest, and attestation gates before registering a new immutable
Marketplace version. GitHub stores keyless SLSA and SPDX attestations against
the exact Marketplace ECR digest. It does not assume that the
Marketplace-controlled repository permits auxiliary Cosign OCI manifests.
The workflow verifies both attestations while still authenticated to ECR, then
submits the catalog change and waits for a terminal success state.

## Refresh and rollback

For a base-image refresh:

1. start from the Dependabot change in
   `governance/Dockerfile.container-bases`;
2. verify that version's multi-platform digest directly against every entry in
   `governance/container-images.json#baseImages[].references`;
3. update `governance/container-images.json` and every matching digest-only
   `FROM` line in one PR;
4. let the complete image matrix build and scan;
5. merge only when repository health and security analysis pass.

Roll back a deployment by selecting a previously verified image digest, not by
moving or reusing a release tag. Retain the failing digest and workflow URL in
the incident or tracking issue so the transition remains auditable. Never
delete or overwrite a published version merely to make a rollback appear
current.

The normal path is GitHub CI on Linux/amd64. Maintainers on macOS should not
build or publish cluster images locally. An emergency manual image requires a
traceable tag, source commit, immediate upstream reconciliation, and recorded
operational evidence.
