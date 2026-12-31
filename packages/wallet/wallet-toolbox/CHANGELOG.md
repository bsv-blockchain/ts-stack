# 2.18.0 source candidate

Host hooks for a wallet's own admin originator, upstreamed from the BSV Wallet
app's patch of 2.15.3. These host hooks are opt-in. The Monitor changes below
apply to supported stores by default.

- `Wallet.setAdminOriginator(originator)` names the host's own originator (the
  domain its `WalletPermissionsManager` uses as `adminOriginator`) once; it
  cannot be changed. `Wallet.adminOriginator` reads it.
  - `listActions` keeps output `customInstructions` for that originator only.
    Every other originator still sees them redacted. (Knex and IndexedDB
    storage do not return them; a host storage may.)
  - `createAction` marks the validated storage arguments `isAdminOriginator`
    (`AdminValidCreateActionArgs`). It comes from the originator argument,
    never from action fields.
  - An admin action keeps a minimal funding plan: no change-pool growth
    (`targetNetCount`), no surplus shaping, no migration inputs, and a first
    change output that takes the surplus as it is. A host that approves an
    exact input set (a vault spend, for example) keeps it exact.
- `StorageProvider.validateResolvedActionInput` (optional,
  `ValidateResolvedActionInput`): called for each `createAction` input after its
  source output is resolved from authenticated storage or verified BEEF. Throw
  to refuse the action.
- `StorageProviderOptions.refuseOfflineNosendAbort` (default false): when true,
  `abortAction` refuses to invalidate a signed nosend action while the chain
  service gives no answer, and asks for a retry. The default keeps the offline
  fallback and its `abortAction-offline-fallback` note.
- `completeSignedTransaction` awaits `keyDeriver.derivePrivateKeys`, so a batch
  deriver may answer with a Promise (a native or off-thread deriver). The
  signing guard runs again after it.

Add optional awaited host persistence, serialized profile activation and snapshot
restore, and signed checkpoints for UMP updates. The built-in interactor holds
wallet and overlay submission until the signed receipt is durable. A lost receipt
can be reconstructed from the original signed Toolbox action after restart.
Recovering an interrupted phone change lets WAB finalize the original rotation. Snapshot,
BRC-100 and UMP wire formats are unchanged. See Optional durable profile state
in the README for adoption and recovery guidance.

- Bound the Wallet Storage Monitor’s status, proof, and reorg review work so
  other tasks can continue. Resume ARC events from the last durably handled
  event and reconcile exact outpoints when a confirmed spender has a verified
  Merkle proof and the local primary epoch. Normal Knex migrations install
  bounded checkpoint and receipt storage and retain eligible legacy evidence.

# 2.17.0 — published

Fix `listCertificates` totals for paged IndexedDB results. Non-empty final pages
report offset plus page length; full pages and empty later pages use an unpaged
count with the same user, deletion, type and certifier filters. SQL aggregate
hardening and packed/native hydration remain intact. No API, wire or schema
migration is needed; upgrade the local storage package or remote Storage service
to receive the corrected totals.

- Add optional `actionBatchMode` to Node and browser setup-factory arguments and
  forward it to the existing Wallet controller. Explicit `legacy` selects
  per-action persistence for callers that broadcast their own `noSend`
  transactions; omission keeps `auto` and its existing negotiation and fallback.
- Preserve root-key selection, active/backup storage, service configuration,
  privileged-key lookup and script verification when Node `Setup.createWallet`
  delegates to `SetupClient.createWallet`.
- Keep core, client and mobile package versions aligned with the existing nested
  package policy. The mobile entry point does not expose the setup factories;
  its existing Wallet construction and default action-batch mode remain unchanged.

Fix permission-module action spending calculations to use the transformed inputs
and outputs sent to the wallet. Preserve caller input descriptions by outpoint
when modules reorder inputs, and output descriptions by their retained metadata,
so spending-authorization line items retain the correct attribution. Amount
validation, recipient verification and storage service-charge checks remain
unchanged. No consumer or data migration is needed.

This is a minor release for the additive public factory option. Existing callers
need no migration. No wire or schema change is introduced, and previously
uncommitted in-memory batches are not recovered by selecting a different mode.
Publication and service or application upgrades remain separate actions.

# 2.16.0 — published 2026-11-13

Reuse the existing bounded identity-group packet writer for direct local-to-remote
journal uploads. Small per-change notifications share up to 128 identities/one
MiB per packet, as archive capture already does. Callback cells are detached
before asynchronous flushing. Wire format, financial ACKs and source fences
remain unchanged; no new retry protocol or migration.

Raise default local retained-view lifetime from five minutes to one hour for real
bulk reconciliation. Promote up to sixteen changes per existing bounded journal
step instead of one, reducing remote promotion round trips. Explicit lifetimes and the existing one-hour maximum retain
their expiry enforcement. Existing remote archive negotiation remains explicit.
Raise the default pre-authentication IP allowance from 300 to 3,000 requests per
minute so an ordinary multi-step handoff can complete without artificial throttling.
Explicit overrides, identity limits and concurrency admission remain enforced.

Raise the conservative raw-frame allocation estimate to the existing 16 MiB
working allowance. Padded per-cell estimates no longer reject valid populated
pages that fit the actual encoded-frame bound. No retry or page-splitting layer,
wire/schema migration, ownership or integrity-check change.

Negotiate an optional journal frame/prefix pair read to reduce HTTP round trips.
Both original packets share the existing 1 MiB page budget and retain independent
receipt hashes, request ownership, expiry and cancellation checks. Peers without
the additive setting retain individual reads; valid pairs that exceed the shared
budget use that same fallback. No persisted schema or packet-format migration is
required. Deploy serving pools homogeneously before advertising the setting.

Batch fresh MySQL journal-destination schema metadata reads to avoid one SQL
round trip per table and index during archive requests. Complete table, column,
constraint, index, trigger and quota validation remains uncached and fail closed.
No protocol, schema, ownership, resource limit or deadline changes.

Fix certificate pagination found during populated TTN qualification: aggregate
counts discard page offset/limit, preserve ownership/type/issuer filters, and
later short or empty certificate pages retain the full matching total. No schema
or wire migration is required.

Includes the reviewed PR1492 strict-framing compatibility correction for ordinary
legacy AtomicBEEF imports. Canonical bytes reach existing receipt and authorized
writer admission without changing PR569 archive, journal or handoff contracts.
Public 2.15.3 publication and this private staging image remain separate.

Combines current main (including SDK 4.0.1 hotfix compatibility) with PR #569. Retains the published numeric wallet wire format, additive payment transport and archive/primary-handoff APIs. Publication is a separate release action.

## Held #569 implementation candidate — unreleased

- Validate or repair selected funding proofs before returning input BEEF to the
  signer. Unavailable canonical evidence retains typed errors and ordinary
  failed-allocation cleanup. Preserve all external SDK root export identities
  in the mobile forwarding bridge. No schema, wire or resource-limit change.

TTN now supports authenticated snapshot archives, row/field journal archives and the dependent remote primary handoff. Producers, stored-artifact readers and full/mobile clients preserve the literal `ttn` binding; cross-network artifacts still refuse. Existing main/test bytes, protocol versions and resource bounds are unchanged. MySQL receives the forward-only32-to64 archive packet-label migration, with capability admission checking the physical width; existing rows/charset/collation and SQLite/native DDL are preserved. No consumer migration is required; every archive/handoff participant must advertise compatible support.

WAL recovery copies now finish through the pinned SQLite engine's rollback journal before frozen comparison opens the new scratch. The original retained source snapshot, physical/working quotas, operation deadline and financial expiry remain enforced. No WAL/SHM allowance, immutable-open shortcut, API, wire, persisted schema or native ABI change; complete platform and expired-recovery qualification remains required.

Proof inventory drains complete page-history reconstruction before reserving its separate proof scratch frame. Both phases retain the same actual borrowed native transaction, shared working owner, fresh source/schema and complete byte/cache checks. The fixed original allocation ceiling and all financial and operation deadlines remain unchanged. No API, wire, persisted schema, native ABI or consumer migration; complete expired-recovery qualification remains required.

Read-only original proof-field comparison now uses the actual bounded operation owner, including a frozen recovery copy after the immutable import deadline. Complete original byte/hash comparison, genuine source and borrowed-read ownership, cancellation, working charges and financial expiry remain enforced. No public API, wire, schema, native ABI or resource-limit migration; complete composed recovery qualification remains required.

Read-only native merge-target alias lookup now uses the exact borrowed transaction of its actual bounded operation owner, including frozen recovery after original import expiry. Original financial admission, query-only mode, complete receipt, journal/schema/row/mapping checks and all limits remain unchanged. No public API, wire, schema or native ABI migration; complete expired-recovery qualification remains required.

Read-only native merge-page history follows the actual bounded operation owner, including a fresh frozen recovery copy after original import expiry. Historical writer and checkpoint timestamps remain bounded by the immutable original admission. Comparison never renews financial import authority; current owner, seal, schema, page-chain and charge checks remain required. No API, wire, schema, native ABI or resource-limit migration; complete recovery qualification remains required.

Expired native recovery translates the original import journal's physical
destination address only after the actual frozen copy matches the complete
original image. The original admitted preview remains bound; every current
schema, clock, profile and semantic check is retained. Real UTC expiry fixtures
recheck the clock after early timer wakeups without renewing any deadline.
No API, wire, schema or native ABI migration; full recovery qualification remains.

Native merge-history scope admits other original user profiles while retaining
the exact selected-user check and complete independent user inventory. Source
index validation shares virtual-table reads across all thirteen original
indexes in one fresh scalar query, fitting the original native heap without
removing any schema, uniqueness, nullability, ordering, collation or shadow
check. Snapshot definitions use bounded exact type/name/SQL tuple comparisons.
Fresh source-identity index metadata groups span tables within the original
sixteen-name ceiling, preserving invalid-layout refusal ordering and retaining
no schema verdict between constructions.
No API, schema, native ABI or resource limit changes; full qualification remains
required.

Journal maintenance configuration composes policy and epoch from one fresh,
complete generation validation per call. Subsequent writers retain their
independent physical and generation checks. The three native user-date cases
explicitly author their intended source timestamp after actual activation, so
older, equal and newer header policies are all exercised independently of the
current UTC date. Original cases, limits and production timestamp policy remain.

Current journal-source checks read profile metadata after complete generation
validation in the same SQL transaction. Delta and field pages retain their
private index metadata from the original pinned view, while fresh current
generation, profile, primary, receipt and expiry checks still bracket every
bounded read. No schema verdict survives a current transaction, and the
original operation deadlines remain unchanged.

Transactional index-state reads construct and fully validate their own fresh
source plan in the same pinned transaction. Supplied plans and unpinned reads
retain their independent source comparison; no validation result is cached
between operations. Complete physical definitions, reserved inventories,
source binding, progress and publication checks remain required.

Registered journal bootstrap verifies each current generation inside its own
original page transaction before metadata changes. MySQL still locks its clock
before opening a consistent read view; SQLite rejects schema drift before its
cursor advances. Each original bounded page, commit and row allowance remains.

Knex source options, certificate finder ordering and fresh native context checks
now have private helpers with unchanged statements. Source-bound mutation
execution can schedule those helpers separately within the existing job limit;
the complete current-source mutant inventory and original test selection remain.

All five private SQLite pool factories close their actual raw connection if setup fails before Knex pool ownership. Failed raw or pool teardown retains the original setup and cleanup causes and concrete retry owners; each independent cleanup still runs before any directory deletion. Private quarantine append and validation also refuse a physically closed writer, including an empty append. Valid data, API, schema, deadline and resource limits are unchanged.

Journal identity validation receives detached reference and association DATA, so callback edits cannot rewrite the original validated source identity during persistence. No API or schema migration is required.

The internal native field preparer now accepts actual issued authenticated field frames. A matching native SEALED content version is independently rehashed under its actual producer and lifetime before reuse, avoiding another payload download; a miss retains source hash/replay and stored EOF verification. Cached TEXT also decodes actual target bytes to EOF. Status I/O stays outside native writers, and copied frames or ordinary SQL connections cannot enroll as native producers. The new genuine native/HTTP rollback and reuse case is authored but unexecuted; target financial merge/ordinary-store cache integration, remote primary handoff and full qualification remain incomplete.

The candidate now exposes separately negotiated authenticated journal field artifacts to full and mobile clients. The version-four offered tuple binds its actual durable reservation, nonce, deadline and lower bound; metadata reads skip payload downloads and bounded extents verify their original artifact/frame ownership and packet integrity. The source hashes and deduplicates fields, captures streamed notification identities and physically closes before READY. Existing row/version-three APIs, authentication and resource limits remain. Target-owned verified cache/semantic promotion and full remote primary handoff still require integration; whole-system qualification remains pending.

Journal capture now separates large binary/TEXT metadata from <=64KiB retained-view extents and connects those extents to verified native content staging/reuse. Legacy full-row capture charges and hydrates native logical fields; exact SQL text retains leading U+FEFF. Remote field transfer/promotion and primary handoff remain incomplete, and full qualification is pending. No wire/schema/native ABI/resource-default migration is introduced by this internal connection.

Private current structured indexes retain actual owner, original expiry/cancellation and complete physical filesystem checks around every temporary-index operation. Fresh native source/schema/seal/binding checks remain around each native range read, index issuance and final callback completion. The originally validated physical ceiling is retained as numeric resource DATA; no schema verdict or source grant is cached. This removes redundant native SQL around derived filesystem metadata while retaining source-change rejection before a callback result can escape. Genuine native regressions cover independent index bytes/entries, actual source mutation/readback, cancellation and cleanup. Complete performance and system qualification remain required.

Private derived TEXT comparisons now retain two fresh complete schema boundaries per original 16 KiB read transaction. Nested metadata and extent reads use the same private query-only DATA primitives; both versions still read and hash to EOF, with unchanged byte comparison, ownership, cancellation and erasure checks. A genuine native regression reproduces eighteen schema traversals on the previous implementation and requires six across three bounded windows. Full-system and performance qualification remain open.

Private current structured reads now perform their complete fresh schema, authenticated source, binding, physical-budget and lifetime checks at both operation boundaries. Nested packed TEXT descriptor/extent reads use identical DATA primitives restricted to the actual private query-only transaction, avoiding four redundant full schema traversals per range. Default, mutable, published and retired-source helpers retain their original fresh checks. Actual row/version metadata, chunk hashes, geometry, cancellation, erasure and actor checks are unchanged; no schema verdict or transferable grant is cached. A real native regression checks exact bytes, two boundary comparisons and forged/writer/expired-lease refusal; the unchanged implementation reproduces six comparisons. Full programme performance and system qualification remain required.

Native whole-program measurement supplies the low-level portable exporter with its own actual query-only reader, keeping the serving pool available for foreground reads and writes. The fixture owns reader cleanup before setup and source cleanup before streaming; query observation includes both original one-connection pools. Native pins, exporter contracts, pool sizes, timeouts and performance/negative limits are unchanged. The failed shared-pool measurement remains evidence; complete performance and system qualification are still required.

Native prepared-field, import-journal family and snapshot-destination schema verification now compare complete exact SQL in fresh batches of at most 32 definitions and 32 KiB of bindings. A single longer definition retains its original individual query. Packed/baseline definitions, immutable prefixes and authenticated seals use tuple lookups rather than repeated OR expressions; SQL remains a byte-exact BLOB comparison, with a separate exact NULL-index branch. NULL implicit indexes, attached-table membership, full-family counts, actual owner checks and original refusal errors remain enforced; no schema verdict is cached. Genuine SQLite and native regressions cover bounded packets, altered or missing definitions, extra objects and rollback. This is an implementation correction; complete native performance and full-system qualification remain required.

Independent packed IndexedDB metadata reads now queue together in the same actual transaction, with at most five requests per group. Every request drains before results are validated, and failures retain their original request order. Snapshot observer construction builds its two fixed SQL variants from one fresh column and native-family inventory; local packed-layout and prepared-field checks combine their original exact comparisons into fresh scalar queries. No observations or admission results persist across calls. Actual query-only native TEXT readers resolve the physical wallet key and descriptor contents within one fresh complete schema validation; writable transactions retain their existing independent checks. Native BLOB/TEXT extents retain exact descriptor comparisons before and after their bytes under one fresh schema comparison in the actual read-only main view. The baseline source uses those owning extent checks instead of duplicating their length queries; original cancellation, resource accounting, hashes and zeroing remain enforced. Candidate progress and observer planning use the complete binary inspection already performed by required TEXT validation in that same call; binary-only observer layouts keep a fresh complete fallback. Native journal generations compare every owned definition inside SQLite using the same bounded exact batches; source JSON retains its original full-catalog count and binding while avoiding a second transfer of independently checked journal SQL. Longer definitions keep the original bounded-transfer fallback. Current native source point, change and tombstone reads keep both fresh clock observations inside the actual immutable source view without rebuilding its already verified schema. Every new source factory, full public reader, mutable transaction and retired view retains complete schema verification; internal DATA readers refuse writer connections. The private native runner composes fresh status and its bounded step within one actual merge I/O owner, retaining every original step and final inventory check while avoiding a duplicate complete candidate scope. No caller can supply or reuse status. Native field commits recheck original source expiry after the final checkpoint/content writes, before the transaction commits; expiry rolls back effects, mappings and checkpoint together. Persisted schemas, generated observer SQL, public interfaces and original test/resource limits are unchanged; no migration is required.

Candidate-journal admission also preserves the exact optional prior-import point guard. Installation and verification share its existing SQL bytes, type, name and attached table; same-name replacements and unrelated objects still refuse. Genuine native composition, rollback and altered-guard regressions cover the integration correction. Base definitions, three bounded catalog queries, native pins, resource limits and durable checkpoints remain unchanged.

- Current-source facade operations read and validate the generation clock on every call within their original retained query-only snapshot. The issuer-only factory verifies the complete schema before issuing that private, non-escaping view. Each new view, mutable transaction and retired-source read retains full schema verification; no global verdict cache or copyable authority flag is introduced. Native regressions cover actual repeated-read query counts, escaped facades after closure, changed later schemas and restoration. Private candidate-journal admission also counts every object attached to its two tables while preserving its exact definitions, implicit index and three bounded catalog queries. All original lifetimes, physical/working/IPC limits, source/primary fences, checkpoints and negative controls remain.

- Native baseline generation verification uses the existing packed-schema dispatch envelope of at most 32 definitions and 32 KiB of fixed source bindings per query. Candidate-journal verification compares its nine original definitions in one fresh bounded scalar query. Both retain complete exact SQL/type/name comparisons, unique-name counts, family and implicit-index checks, and actual transaction admission on every call. The original 65,537-byte native frame floor, DDL, executable pins, production defaults, row checkpoints, expiry and negative controls are unchanged; query packing retains no reusable schema verdict. Genuine query-packet and missing/changed-trigger, extra-index and rollback regressions cover the change. Full original native programme performance remains subject to qualification.

- Consume the existing prior-import row/operation allowance with original per-row checkpoints and field drainage. Amortize native prior-import schema comparisons while retaining complete fresh exact-definition, family/index and owner checks; preserve original limits and error behavior.

- Use the admitted native COPY row budget across top-level and parent rows, with finite empty-family traversal and original per-record journal commits, source coherence, lifetime and resource guards. Add a genuine stored-row batching and physical-reopen regression while retaining all original native cases. No schema, wire, production limit or API migration; whole-programme validation remains pending.

- Retain bounded catalog-only read checks for both simple counts and fresh aggregate field-schema verification, including the complete five-field aggregate inventory and one-row limit. Data-row counts remain forbidden by the original authenticated reader test.

- Apply measured provisional Metro15percent and Hermes25percent artifact allowances with retained baselines, exact job/source, owner and post-goal review/removal metadata. Preserve namespace, source maps/licenses, compiler settings and native/production/runtime/negative limits; no platform or physical-device proof is inferred. Give the compiler image a non-root fallback while retaining its existing explicit caller UID/GID.

- State canonical key/name ordering explicitly as UTF-16 code units, preserving prior bytes and relationships. Keep correlated action table/value types explicit and avoid forwarding unrelated array callback arguments to fixture DDL generation. No API, schema, wire or production default migration.

- Pack archive table fragments within the existing chunk ceiling, preserve header backpressure/emitted-buffer ownership and raw-byte quotas, and enroll the factored SQL comparator/regression in its existing mutation target. Retain portable benchmark reservations before assertions. Use measured fixed positive fixture admissions (portable import 240 seconds; native full-programme setup/phases 540 seconds, case 570), preserving original export/native phase, memory, foreground and negative controls. Failed samples remain evidence; no production default, wire or schema migration. Full qualification remains pending.

- Private binary, structured JSON, canonical JSON and text field schemas now compare their complete original tables, primary indexes, prefix guards and optional authenticated seals in one fresh bounded scalar query per family. This replaces repeated catalog dispatches without caching a verdict, changing DDL or relaxing any caller ownership, expiry, quota or tampering check. The original 10000-label import independently exhausted its 120-second owner on the previous implementation; complete performance and native qualification of this correction remain required.

- The complete native candidate-schema success fixtures admit 5 MiB after the ordinary 4 MiB fixture reproduced native SQLITE_FULL during trigger installation. Both ordinary and local variants retain real 4 MiB exhaustion tests, all schema/policy/generation/re-entry checks and their original 30-second case guards. Production quota defaults and native enforcement are unchanged.

- On Ubuntu with restricted user namespaces, pinned Chrome for Testing delivery installs a temporary AppArmor attachment for that exact verified executable path. Chrome retains its original sandbox flags and the global user-namespace restriction is unchanged. An always-run CI cleanup step removes and verifies absence of its own attachment, including setup and environment-handoff failure cleanup. Delivery and blank-page startup evidence do not qualify the full native browser program. The complete HTTP benchmark owns serving sockets before the first authenticated client request, preserving the real post-commit disconnect and independent durable recovery oracles.

- Post-import native recovery includes all34 retained local families after main added internalize_receipts, keeping every existing family comparison. Nested history spelling reuses the original projection scratch after its selection banks drain: the retained output plus two note-spelling banks stay inside its existing six-bank byte ceiling. The outer source keeps its original two grammar indexes; no index-count, temporary-byte, owner, deadline or production default is enlarged. Complete original occupied-customer, cleanup/retry and history oracles remain required.

- SQLite journal bootstrap now preserves the existing signed sync-state key domain, including negative and zero physical/profile keys and resumed page cursors, matching the installed observers. Other entity keys remain positive and MySQL retains unsigned keys. No DDL, ABI, wire format, production quota or default changes. Full native metadata and independent cross-page signed-key regressions remain required qualification evidence.

- Populated private-native journal initialization now completes the existing 1,000-record allowance across all seventeen streams: each nonempty page consumes admitted records and each stream needs a terminal empty page. The finite progress guard preserves the original record quota, native expiry and generation checks, and rejects invalidated bootstrap state. Fresh packed-schema comparisons group at most 32 definitions within 32 KiB of source bindings; an existing longer definition retains its individual query. Exact SQL bytes, family/layout checks and original native frame limits remain, with no cached verdict. Whole-system performance and supported-platform qualification remain open. Native source-copy qualification preserves all eight original Linux installer cases in a mandatory privileged partition, with full report validation and merged coverage. Fixture and benchmark corrections retain original datasets, quota refusals, independent byte checks and genuine foreground roles.

- Qualification test guards preserve the existing inner budgets: the three private Knex staging properties retain fast-check's 150-second failure limit, all 300 schedules and their fixed seed, with a 180-second Jest guard for completion and cleanup. The native legacy-spelling case uses the same 180-second outer guard as checkpoint-delta, while its original 120-second native and 180-second staging lifetimes, both complete passes and two-index drainage remain unchanged. Occupied packed-journal wrappers explicitly assert successful completion of their full independent oracles. These changes do not alter production limits or establish whole-system qualification.

- Route original authenticated native structured-source completion through its verified read mode, preserving every owner/seal/archive/slot/expiry check. Cover original structured bytes and closed-owner refusal, and observe the allocation-regression source refusal at its original boundary.

- Select finite per-scenario native candidate test fixture lifetimes with measured setup/copy headroom and separate cleanup allowance. Preserve all original cases, real expiry checks, read choices, operation counts and production defaults; complete system qualification remains required.

- Align genuine native qualification scalar/closed-installer fixtures and measured finite SQL observation bounds; select a bounded local-schema physical allowance while retaining the real smaller-quota refusal and every production default.

- Align native streamed integration test outer guards with the existing 180-second fixture lifetime plus bounded physical-owner cleanup; retain all data, assertions, operation deadlines and production defaults.

- Private publication and profile-mode regressions match the current filesystem guard error while independently checking the actual restricted mode and unchanged exact device/inode. Copied-root and physical-lease regressions match the current ownership guard. All original refusal, descriptor-close, payload, copy and retirement assertions remain; production guards and defaults are unchanged.

- Integration test fixtures retain exact binary descriptors while keeping read observations outside descriptor data. Authorization query fixtures exercise the coherent read and packed-text query seams with the original authenticated ownership predicate and pagination. Schema-definition tests verify bounded name/SQL projections, exact ordered type/name pairs and each page limit. Complete native allocation/resume workflows explicitly select the existing 16 KiB read option; 1 KiB defaults, original finite owners and all independent data/rollback/custody assertions remain. The occupied IndexedDB request component uses its existing 120-second verifier window with 30 seconds of outer cleanup allowance. No production behavior, default, wire/schema, API or resource limit changes; full-system qualification remains pending.

- Authenticated import regression tests retain the physical oversized-row extent refusal before payload loading using a genuine owned provisional store, and separately prove sealed-row mutation rejection with unchanged authenticated reads. Indexed data reads still prohibit OFFSET and data aggregates; only bounded SQLite catalog seal checks are admitted. The complete native checkpoint-delta regression uses the existing 180-second fixture lifetime as its outer test guard, preserving the original residual native and staging deadlines, all fields, maps, unknown members, bytes and allocation checks. No production behavior, default or limit changes; full-system qualification remains pending.

- Compile and launch the original staging ownership and crash-resume child fixtures
  from the wallet build, preserving real kernel-lock and crash-prefix checks.
  Align the full allocation refusal test guard with the existing fixture lifetime;
  original memory limits, ownership expiry and production defaults remain unchanged.

- Preserve all native field-window positive and negative contracts while isolating
  fatal physical-length probes in fresh retained views under the original deadline.
  Verify original read/closed/close error identity and physical cleanup; production
  snapshot retirement and every original fixture/case/resource limit are unchanged.

- Streamed scalar TEXT checks its following row delimiter before finishing a provisional field. Reader-only snapshot peers refuse destination operations through the existing negotiation error even with absent source/session DATA; valid source/page DATA remain detached before asynchronous work. The field-policy success fixture uses a valid sync-state status and retains independent invalid-status rejection. No consumer migration, archive-format, resource-default or capability expansion.

- Preserve PostgreSQL journal migration no-ops during explicit data deletion by retaining the existing dialect guard on both rollback callbacks; SQLite/MySQL cleanup and normal downgrade refusals remain. Add a real callback regression rejecting snapshot SQL/connection acquisition on PostgreSQL. Complete native restore success setup explicitly admits 8 MiB while small defaults/negative controls remain; the schema batching oracle selects the actual settings UPDATE observer and retains exact byte/order/rollback/resource assertions. No public API, data-format, schema or production resource migration is introduced. Full system qualification remains open.

- Give the complete native MySQL certificate qualification group a bounded 90-second allowance, based on its 34.4-second local duration and approximately twofold hosted slowdown in the preceding groups. Other eight groups retain 60 seconds; all cases, assertions, deterministic property seed, readiness/CLI/output bounds and resource caps remain. Correct the launcher regression to expect the already-existing 2 GiB fixture memory cap. No production algorithm, timeout, protocol or sizing change is introduced; full system qualification remains open.

- The browser Argon2id installer and qualification bootstrap admit only native dedicated-worker channel events (empty origin, null source and trusted browser dispatch). Rejected channel metadata closes the owned worker before request derivation or bootstrap installation. Rejection regressions and real worker metadata assertions preserve the existing KDF, NFC, cancellation, transfer protocol and deadlines. No hosting-domain allowlist, consumer migration, cryptographic parameter or resource-limit change is introduced. Complete system qualification remains open.

- The complete canonical migration regression fixture explicitly admits 8 MiB of aggregate physical storage, preserving 64 KiB row and working-allocation ceilings. Its measured empty main database is 1,503,232 bytes; the actual small 4 MiB fixture limits the main database to 336 pages (1,376,256 bytes) after its unchanged three-image recovery reservation. An independent control compares both real page ceilings and verifies the complete schema fits the larger bounded allowance with recovery headroom. Original migration algorithms, exact DDL/names/callbacks/configs, selected rollback/replacement retry and case deadlines remain unchanged. The small default and exhaustion controls remain 4 MiB. This is an empty-schema test allowance; production data, concurrency and recovery peaks still require qualification. No production default or native resource formula is changed.

- PushDrop infers the actual getPublicKey/createSignature wallet capability through a generic parameter while defaulting to WalletInterface for existing full-wallet annotations and public wallet access. Constructor and method runtime bodies/defaults are unchanged, and emitted JavaScript remains byte-identical. Actual ProtoWallet and full-wallet declaration checks cover both forms without casts or invented wallet methods; the original six script tests remain intact alongside two appended regressions. SDK output propagation and release ownership are coordinated separately; full program qualification remains pending.

- Native local-baseline generation checks now compare every selected definition in fresh SQLite queries containing at most eight definitions and 8KiB of definition bindings, plus the fixed scalar LIMIT; an existing longer definition retains its individual query. Exact SQL bytes, complete family counts and primary-index checks remain. Both total and distinct-name counts prevent a duplicate from masking a missing object, and the actual current native actor is rechecked while assembling and executing each batch. No schema verdict is cached, no definition or limit changes, and the original error identity is retained. Full composed bootstrap and system qualification remain pending.

- Small snapshot-journal schema rows now transfer their exact type, name, table and SQL bytes together with their lengths in one at-most-16KiB BLOB response. Larger rows retain the original individual bounded chunks and strict UTF-8 decoding. Every invocation reads the actual retained schema view; original per-definition, name, complete source JSON and object-count bounds, NULL SQL and ordering remain unchanged. This reduces measured repeated metadata round trips without caching schema verdicts or raising resource limits. Full native bootstrap and system qualification remain pending.

- Keep an actual supplied published-wallet transaction for journal verification; native and ordinary roots retain their original transaction creation path. Nested children never inherit copy/native membership. Full system qualification remains pending.

- Verify occupied compact import metadata in actual read-only published copies while retaining native-only fresh creation, exact complete schemas and current actor checks. Ordinary transactions and altered/extra/temporary families refuse. Full system qualification remains pending.

- Persist structured resource limits without serializing live allocation owners; retain the original ceiling and use one actual owner throughout each finite publication inventory. Reject serialized owners and widened bounds. Full system qualification remains pending.

- Preserve inert signed syncStateId coordinates when inspecting native packed TEXT instead of requiring a remapped entity ID.

- Require the exact ISO-text timestamps written by the SQLite restore provider when inspecting complete private and copied native inventories.

- Reduce fresh native identity witness helper definitions by omitting primary-key self-assignments already implied by the BINARY non-NULL conflict key. Retain all nonkey change checks, nested UPSERT behavior and complete occupied observer families. Native capacity and full #544 qualification remain pending.

- Declare the concrete wallet internalization result already returned, retaining SDK compatibility and runtime behavior. Fresh empty private local-packed profiles reuse the canonical composite spentBy cleanup index after exact in-transaction inspection; ordinary/occupied indexes and original physical rowids remain unchanged. Full native capacity and #544 qualification remain pending.

- Complete the wallet script-verifier capability contract for SDK whole-transaction-only backends and retain JavaScript per-input fallback and diagnostics without requiring an unavailable `verifySpend` method. Existing per-input and hybrid backends remain compatible; no wire or storage migration is required. Full #544 qualification remains pending.

# wallet-toolbox Significant Changes History

This document captures the history of significant changes to the wallet-toolbox repository.
The git commit history contains the details but is unable to draw
attention to changes that materially alter behavior or extend functionality.

## wallet-toolbox 3.2.1

- Keeps completed wallet actions visible as completed when a newer copy of the same transaction lacks the local proof. When older actions share a transaction ID, sync uses the matching original reference and rejects ambiguous records or conflicting outputs before advancing the page. An unavailable backup can be retried without disconnecting a working primary.

  Migration: No consumer migration is required.

- Resume owned incomplete-profile retirement after a filesystem failure removes only part of its catalog or wallet files. Persist the original physical identity before deletion, retain the inventory charge until cleanup finishes, and keep the owner kernel until all payload files are removed. A fresh process can finish the exact tracked retirement without reopening or recreating the removed catalog.

  Migration: No schema migration is required. The existing bounded inventory receipt gains optional retirement metadata when deletion starts. Normal profile opening and activation stay unchanged. Existing damaged retirements without a durable original receipt remain unavailable for automatic deletion and require independent recovery evidence.

- Recognizes a repeated wallet payment after an exact restore retains multiple history references to one proven deposit. Matching an existing receipt preserves the original outputs and adds no new credit. Existing owned outpoints prevent another credit even when the restored transaction has no transaction ID.

  Migration: No consumer migration is required. Keep the original receipt when reconciling an ambiguous payment.

- Matches a single historical transaction during backup sync even when two copies use different action references and different capitalization of the same hexadecimal transaction ID. Conflicting matches stop the merge before another action or output is inserted.

  Migration: SQL and IndexedDB reuse their existing output identity indexes; no new schema migration is needed. Wallet rows, unique constraints and existing snapshot source bindings are preserved. Reconcile existing duplicates before resuming a backup.

- Adds optional provider-negotiated wallet sessions so applications can keep consequential operations on the profile and network the user reviewed. Sessions capture a concrete profile wallet, retain normal permissions, and refuse stale dispatch without falling back to an unbound wallet. A bounded provider registry and HTTP, direct browser, and React Native transport support are included.
  
  The Wallet Toolbox mobile build forwards the added public session exports from its peer SDK, retaining the original ESM and CommonJS objects and full runtime export parity.

  Migration: No migration is required for ordinary BRC-100 calls or existing wallet implementations. Applications may explicitly request `WalletClient.bindSession` and handle unsupported providers before starting a consequential operation. Wallet providers adopting the extension must bind the captured permission layer through its concrete wallet dispatch.

## wallet-toolbox 3.2.0

- Adds a final verdict to the transaction dispute signal. A dispute over an input (`doubleSpend` or `missingInputs`) now has an end state when the wallet's transaction lost: the monitor declares the rejection final when another transaction that spends one of the same inputs is mined at least 100 blocks deep. The new monitor task `TaskFinalizeDisputes` proves the verdict itself. It takes the stored `competingTxs` and the script history of each input only as candidates. It checks that the bytes of a candidate hash to its txid and spend an input of the disputed transaction. It accepts the block of the candidate only with a Merkle proof that the wallet's own chain tracker authenticates, and computes the depth from the chain tip of that chain tracker. The block that holds the transaction counts as depth 1.
  
  The verdict is a new dispute record with `final: true` and `winnerTxid`. `TransactionDispute` has the matching optional fields, and `winnerTxid` is the first of `competingTxs`. The reason of a final dispute is `doubleSpend`, also for a dispute that began as `missingInputs`, because the wallet then holds proof that another transaction spent an input. `onTransactionDisputed` fires once more with the final dispute, after the durable write, and `Wallet.listTransactionDisputes` returns it. A record without the new fields reads as not final. The request status does not change.
  
  After a final verdict the monitor does not report the rejection again. The double spend review restores a final request only when a service reports its transaction as mined, and `TaskUnFail` then needs a valid proof; a review that finds no proof returns the request to `invalid` without a second report. The bounded dispute scan continues polling invalid input disputes, including final ones. A mined status triggers a fresh proof check without a push event or manual reset. An unavailable or rejected proof leaves the existing verdict in place. The depth is practical finality, not proof: a valid proof of the wallet's own transaction still restores it after a final verdict, and `onTransactionProven` fires for its txid.
  
  `MonitorOptions.disputeFinalDepth` changes the depth. The default is `DEFAULT_DISPUTE_FINAL_DEPTH`, which is 100. The default, multi-user and manual task lists of the Monitor include `TaskFinalizeDisputes`. Each run reads one page of rejected requests and examines at most 10 input disputes, including proof retries.

  Migration: No consumer migration is required. An application that shows a warning for a dispute can read `final` to tell the user that the transaction lost, and `winnerTxid` to name the transaction that won. An application that ignores the new fields sees one more `onTransactionDisputed` call for the txid, with the same txid and the reason `doubleSpend`. An application that builds its own Monitor task list adds `new TaskFinalizeDisputes(monitor)` to get final verdicts.

- Adds WalletServicesOptions.whatsOnChainConfig, so a wallet host can set the API base URL, HTTP client, request timeout and request gate of the WhatsOnChain provider that Services builds, without writing to Services internals. The provider configuration also accepts url, which requires HTTPS except on localhost, and gateEveryRequest, which makes every WhatsOnChain request start, retries included, wait on the request gate with or without an API key. Without these options, endpoints and pacing are unchanged.

  Migration: No consumer migration is required: the options are additive and default to the current behavior. A host that sets properties on services.whatsonchain after construction can pass whatsOnChainConfig instead.

## wallet-toolbox 3.1.0

- Wallet permission modules can register request-local cleanup for rejected fee funding. A 1Color transfer can use its inputs again after a definite pre-sign funding rejection. Other transfers and uncertain results keep their reservations.

  Migration: No migration is required. Update both packages to use the recovery behavior. Existing modules and older hosts can continue using the previous hooks.

## wallet-toolbox 3.0.2

- Fixes IndexedDB output listings that omitted requested locking scripts on received basket outputs. Wallets can read and spend those outputs without importing them again.

  Migration: No consumer migration is required.

## wallet-toolbox 3.0.1

- Reduces wallet monitor stalls when a proof check replays a long transaction history. Merging a proof observation preserves concurrent notes, duplicate handling and ordering.

  Migration: No consumer migration is required.

## wallet-toolbox 3.0.0

- @bsv/sdk: KeyDeriverApi.derivePrivateKeys stays synchronous and returns PrivateKey[]. An optional derivePrivateKeysAsync lane is added for a native or off-thread batch deriver. CachedKeyDeriver.derivePrivateKeysAsync caches keys only after that promise fulfills; a rejection is not cached. The concrete KeyDeriver.derivePrivateKeys stays synchronous. @bsv/wallet-toolbox: the admin-originator hooks work on the default auto action-batch path. validateResolvedActionInput runs for explicit inputs in auto as well as legacy, so a non-admin spend of a protected output is refused in both modes. An admin or hooked child that spends an output still staged in an open batch commits that signed batch before legacy createAction records the spend. If the batch still has an unsigned plan, that child is refused with WERR_INVALID_OPERATION and the workspace is left in place. A joined action declares BEEF-only explicit inputs to extendActionBatch with no new funding reservation, so a storage server that has validateResolvedActionInput refuses them instead of planning the spend without the hook. createAction and listActions validate the raw originator the same way signAction and abortAction do; a scheme, path, or query is rejected, and admin comparison uses the hostname only after that check. After sendWith, the parent output is spent by the child in both legacy and auto. Admin actions keep the minimal funding plan on the batch planner and on legacy createAction, so an exact input set does not gain funding inputs. setAdminOriginator stores the lowercase hostname, ignoring scheme, port, and case. Call originators must already be a hostname with an optional port; port and case still match, and any other host fails closed. AdminValidCreateActionArgs and ValidateResolvedActionInput are exported from the package root. Wallet does not authenticate the originator string: a host that exposes Wallet without WalletPermissionsManager must supply a trustworthy originator, and a storage server must not authorize from the client-asserted isAdminOriginator flag. No wire, BEEF or BRC-100 change.

  Migration: @bsv/sdk: callers of KeyDeriverApi.derivePrivateKeys keep using the synchronous PrivateKey[] result. A native or off-thread deriver implements derivePrivateKeysAsync instead. @bsv/wallet-toolbox: no consumer migration is required. Upgrade clients before or with a storage server that sets validateResolvedActionInput: an older client does not recognize the `resolvedInputHook` refusal, so its auto-mode actions with explicit inputs fail with WERR_INVALID_PARAMETER instead of falling back to legacy createAction. Hosts that expose Wallet without WalletPermissionsManager must pass a trustworthy originator.

- The default remote storage of Setup.createWalletClientNoEnv, Setup.createWalletClient, SetupClient.createWalletClientNoEnv and SetupClient.createWalletClient now points at BSVA's Go wallet storage servers, one per chain: https://go-wallet-us-1.bsvblockchain.tech for 'main', https://go-wallet-testnet-us-1.bsvblockchain.tech for 'test', https://go-wallet-ttn-us-1.bsvblockchain.tech for 'ttn' and https://go-wallet-tstn-us-1.bsvblockchain.tech for 'tstn'. Previously 'main' defaulted to https://storage.babbage.systems and every other chain to https://staging-storage.babbage.systems. That server now runs on Teratestnet, so a testnet wallet built with the default stored its actions against Teratestnet headers and internalizeAction rejected valid testnet payments as invalid AtomicBEEF; BSVA is also moving its wallet infrastructure from the TypeScript to the Go storage server. Chains without a default ('stn', 'regtest', 'mock') throw WERR_INVALID_PARAMETER when storageUrl or endpointUrl is omitted. An explicit URL is used unchanged for every chain.
  
  A Wallet now refuses storage on another chain. When any storage managed by its WalletStorageManager (remote or local, set up by Setup, SetupClient or by hand) reports a chain other than the wallet's, makeAvailable, addWalletStorageProvider or the Wallet constructor throws WERR_NETWORK_CHAIN naming both chains and the storage, before a user is registered on that storage.

  Migration: A wallet that relied on the old default keeps its data on the old server; with the new default it opens an empty wallet on the Go server. To keep using the old server, pass its URL explicitly: storageUrl for createWalletClientNoEnv, endpointUrl for createWalletClient. Use https://storage.babbage.systems for 'main' and https://staging-storage.babbage.systems for 'ttn'. A 'test' wallet that used the old default was on https://staging-storage.babbage.systems, which now runs on Teratestnet; the chain check refuses that server for a 'test' wallet, which now starts on the Go testnet storage. Callers that already pass storageUrl or endpointUrl for a server on the wallet's chain need no change. Code that combined a wallet with storage on another chain now gets WERR_NETWORK_CHAIN and must use storage on the wallet's chain.

- Adds a transaction dispute signal so that a wallet application can warn its user when the network rejects a transaction. The Monitor `onTransactionDisputed` callback fires, after the durable write, when the monitor records a terminal rejection from an Arcade status event or from its status poll. It carries the reason (`doubleSpend`, `missingInputs`, `invalid`, or `ancestorFailed`), the ARC status code, and the competing transaction ids. `doubleSpend` is reported only when the evidence shows that another transaction spent an input; an orphan or missing input rejection is `missingInputs`. `Wallet.listTransactionDisputes` returns the same data from storage after a restart, in pages of at most 100 failed actions, most recently created first; a `limit` or `offset` out of range is an error. It lists rejections by the network only: a transaction that the wallet itself declared invalid, for example for a proof that never arrived, is not a dispute, and neither is a transaction that failed only because of such a parent. A rejection that the broadcast call itself returns still arrives through `onTransactionBroadcasted` or `WERR_REVIEW_ACTIONS`, and the query lists it with the evidence that the broadcast service returned. The monitor stores the `competingTxs` of an Arcade status event with the rejected request.
  
  The code that decides a terminal verdict writes one dispute record into the request history, in the same write: the Arcade status event, the status poll, the broadcast call, and the cascade to pending descendants. The callback and the query return that record. For a request with no record, which is one that a version without records wrote, the query rebuilds the dispute from the older history notes.
  
  A dispute is not final. The monitor reviews a double spend, and a later valid proof can restore the transaction. No callback withdraws a dispute: the transaction leaves `Wallet.listTransactionDisputes` while the review runs, and `onTransactionProven` fires for its txid when a proof arrives. If the review finds no proof, `onTransactionDisputed` fires again with the original rejection.

  Migration: No consumer migration is required. `onTransactionStatusChanged` keeps its behavior. To warn users of a double spend, pass `onTransactionDisputed` in the Monitor options, and call `Wallet.listTransactionDisputes` at startup for each page up to `totalFailedActions`. Clear a warning on `onTransactionProven`, and show it again if `onTransactionDisputed` fires again for the txid.

- MockServices now accepts a transaction that spends two or more outputs of the same unmined parent. Its BEEF hydration built a separate source transaction for each input and filled the ancestors of only the first, so script verification failed for the others with a missing source transaction; inputs that spend the same parent now share one hydrated source.

  Migration: No consumer migration is required.

- The Wallet Toolbox browser client now pins the patched Vite 8.3.8 development tool for local builds and browser checks. Its runtime dependencies and public API are unchanged.

  Migration: No application changes are required. Contributors should reinstall the locked development dependencies before running browser builds.

- The test toolchains use patched Vitest 4.1.12 or 5.1.2 with matching coverage packages. This changes development dependencies only.

  Migration: No application changes are required. Contributors should reinstall the frozen workspace dependencies before running the test suites.

- The mobile build no longer minifies the library output, so local variable and parameter names stay as they are in the source. Internal chunk files also have fixed names without a content hash. A downstream patch (patch-package or pnpm patch) keeps its context and its file path from one release to the next when the code near it does not change. The public API, exports, runtime behavior and source maps are unchanged. The published files are larger, but Metro minifies the application bundle, so the measured Metro size grows by about 0.3 percent.

  Migration: No application changes are required. If you keep a patch against the mobile build, regenerate it once after you update. Later releases keep its context.

- Requires mysql2 3.25.0 or newer, the first release that fixes the SQL injection in GHSA-f763-mv98-7rv9 under the server's NO_BACKSLASH_ESCAPES SQL mode.

  Migration: No API change. If your install selects mysql2 3.26.0 or newer and connects to MySQL 8 without TLS, set serverPublicKey or allowPublicKeyRetrieval on the connection. The earlier range also allowed those releases.

- Restore locking scripts on funding outputs read without scripts, whether the script is stored on the output row or in the source transaction. Restore outputs in sequence so remote and single-connection storage keep their previous request pacing.

  Migration: No migration is required. Funding results now include the existing locking script for the selected output.

- PeerPay can check a recipient inbox before funding and exchange payment notices with wallets using either derivation layout. Relay fees, payment reloads and acknowledgements stay on the selected route. Use listIncomingPaymentsPage to read one authenticated relay page without settling payments or authorizing relay spend. Zero-budget sends and quotes block relay payments even on older SDKs. Live acknowledgements match the original send by ID. A legacy storage switch copies wallet data separately from conditional primary changes on each store.

  Migration: No consumer migration is required. Use preflightPayment before funding and retain its returned host for delivery and recovery. Reopen both stores after an interrupted primary switch. Custom providers need `compareAndSetActive` to change a primary selection during a legacy switch.

- Review exact costs before granting or renewing saved access. Cancel a pending
  prompt by ID before saving starts. Temporary grants settle their prompts when
  access begins. After submission, ending the app session preserves the host's
  save result. Durable spending approvals check the current limit across managers
  using the same wallet. IndexedDB checks existing version 7 layouts and upgrades
  before writing defaults. Certificate reads split batches
  that exceed the packed storage budget. Monitors can require validated ancestor
  proofs and a confirmed reservation for every member of a scheduled group.
  The wallet also rejects malformed sync receipts and checks external inputs at
  the reservation limit.

  Migration: No consumer migration is required. Keep existing IndexedDB names and storage endpoints. Use the optional review callbacks together and reconcile a pending reference before another attempt. Enable requireProvenAncestors only on a monitor with the waiting-send task active and a provider that supports primary write fences. IndexedDB defers strict scheduled sends.

## wallet-toolbox 2.19.1

- Wallet Storage now scopes large shared proof and request scans to the profile being archived. Unrelated profiles no longer consume the page budget for a new journal backup.

  Migration: No database or protocol migration is required. Upgrade the wallet storage provider. Existing archives and receipts retain their original limits.

## wallet-toolbox 2.19.0

- Wallets can gate revealCounterpartyKeyLinkage and revealSpecificKeyLinkage independently. The new optional seekPermissionsForCounterpartyKeyLinkageRevelation and seekPermissionsForSpecificKeyLinkageRevelation flags each follow seekPermissionsForKeyLinkageRevelation when unset, which remains the legacy combined default (true). Counterparty linkage reveals the root ECDH shared secret for a counterparty; specific linkage reveals one per-invoice HMAC. Permission prompts for the two calls use counterpartyLinkageRevelation and specificLinkageRevelation; ensureProtocolPermission still accepts the legacy linkageRevelation usage. Client and mobile builds move in lockstep.

  Migration: No BRC-100 wire or stored-permission migration is required. Existing configs keep today's behavior.

- Spending authorization no longer counts the action being checked twice. A spend that is still within the monthly limit is allowed, including one larger than half of the remaining authorization. Other actions, including other unsigned actions, still count toward the limit.

  Migration: No consumer migration is required. `ensureSpendingAuthorization` and `querySpentSince` accept an optional action reference to omit one stored action from the monthly sum. Existing calls keep working. A spending request includes `actionReference` when a stored action is being authorized; pass that reference to `querySpentSince` to omit it. A query that does not pass the reference counts every labeled action.

- UTXO review no longer fails as inconclusive when keyless WhatsOnChain rate-limits it. Keyless UTXO-status, header and chain-info lookups now share the public-rate scheduler that ChainTracks uses (other WhatsOnChain calls are not paced by it), WhatsOnChain 429 responses are detected by status code and retried with Retry-After or jittered exponential backoff, and a review retries timed-out or failed lookups once in a second pass before reporting them unknown. A lookup that passes its review deadline is cancelled and sends no further requests. Lookups with a WhatsOnChain API key are not paced. Rate limiting never counts as evidence that an output is spent.

  Migration: No consumer migration is required.

- getVersion now advertises wallet capabilities as BRC-263 flags (vendor-major.minor.patch~flags) instead of BRC-205 attributes. WalletPermissionsManager no longer appends attributes, so the strings it produces from a BRC-263 base stay within the 30 bytes that BRC-100 and the SDK enforce; a legacy or out-of-bound underlying string is returned unchanged. The manager sets only the registered flags 0-3, from a new optional PermissionsModule.flags field and from the registered flags of the underlying string, and always returns the normalised form (no trailing A digits, no ~ without a flag). The built-in BRC-177 noSend module sets flag 3 and ColorPermissionModule sets flag 0 (BRC-207 revision 4). A module without flags advertises the flag of each registered BRC-205 attribute in its capabilities (brc207-color=4, brc207-color-attested=1, brc175-offline=2, brc177-nosend=2), so modules written for earlier releases keep their advertisement. A module with both fields advertises a flag only while its capabilities carry the matching attribute, so a host that empties capabilities suppresses the flag too. The toolbox Wallet now reports bsvwt-1.0.0 in place of wallet-brc100-1.0.0, because a vendor that contains a hyphen cannot carry BRC-263 flags. A new withBrc263Flags function is exported. withBrc205Capabilities remains for compatibility and is deprecated. PermissionsModule.capabilities remains as the legacy form that older modules and hosts use.

  Migration: Applications that read capabilities from getVersion parse the BRC-263 flags after the ~ separator; BRC-207 and BRC-177 already allowed a wallet to omit their BRC-205 attributes, so their absence is not proof of non-support. Permission modules set flags with BRC-263 registry indexes; a module that also keeps capabilities keeps the two consistent. A host that suppresses a module advertisement by replacing capabilities keeps doing so. Code that compares the toolbox version string with wallet-brc100-1.0.0 compares it with bsvwt-1.0.0 or parses it. A WalletPermissionsManager over a wallet whose version string is not in the BRC-263 format (for example a remote WalletClient, wallet-brc100-1.0.0, or a pre-release such as vendor-1.2.3-beta) returns that string unchanged and advertises no capability, including the built-in noSend module; earlier releases appended BRC-205 attributes, which took the string over 30 bytes.

- Wallet hosts can review exact action costs, journal signing, grant scoped session access and verify account revisions. Storage preserves interrupted submissions and synchronization checkpoints. PeerPay and authenticated HTTP clients can recover original payments with opt-in receipts and order lookup.

  Migration: Existing wire calls remain supported. Hosts and applications can see these stricter results: - A standing spending authorization has no expiry. A grant with a nonzero `expiry` is rejected, for a single or a grouped spending approval. Omit `expiry` or use a one-time payment approval. - A permission `requestID` is an opaque, single-use identifier. Do not parse it or reuse it for a later prompt. - `signAction` through the permissions manager signs only caller inputs that declared an `unlockingScriptLength` in `createAction`. The supplied unlocking script cannot exceed that length. - A device with a saved UMP checkpoint accepts only a verified successor of that revision. Supply `readPredecessor` when the overlay omits the parent transactions of a mined renewal. - Recoverable PeerPay needs a wallet that returns the complete source chain up to each proof for a deferred action. A partial preview is refused before signing. - A new action cannot name a `sendWith` transaction that already waits in another queued broadcast group. If detected before storage, the action stays an unsigned draft. Abort it by reference or let the monitor expire it. If another writer claims the group after this check, the new signed member stays in `nosend` until handoff. Reconcile its status before cancellation. Never issue a replacement while submission is uncertain. Use a compatible SDK for reviewed actions. Configure durable journals and a read-only authenticated order lookup before enabling HTTP recovery. Enable peer receipts only with participating wallets. Reconcile uncertain submissions before authorizing another action. No schema migration is required.

## wallet-toolbox 2.18.2

- Knex storage now advances `updated_at` when it reserves change inputs, so wallet sync sends the reservation and a backup no longer keeps that coin spendable.

  Migration: No consumer migration is required. Rows already reserved without a new `updated_at` stay unchanged until a later write touches them.

## wallet-toolbox 2.18.1

- The ARC broadcaster treats HTTP 401 and 403 as service errors, as Arcade does
  since 2.15.1. An API-key protected ARC answers 401 before it reads the
  transaction; arc.taal.com and arc-test.taal.com, the default arcUrl on main and
  test, answer every keyless request that way, so a transaction was recorded as
  rejected and its inputs released when no other provider accepted it in the same
  attempt. A failed status read for an extra txid in ARC.postBeef becomes a
  service error for that txid instead of an exception. WhatsOnChain post answers
  for 401, 403, 408, an exhausted 429 retry or 5xx, including node-side service
  failures it relays, are service errors; a relayed node refusal of the
  transaction keeps its classification. A per-transaction ECONNRESET in a Bitails
  answer is a service error.

  Migration: No consumer migration is required.

- Wallet Toolbox makes WalletPermissionsManager honor the caller's BRC-100
  seekPermission: false on listActions, internalizeAction, listOutputs, encrypt,
  decrypt, createHmac, verifyHmac, createSignature, verifySignature,
  discoverByIdentityKey and discoverByAttributes, and on the built-in BRC-177
  module's label check for listActions, as getPublicKey already did. A call that
  passes false and would otherwise prompt now fails with the existing
  seekPermission=false errors instead of prompting. Calls that need no prompt (an
  admin originator, an existing grant, an exempt protocol), and calls that omit
  the flag or pass true, are unaffected.

  Migration: No consumer migration is required. Exports, types, storage and wire formats are unchanged. An application that passed seekPermission: false and relied on the prompt appearing anyway now receives the existing seekPermission=false error and should omit the flag or pass true to allow the prompt.

- Services.nLockTimeIsFinal and MockServices.nLockTimeIsFinal apply the node's
  finality rule for the next block. A height lock time is final when it is below
  tip + 1, so a lock time equal to the tip is no longer refused. A time lock time
  is final when it is below the median time past of the tip and its ten
  predecessors (BIP113) rather than the wall clock. Median time past usually runs
  about an hour behind the wall clock, so a transaction with a non-final input
  sequence and a lock time set to "now" is refused for about that long, as the
  network would refuse it. Inputs with an omitted sequence count as final, as they
  serialize as 0xffffffff. Judging a time lock reads up to eleven block headers,
  and a header-service failure propagates instead of reporting the transaction as
  not final.

  Migration: No API, wire or schema migration. Height acceptance widens by one block; time-lock acceptance follows median time past, usually about an hour behind the wall clock.

- TaskCheckNoSends runs its scheduled, unfiltered sweep again. The sweep catches
  externally broadcast nosend rows that the block-triggered aging schedule defers,
  but it shared its clock with every run of the task, so block-triggered runs kept
  postponing it while blocks arrived, and at start it was spent on a run that
  returned early before the first header. It now keeps its own clock, waits for
  the first processed header and is not filtered by the aging schedule when a
  block has also set checkNow.

  Migration: No API, wire or schema migration. A new process sweeps once at its first processed header, then once per triggerMsecs (one day by default).

- A sendMax (maxPossibleSatoshis) createAction is funded from unproven change when
  confirmed coins cannot pay the fee, instead of failing in the signer with an
  invalid output amount.

  Migration: No API, wire or schema migration. The ordinary createAction path runs in Storage, so upgrade a remote Storage server for it; the action batch path is fixed by upgrading the wallet host.

- WhatsOnChain getUtxoStatus accepts /unspent/all entries whose status is
  'unconfirmed' and that carry no height, as WhatsOnChain returns them for mempool
  outputs; any answer containing one previously failed as a whole, so isUtxo could
  report neither that output nor confirmed outputs of the same script until it was
  mined. A present height is still validated and a confirmed entry still requires
  one. Entries marked isSpentInMempoolTx: true are no longer reported as unspent,
  and this applies to confirmed outputs too: a confirmed output already spent by a
  mempool transaction, which getUtxoStatus previously reported as unspent, now
  reads as spent, so reviewSpendableOutputs (and its release mode), proof recovery
  and confirmed-spend recovery treat it as spent even if that mempool transaction
  is later evicted or loses a race. A non-boolean value for that field, or an
  outpoint listed twice, fails the answer.

  Migration: No consumer migration is required.

## wallet-toolbox 2.15.3 (source candidate)

- Restore ordinary internalization of exactly framed legacy AtomicBEEF with
  surplus unrelated branches. Normalize the declared payment and its dependencies
  using the existing strict decoder, then rerun the unchanged SDK argument
  validator. Proof, Script, ownership and durable receipt checks remain required.
  SQL receipt admission and remote writer forwarding receive canonical bytes;
  other caller arguments remain unchanged. Malformed or incomplete envelopes
  retain their original errors. No schema, API or wire migration; upgrade the
  host and remote Storage separately. Reconcile and retry the original import
  instead of making a replacement payment.

## wallet-toolbox 2.15.2 (source candidate)

- Adds bounded foreground BEEF failure diagnostics identifying the last root
  check or the structural stage. Provider exceptions retain their original
  identity; no proof check or public wallet contract is relaxed. Reconcile
  retained signed actions after ambiguous responses before issuing another spend.

## wallet-toolbox 2.15.1

- Add optional `StorageClientOptions.authFetchOptions` in the existing third
  constructor argument across Node, browser and mobile. It forwards the
  installed SDK's options without changing defaults, SDK peer ranges, RPCs,
  retries or wallet data. The new `responseTimeoutMs` option requires the SDK
  release containing it; longer authenticated calls should also configure the
  existing transport `requestTimeoutMs`. No migration is required.

- The `Arcade` broadcaster treats HTTP 401 and 403 as service errors. These are
  what bsv-blockchain/arcade's API-key authorization returns for a missing-but-required,
  invalid, revoked or expired key, before it reads the transaction. Previously a refused
  key was recorded as a transaction rejection, so a mistyped or revoked `arcadeApiKey`
  marked broadcasts `invalid` and failed their transactions. The wallet now fails over
  or keeps the transaction queued for retry, and the history note says whether the
  configured key was refused or the endpoint requires one. No configuration or consumer
  migration is required.
- `createAction` sizes a caller-provided `unlockingScript` by its byte length
  when it hands the input to storage. It used the hex string's length, twice
  the bytes, so storage funded and priced the transaction as if that script
  appeared twice: a 78,369 byte transaction with a 36,401 byte provided unlock
  paid for 114,780 bytes. Inputs given only an `unlockingScriptLength` are
  unchanged. No API, wire, or schema migration; `unlockingScriptLength` already
  meant bytes. Upgrade the signer package; storage is unchanged.

## wallet-toolbox 2.15.0 (source candidate)

- Preserve the existing storage `internalizeAction(storage, auth, args, receipt?)`
  call signature. Local funding recovery uses the separate
  `internalizeActionWithRecovery` deep import; historical callers need no migration.

- Acquire the local funding route's shared SQL receipt fence inside its atomic
  ownership/journal transaction. A killed uncommitted writer leaves no pending
  lease, and independently prepared contenders can reach their coordination
  boundary. Add an optional transaction-bound backend port without changing
  ordinary receipt leases, BRC-100 requests or test deadlines.

- Require an exact canonical compressed public-key round trip for opt-in BRC-197 fixed-child recipients before ownership. Add native lifecycle coverage that preserves pre-existing transaction accounting and uses distinct fixture references; ordinary internalization is unchanged.

- Add opt-in local SQLite action recovery for atomic allocation, exact prepared
  and signed `noSend` transactions, and durable processing reconciliation.
- Add local BRC-29 funding recovery with unique outpoint ownership, atomic wallet
  credit, deferred monitor work and retained receipts. Deep imports require
  explicit installation; ordinary calls, root exports and BRC-100 RPCs are unchanged.
- Type explicit funding-recovery capacity values as numbers, matching the existing
  configurable limits. Add retained-record representation and native ownership
  rejection regressions; runtime validation, defaults and journal formats remain unchanged.
- Preserve whole wallet databases and keys for these auxiliary journals. Legacy
  entity backup/sync, browser/mobile wrappers, IndexedDB and remote providers do
  not transport or implement them. Reconcile pending operations before rollback.
- The previously recorded 2.14.5 no-send ownership corrections remain included.
  This candidate has not been published and does not complete private acquisition.

## 2.15.0 candidate — bounded sync and portable recovery

- Integrate current main892 interrupted WAB registration continuity. An optional durable checkpoint saver retains the encrypted unpublished UMP token before funding; retries keep the same root and verify an already internalized faucet payment. Existing published tokens and backup identity/network contracts remain. No required consumer migration; use the new callback for cross-process pending registration recovery. Full combined system qualification remains pending.

- Retain recipient output and basket credit when valid AtomicBEEF omits the recipient BUMP but storage already has its proof. The actual lookup and ownership writes share a writer; no header lookup, broadcast or new proof request is needed. Preserve pre-writer header resolution for incoming proofs and the original five confirmed-IDB cases. No schema or API migration. Full system qualification remains pending.

This unpublished source candidate passes core/client/mobile source compilation
and core/client/worker/mobile assembly and warning-free source lint checks;
functional qualification remains pending. The
[current implementation map](./docs/implementation-544.md) and
[candidate delivery guide](./docs/delivery-544.md) describe current source,
qualification, compatibility and forward rollback. PR569 remains unmerged.

- Add bounded resumable push, pull, backup and primary reconciliation. Durable
  destination ACKs own progress; lost replies recover from stored checkpoints.
  Original manager/provider/identity/generation fences remain under short atomic
  ownership. Foreground requests run between pages, and explicit reentrancy and
  cancellation retain and drain the actual in-flight commit.
- Retain coherent SQLite WAL and MySQL read views, stable keysets, indexed profile
  and relationship predicates, tombstones, high-water marks, monotonic journal
  floors and bounded resumable migration/retirement. Complete BRC-38 source rows
  and original sync-state provenance remain separate from replica checkpoints.
  Postgres keeps standard wallet storage and legacy sync; the candidate auxiliary
  snapshot migrations are no-ops there.
- Add authenticated single-user snapshot/archive RPC and remote durable
  destinations. Bind handles to current identity, network, storage/schema,
  original quotas and expiry. Negotiate raw bytes and bounded multipart transfers
  only with capable peers; retain old serialized/base64 behavior.
- Add versioned packed-IDB v7 storage and bounded binary, scalar TEXT and structured
  field paths. Keep the original v6 namespace for rollback; no in-place conversion
  or existing-data reset is introduced. Verify content before reuse, and retain
  atomic ID maps, primary fences and durable transfer/checkpoint commits.
- Add streamed canonical BRC-38 and bounded BRC-39 processing with original wire
  format, NFC password handling, Argon2id strength and authenticated final-tag
  validation. Preserve meaningful nullable histories and array entries in a
  detached non-mutating export. Native source normalization preserves both
  `notified` and `wasBroadcast` booleans.
- Add first-party owned Node and browser Argon2 workers, an explicit dedicated
  browser asset/installer and optional qualified host-native backend. Retain
  cancellation, transferable buffers, input erasure and actual owner cleanup.
- Add authenticated preview, isolated restore and occupied repeat merge. Native
  composition preserves all47 local families; the portable archive contains its
  original13-table single-profile closure. Full metadata/payload comparisons,
  proof validation, ID remapping and atomic import journals precede publication.
- Reserve incoming native IDs on the current source primary before import.
  Durable AUTOINCREMENT holes prevent foreground collisions and survive
  cancellation; resume retains immutable ranges, consumed IDs and original
  limits. Expired-ledger cleanup cannot lower counter floors.
- Add explicit native/browser inactive publication and profile selection, current
  native observation, named restart/expired-pending recovery and bounded physical
  retirement. A data recovery receipt cannot authorize a primary or recover keys.
  Failed physical cleanup retains its concrete retry owner and resource charge.
- Add Unix/native and Windows HANDLE/DACL/image/job source implementations and
  candidate build recipes. Runtime pins require exact actual-host qualification;
  unqualified platforms refuse native admission. Build receipts are input data.
- Add `DeviceBackupController` to Node/client/mobile entry points. Device backup
  preferences can be shared; each profile authenticates, synchronizes and recovers
  independently. Hosts explicitly persist preferences and call foreground cadence,
  suspend, resume and close. Include the consumer lifecycle example.
- Separate fixed latency from marginal row/byte costs in adaptive page sizing,
  smoothing, hysteresis and bounded upward probes. Preserve queue/in-flight
  budgets, the eight-worker proof limit, deterministic ordering and serialized
  provider fallback. Benchmark read-ahead before enabling extra readers.
- Propagate #542 returned provider errors before advancing counters or checkpoints.
  Validate #543 non-null basket mappings and repair existing output associations.
  Preserve terminal unchanged offset resets and returned/thrown failure precedence.
- Preserve queued primary reselection and persisted-selection reload after a
  partial switch failure. Repair stale selected/input/broadcast proofs only from
  canonical evidence; proof replacement and prepared-BEEF invalidation stay atomic.
  Bound fresh SQLite metadata grouping without a stale schema cache or changed
  MySQL validation/error behavior.
- Retain all original property, mutation, compatibility and recovery controls;
  add current genuine native/browser/HTTP cases, installed-package compatibility
  cohorts and fixed small/large/large-record measurement commands. They require
  complete current-system execution before any performance or readiness claim.
  Keep the previously reviewed mobile Hermes Brotli ceiling and other bundle
  limits unchanged.

Operational rollback retains schema/data and sets `snapshotSync: false` to use
serialized behavior. Explicitly refusing migrations cannot be downgraded in place.
Publication, provider rollout, physical-device qualification and a funded recovery
require their operational authorization after complete artifact validation.

- Keeps the public-main `regtest` chain usable by live/resumable sync, device
  backup profiles and reconciliation journal receipts/windows. Cross-network
  requests still reject; BRC-38 v1 archives retain their main/test restriction.

- Re-enter the irreversible native comparison phase after reopening a completed
  private composition, through the actual idle owner. Persisted receipts do not
  replace current kernel state; full source, image and row checks still run.

- Preserve main's durable SQL receipt claims in native local composition and
  recovery. Append the family after all 47 existing table coordinates; observe
  actual inserts, updates, deletes and rollback without adding it to BRC-38's
  thirteen-table archive. Independent native fixtures retain actual receipt
  keys, owner token, completed state and lease metadata.
- Fresh private native enrollments require the current complete source/schema
  fingerprint. Pre-change unpublished candidate journals are not silently
  rewritten: finish pending work with their original pinned artifact, retain
  the old profile for rollback and verify a fresh current enrollment. Ordinary
  released SQL wallets retain main's standard receipt migration and rows.

- Order the original durable receipt migration before fresh private local-layout
  checks. Preserve its migration name, callback and config; ordinary wallet
  migration chronology and occupied databases are unchanged.

### Additional public-main 2.15.0 changes

- `GoChaintracksServiceClient` accepts Go orphan-hash reorg announcements as well
  as the existing TypeScript shape. Orphan headers are resolved sequentially under
  one event deadline and validated before Monitor receives the ordered list.
  Adds `streamErrorCount` and optional bounded `onStreamError` diagnostics.
  Rejected events do not discard following complete events in the same chunk.
  No listener, schema or consumer migration is required.

- `TaskReorg` rechecks the latest 12 heights after each processed tip without
  requiring reorg events. It persists unresolved recovery ranges before remote
  work and retries them once per minute, including after restart and after
  a height leaves the recent window. It also journals the gap observed after
  monitor downtime. `recentDepth = 0` disables this recovery.
- The lagged proof audit leaves an empty wallet uncheckpointed, starts at the
  minimum stored proof height, repairs legacy empty-prefix checkpoints, and
  retains bounded fair retries even if the tip retreats. Its compact recovery
  state fits the monitor-event limit, independently of diagnostic size.
- IndexedDB monitor history honors descending reads. IndexedDB automatically
  upgrades to version 7 with a nonunique `proven_txs.height` index so bootstrap
  does not deserialize proof blobs. Close older database connections before
  upgrading and retain a backup; there is no SQL schema or manual data rewrite.

- With the compatibility SDK, existing certificate references accept bounded
  historical types through the normal BRC-100 APIs. Storage listing and proof
  retain their existing queries; relinquishment inherits the updated SDK
  reference validator on both manager and provider. Upgrade the remote storage
  SDK for legacy relinquishment. No records, signatures or schemas are rewritten,
  and new signing/acquisition remain strict at 32 bytes.

- Adds a `regtest` `Chain` for Teranode regression-network deployments
  (go-chaincfg `RegressionNetParams`). `genesisHeader('regtest')` returns the
  canonical regtest genesis header; `ChaintracksServiceClient` and
  `GoChaintracksServiceClient` accept a service that reports its chain as
  `regtest`; Arcade and ChainTracks endpoints come from `REGTEST_ARCADE_URL` and
  `REGTEST_CHAINTRACKS_URL` (`regtestArcadeUrl`, `regtestChaintracksUrl`). Like
  TTN, the default regtest services use Arcade as broadcaster and Merkle-path
  provider and register no legacy ARC fallback; like `tstn`, no WhatsOnChain
  provider is registered.
- Header proof-of-work and chain-work checks take an optional `chain`, and the
  new `proofOfWorkLimitBits(chain)` reports the limit it selects. Only
  `regtest` raises it, to `0x207fffff`. Every other chain, and every check that
  names no chain, keeps the mainnet limit of `0x1d00ffff`, so no existing
  validation is relaxed. Every ChainTracks client, storage, ingestor, bulk-file
  path and Monitor header check now passes its configured chain.
- `tstn` is unchanged: it keeps go-chaincfg's `TeraScalingTestNetParams`
  genesis and proof-of-work limit. A deployment that runs regtest parameters
  should configure `regtest`, not `tstn`.
- A WhatsOnChain instance for a network with no WhatsOnChain service (`tstn`,
  `regtest`) now refuses every request (`isAvailable` is `false`) instead of
  sending it to a relative URL, which a browser resolves against the page's
  origin. `Services.hashToHeader` no longer falls back to WhatsOnChain on those
  networks, so their headers come only from ChainTracks.
- BRC-177 `p nosend expiry never` is supported. The anchor funds the protected
  action without a reclaim allowance, no reclaim transaction is built or
  armed, and the action has no deadline, so the monitor never reclaims it. An
  unreleased `never` action can still be aborted; aborting a released one, in
  any later state, fails because its payment is permanently sent. Released
  `never` actions are left out of the expiry lifecycle scan, and storage
  `createAction` refuses caller-supplied BRC-177 metadata. `Brc177NoSendExpiryMode` gains
  `never`, `Brc177NoSendExpiry.value` is `null` for it, and the activation
  result's `deadline` is `null`.
- `WalletPermissionsManager` passes `signAction` through the permission modules
  that handled the action's `createAction`, both for a caller's `signAction`
  and for the signing step of a one-call `createAction`. Modules receive it via
  `onRequest` and `onResponse` with method `signAction` and may add `spends`
  for inputs they supplied. Both calls carry `action` (`reference`, the
  signable `transaction`, `noSend` and `createArgs`, the `createAction`
  arguments as the modules returned them), so a module keeps no state between
  `createAction` and `signAction`. A module request failure aborts the action; a
  module response failure is thrown without aborting the signed action. A
  module that rejects unknown methods must accept `signAction`.
- `encryptMetadata(wallet, plaintext, originator?)` and
  `maybeDecryptMetadata(wallet, value, originator?)` are exported. They encrypt
  and decrypt metadata as a permissions manager with `encryptWalletMetadata`
  does, so a permission module can store and read its own baskets' custom
  instructions through the underlying wallet. The manager uses the same
  functions.
- `createAction` encrypts P-basket output custom instructions after the
  permission modules run, as `internalizeAction` already does, so instructions a
  module adds or replaces are stored encrypted.
- New `listOutputs` special operation `specOpBasketPrefixOutputs`: with a
  basket namespace such as `p color` in tag 0, it lists outputs from every
  basket in that namespace that are unspent or reserved as an input of a
  pending action (`spendable` false), ordered by txid and vout. Spent outputs
  are excluded. The permissions manager reserves it for the admin originator.
- `listOutputs` rejects a `balance p <module> <basket>` query with
  `WERR_INVALID_PARAMETER`, as BRC-112 requires: the satoshi sum of a BRC-99
  module basket is never reported past its module. `balance <basket>` on other
  baskets is unchanged, and a module may offer `p <module> balance <basket>`.
- `WalletPermissionsManager.getVersion` advertises the BRC-205 capability
  attributes of the configured permission modules: a `PermissionsModule` may
  declare `capabilities` (attribute key to value), appended to the underlying
  version string as `base; key=value;` in scheme-id and key order, merged with
  attributes the wallet already reports and never repeating a key. The built-in
  BRC-177 module advertises `brc177-nosend=2`. `withBrc205Capabilities` is
  exported.
- `createAction` locks the known inputs it marks spent on MySQL and Postgres,
  so of two concurrent actions spending the same input, the second sees it spent
  and fails with the existing double-spend or unspendable-input error instead of
  overwriting `spentBy`. SQLite and IndexedDB already serialize these writes.
- Callers that count `listOutputs` results narrow `totalOutputs` to a number
  with the exported `numericTotalOutputs`, following the `@bsv/sdk` change that
  lets BRC-112 module balance queries return decimal text.
- `@bsv/sdk` 4.0.0 is accepted as a peer alongside the existing 2.x and 3.x
  ranges.

## wallet-toolbox 2.14.10

- Live `syncToWriter` / `syncFromReader` compare reader and writer
  `TableSettings.chain` before any chunk moves and throw `WERR_NETWORK_CHAIN`
  on mismatch. The class remains a public sdk export with its deserializer and
  JSON round-trip. Portable BRC-38 import still throws a generic `Error`.
  Custom `processSyncChunk` writers may set `ProcessSyncChunkResult.error`;
  both live-sync loops throw that error and stop. First-party providers still
  throw. No API or schema migration is required.

## wallet-toolbox 2.14.9

- Complete per-transaction broadcast results when the refreshed request is
  already `unmined` or `completed`, preserving that durable state. Successful
  first receipt without a mining proof no longer throws an internal unknown
  status error on shared storage or when another worker advances the request.
  Negative broadcast results and competing-transaction evidence remain negative;
  they do not authorize recipient output credit. Repeated successful receipt
  remains idempotent, and valid mined payments retain the proof path.
- SQL storage uses a durable, leased user/TXID receipt claim to keep a second
  pod from crediting a pending first receipt. Completed claims remain as
  coordination keys; expired claims can be recovered, and an old owner cannot
  finalize after its claim is replaced. The migration preserves historical
  transactions and outputs, including duplicates. No API or wire migration.
  Back up and preflight SQL storage, then coordinate all storage instances in
  the protected rollout; this source candidate does not deploy hosted storage.

## wallet-toolbox 2.14.8

- `WalletPermissionsManager.internalizeAction` stores basket `customInstructions`
  with one metadata encryption when `encryptWalletMetadata` is enabled.
  A normal basket on a call that also carries a registered `p <scheme>` label
  was encrypted before the permission module ran and again afterwards, so
  `listOutputs` (which decrypts once) returned ciphertext. The after-module
  pass now encrypts only permission-module baskets, matching `createAction`'s
  once-only rule.

- Preserve bounded pre-construction double-spend reviews from remote storage.
  An empty attempted TXID is accepted only with one doubleSpend result, empty
  send results, absent constructed-action fields and nonempty competing evidence.
  Consumers must validate the evidence and synchronize the winning transaction
  before rebuilding a save. The existing JSON transport carries this evidence;
  binary wire framing is unchanged. No database or call migration is required.

- Confirmed `internalizeAction` resolves the block header before the storage
  writer opens. IndexedDB otherwise finished that transaction during the
  asynchronous lookup and rejected a valid mined payment before storing the
  proven transaction, transaction, or requested output. A missing or malformed
  header, or an invalid proof, still rejects with no partial records. Upgrade
  the active storage implementation, including the browser client; no API, wire,
  or schema migration is required.

- Restart-safe WAB registration checkpoints preserve the original wallet root
  across interrupted faucet redemption and UMP publication. Persist through
  `pendingRegistrationTokenSaver`, reload with `loadPendingRegistrationToken`
  before authentication, and retain the checkpoint until an authenticated
  snapshot is saved and `hasPendingRegistrationToken()` returns false. Recover
  older pending registrations without checkpoints using their original wallet
  state. WAB wire behavior is unchanged.

- Profile additions and deletions change the local list only when the replacement
  UMP token is published. Failed factor retrieval or publication preserves the
  list for retry. A failed active-profile deletion attempts to restore that
  profile without masking the update error.
- Concurrent profile creation reserves case-insensitive names until the attempt
  settles, preventing duplicate names while preserving retry after failure.
- If restoring the active wallet fails after publication, the committed token
  and profile list remain in place. Inspect `listProfiles()` before retrying.
  The underlying factor-decryption failure still requires separate diagnosis.

## wallet-toolbox 2.14.7

- Internalization broadcasts unproven transactions new to the receiving user,
  including shared-storage no-send payments. A rejected broadcast stores no
  recipient outputs; proven transactions are not rebroadcast. Upgrade active
  storage; no API, wire or schema migration is required.

- IndexedDB empty certificate certifier/type, transaction status and output-tag
  ID arrays mean no optional filter, matching Knex. Nonempty arrays, partial
  predicates and user ownership remain enforced; no schema migration is required.

- BEEF requests and schema-declared storage response bytes use the existing
  negotiated compact binary JSON codec. Legacy peers retain numeric-array
  JSON and identical transaction/proof bytes. Existing authentication and
  payload ceilings remain unchanged; no API or database migration is required.

- BRC-177 anchors cover both the protected action and an economic reclaim.
  Protected actions keep their only managed input bound to the named anchor,
  create no wallet change, and pay the bounded reclaim surplus as miner fee.
  Ordinary actions retain their existing change planning. No API, wire or
  database migration is required.

## wallet-toolbox 2.14.6

- UMP support pins anchor verified update lineage. Password and token updates
  supersede the pinned predecessor, including multi-hop updates and recovery-hash
  continuity. Unrelated historical continuations cannot override the anchor.
  Competing descendants remain indeterminate rather than falling back to a spent
  pin. No API or schema migration is required.

- Every retained token spend proves control through its unlocking script,
  including confirmed updates and presentation/recovery-hash rotation. Funding
  paths do not establish a token-update lineage.

- Explicit overlay history is linked past confirmed Merkle anchors. Deploy the
  UMP history decider and engine retention fix with this client patch; missing
  pin ancestry remains indeterminate rather than selecting an unrelated continuation.

- WAB faucet redemption accepts the local signer's independently validated
  service charge and derived change, with exact SDK transaction binding. Empty
  wallets no longer reject legitimate fee outputs financed by the faucet input.
  Upgrade the SDK alongside the toolbox to enable the new capability. Older SDK
  peers retain strict behavior; serialization discards local output authority.
  Signup interruption/retry persistence remains unchanged.

## wallet-toolbox 2.14.5

- `WalletPermissionsManager` retires no-send transaction ownership and reference
  aliases when `createAction` or `signAction` reports them as `sending` or
  `unproven`, including sendWith-only calls and successful members of an
  undelayed batch's review error. Failed or unreported actions retain their
  originator binding for retry or abort. Cleanup visits only the retired
  transaction's references instead of scanning the session's history.

## wallet-toolbox 2.14.4

- `discoverByIdentityKey` and `discoverByAttributes` keep each certificate's
  `certifierInfo.description` within BRC-100's 5-50 UTF-8 bytes. The default
  SocialCert (56 bytes) and Metanet Trust Services (55 bytes) descriptions
  exceeded it, so `@bsv/sdk` 2.8.8+ rejected every discovery result from one of
  them with `Invalid discoverByAttributes result
certificates[n].certifierInfo.description: expected 5–50 UTF-8 bytes`, which
  broke `IdentityClient.resolveByAttributes` and `resolveByIdentityKey`. Both
  defaults are shortened. Trust settings still accept descriptions of up to 500
  bytes so stored settings stay readable; a longer one is cut at a code point
  boundary when the result is built, and one under 5 bytes becomes
  `Trusted certifier`.
- A non-admin `createAction` with `noSend` that `WalletPermissionsManager`
  signs internally returned `noSendChange` outpoints on the unsigned txid next
  to the signed `txid`, so `@bsv/sdk` 2.8.8+ rejected it with `Invalid
createAction result noSendChange[0]: expected an outpoint of the returned
transaction`. The outpoints now name the signed transaction (vouts are
  unchanged by signing).
- That same no-send action could not be released: the caller only gets its
  `txid`, and `abortAction` from a non-admin originator accepted only references
  the manager had issued, which it drops once it signs. The originator that
  created a no-send action can now abort it by that `txid`; other originators
  still cannot, and a broadcast action is never abortable this way. The same
  applies when the caller signs a `signAndProcess: false` no-send action itself
  with `signAction`: it can then abort it by the `reference` it signed or by the
  signed `txid`, where before `abortAction` failed with `The action reference
was not issued by this permissions manager.`
- `discoverByIdentityKey` and `discoverByAttributes` return the requested
  `limit`/`offset` page (limit 10 when omitted). They returned every trusted
  match, and `@bsv/sdk` rejects a page longer than the limit. `totalCertificates`
  still counts every trusted match.
- `ChaintracksServiceClient`, `BHServiceClient` and `GoChaintracksServiceClient`
  called `fetch` as a method of the client, which browsers refuse ("Failed to
  execute 'fetch' on 'Window': Illegal invocation" in Chrome, "Can only call
  Window.fetch on instances of Window" in WebKit). Any in-page wallet verifying
  a merkle proof through them failed, for example `internalizeAction` of a BRC-29
  payment. They now call the default or supplied `fetch` with no receiver.

## wallet-toolbox 2.14.3

- Surplus change shaping no longer splits change into outputs below the dust
  floor. Baskets still on the legacy 32-sat `minimumDesiredUTXOValue` produced
  split outputs that were later folded away, leaving a fee sized for the larger
  transaction and failing with `generateChangeSdk error: required fee error`.
  Each split output now gets at least `max(dustFloor, changeInitialSatoshis)`.
- `WalletPermissionsManager.abortAction` lets the admin originator abort any of
  the wallet's actions, including signed `noSend` actions and actions from an
  earlier session, which the in-memory pending-reference map no longer holds.
  Other originators still need a reference this manager issued to them.

## wallet-toolbox 2.14.2

- Match complete English text tokens and default stopwords consistently with SDK 2.8.7; preserve quoted and excluded phrases. Scan ordered literal tokens without a combined wildcard expression. Direct filtering ignores inherited attributes and rejects non-string requested values without coercion.

- `discoverByAttributes` no longer drops every overlay result for `any`
  searches. `filterCertificatesByAttributes` treated the identity overlay's
  all-fields `any` search as a literal field name, so no certificate matched.
  It now accepts a certificate when searchable decrypted fields satisfy the requested text terms,
  and named attributes use the overlay's fuzzy matching (`userName` stays
  exact). `any` follows the overlay's MongoDB text search: case- and
  diacritic-insensitive, quoted phrases required, `-term` excluded, and
  `profilePhoto`/`icon` not searched. Word stemming is not reproduced, so a
  stem-only overlay match can still be dropped. Blank named attributes are
  ignored, as on the overlay; a query with no usable attribute matches nothing.
  Results are still bound to the query they answered.

## wallet-toolbox 2.14.1

- Keep exact action-spend metadata in a shared local WeakMap, preserving storage
  service-charge authorization across permission-module transforms and separately
  loaded core, client and mobile bundles without adding keys to public results.
- Consume the legacy internal Symbol before returning permission-managed results.
  Completed and two-step `createAction` responses now pass the existing strict
  binary BRC-100 codec. No app, wire, database, BRC-39 or recovery migration is
  required; upgrade the wallet host and permission manager together. Reconcile
  history before retrying an older host's failed response because the transaction
  may already exist.

## wallet-toolbox (unreleased)

- Raise the `@bsv/sdk` peer dependency floor to `^2.8.0` in `@bsv/wallet-toolbox`,
  `@bsv/wallet-toolbox-client`, and `@bsv/wallet-toolbox-mobile`. Value imports
  used by the built mobile/client bundles and by internal helpers
  (`TransactionEvidenceCoordinator`, `TransactionEvidenceError`,
  `completeBoundAction`, `createPublicHTTPSFetch`, `decodeCanonicalPushDrop`,
  `defaultTransactionEvidenceLimits`, `toUTF8Strict`,
  `MAXIMUM_SEND_WITH_TRANSACTIONS`) do not exist in `@bsv/sdk` 2.4.1 through
  2.7.1 despite the prior `^2.4.1` peer range; confirmed against the published
  tarballs for each version.
- `Monitor`'s scheduler no longer stops running every task when the optional
  Chaintracks header/reorg push subscription setup fails or is unimplemented.
  `runOnce`/`startTasks` previously awaited `ready` directly, so any
  `chaintracksWithEvents` failure (e.g. the built-in HTTP-polling
  `ChaintracksServiceClient`, which documents `supportsReorgEvents: false` and
  throws `Method not implemented.` from `subscribeHeaders`/`subscribeReorgs`)
  rejected the whole task loop and permanently stopped `startTasks()`. Monitor
  now skips the subscription attempt entirely when an event source declares
  `supportsReorgEvents: false`, and otherwise retries subscription setup
  opportunistically on the next tick, logging a `chaintracksEventsError`
  monitor event, while every other scheduled task keeps running. A genuine
  configured-chain mismatch still fails closed: subscriptions are never
  registered against a `chaintracksWithEvents` source reporting the wrong
  chain.
- Confirm `relinquishOutput`'s `basket` argument against the output's actual
  current basket (looked up inside the same transaction) before clearing
  `basketId`, instead of clearing it unconditionally. Rejects a basket that
  does not contain the output, a basket name that does not exist, and an
  already-unbasketed output, each with `WERR_INVALID_PARAMETER`. Without this,
  `WalletPermissionsManager.relinquishOutput` (which only checks the
  originator's access to the _claimed_ basket) let an app with permission on
  any basket relinquish any output by outpoint, including another app's basket
  output or the admin `default` change basket.
- Reject `internalizeAction` basket-insertion merges that would reclassify an
  existing output out of a different basket it already occupies, closing a gap
  where `validateBasketMerges()` only rejected reclassifying wallet-managed
  change. An app with insertion permission on basket X could previously
  internalize an already-known transaction and move another app's output from
  basket Y into X, then spend it. Idempotent re-internalization into the same
  basket, and inserting a currently unbasketed (non-managed-change) output —
  including the documented default-basket legacy-recovery sweep — keep
  working. The requested basket is resolved with a plain lookup so a rejected
  request never creates it.
- Fix `WalletPermissionsManager` rejecting every sendMax `createAction` call.
  `verifyRequestedOutputsPresent` now matches fixed-amount outputs first by
  exact (script, satoshis), then matches any output requested with the
  `maxPossibleSatoshis` sentinel by locking script alone against whatever is
  left unused, and returns the resolved real amount per requested output.
  `computeNetSpend` bills that resolved amount instead of the sentinel, so
  spending authorization reflects the real funded value (previously ~21
  million BSV) instead of throwing `The transaction returned for signing does
not contain caller-requested output ...`.
- Additively export `WalletMonitorTask`, `attemptToPostReqsToNetwork` (with its
  `PostReqsToNetworkResult` type), `parseJsonRpc`/`stringifyJsonRpc`, and
  `verifyUnlockScripts` (with its `UnlockScriptVerificationResult` type) from
  `src/index.mobile.ts` and `src/index.client.ts`. The published
  `@bsv/wallet-toolbox-mobile` and `@bsv/wallet-toolbox-client` bundles do not
  support deep imports, so hosts implementing a custom `Monitor.addTask` task,
  posting signed requests to the network directly, exchanging the storage
  remoting wire format, or verifying unlock scripts previously could not reach
  these symbols at all.
- Keep cold raw-transaction reads on the caller's transaction, including SQLite
  with one connection; do not cache uncommitted settings or start background
  work. Accept missing optional inputBEEF when returning stored raw bytes.
- Reject unresolved output-basket mappings before sync writes. Apply valid newer
  basket assignments/removals, preserving equal/older local relinquishment and
  transaction rollback/retry. Included in unpublished 2.13.2; no schema migration.
- Restore transactional SQLite migrations in the unpublished 2.13.2 candidate.
  DDL, migration journal and lock changes roll back after an interrupted attempt;
  foreign-key enforcement is restored after success or failure. Existing stores
  with unjournaled partial schema need operator-reviewed recovery; this change
  does not delete or automatically reconcile historical wallet data.

- Implement `BHServiceClient.findChainTipHash()` by delegating to its existing
  `findChainTipHeader()` call against `/api/v1/chain/tip/longest`, instead of
  throwing `Not implemented`. `ChaintracksChainTracker.getVerificationContextToken()`
  calls `findChainTipHash()` on every verification attempt, so any wallet
  configured with a `BHServiceClient` as `options.chaintracks`, or as a
  `LocalChainTracker` participating source, previously failed on every
  attempt. No `ChaintracksClientApi` contract change; no migration required.

- Preserve valid compound proofs with multiple marked transactions. Rotate
  unresolved proof repairs behind waiting heights across monitor restarts, and
  retain retries that become temporarily ineligible after the chain tip
  retreats. Existing checkpoints remain compatible; no migration is required.

- Validate every newly acquired and replacement Merkle proof against the active
  ChainTracks root before persistence, continue to later providers when an
  earlier provider returns an orphan proof, and retain unresolved reorg heights
  for bounded per-run retries without stopping the forward review cursor. No
  schema or consumer migration is required.

- Require mutually authenticated responses from remote wallet storage, pin the
  authenticated server identity for each client instance, optionally accept an
  independently validated `serverIdentityKey`, and bind the distinct advertised
  storage identity to that channel, with an optional independent
  `storageIdentityKey` pin. Strictly correlate JSON-RPC version and request ID,
  require one unambiguous result or error, keep remote response details out of
  transport diagnostics, and preserve an explicit null result for void server
  methods.

- Complete WAB faucet funding through one exact wallet-owned BRC-29 output.
  Fee-adjusted output amounts are bounded without weakening exact script
  binding, real Wallet Toolbox symbol metadata remains accessor-safe, and the
  redemption is staged and labeled before broadcast. Interrupted retries
  recover the same transaction from its dedicated basket or recognize the
  already-internalized action instead of signing the faucet input again.

- Make ChainTracks lifecycle and event delivery fail closed. Startup errors are
  awaited and retryable, failed or cold instances can be fully destroyed,
  long-running source promises are drained, subscriptions are bounded and
  deleted rather than tombstoned, and every listener receives an isolated
  header snapshot. Provider heights, bulk results, type guards, direct source
  options, and diagnostics are now bounded and accessor-safe. WhatsOnChain
  options and shared chain-info results cannot be mutated after validation.
  Filesystem cache mutation is serialized per digest across processes, caller
  metadata/bytes are snapshotted before awaits, and bulk revalidation takes the
  writer lock. Bulk-file reconciliation and multi-record replacement are atomic
  in Knex and IndexedDB, ordinary mutations reach durable storage before memory,
  failed writes restore the prior manager state, and remote manifests cannot
  supply local storage identities. Custom storage implementations must add the
  optional atomic replacement method before performing multi-file changes.
  Remote clients require complete live metadata and bounded event topology,
  subscription state, timers, and single-line diagnostics. Destructive Knex
  rollback failures now propagate. The wallet monitor independently binds its
  event source to the configured network, authenticates and copies every
  reorganization header, bounds and deduplicates deactivation retries,
  coalesces prepared-proof invalidation, cleans up partial subscriptions, and
  contains application callback failures without implicit console output.

- Make Arcade transaction-status SSE a bounded, ordered durable stream. Client
  options are snapshotted without accessors; credentials, cursors, payloads,
  fields, queued count, and queued bytes have explicit ceilings; and event data
  is validated and copied. Only one event reaches storage at a time, its cursor
  advances only after processing and persistence succeed, and a malformed,
  excessive, or failed event closes the stream without dispatching later queued
  events. Logging is silent by default and transport errors never forward the
  credential-bearing EventSource object. Monitor task setup retains one pending
  event, retries storage/checkpoint failures, and closes on removal or teardown.

- Repair monitor and daemon lifecycle ordering. Every scheduled or standalone
  run now awaits retryable ChainTracks subscriptions, standalone runs initialize
  every task, transient setup failures retry, and loop failures reset running
  state. The daemon starts subscriptions before ChainTracks and tasks, can stop
  after a successful start, and destroys monitor resources before storage even
  when cleanup fails. Monitor event/task names and diagnostic text are bounded;
  library logging is opt-in and dotenv loading is quiet.

- Authenticate every ordinary Merkle-proof result before it can create a
  `ProvenTx` or restore a failed transaction. Provider responses are copied and
  structurally bounded, must contain a leaf matching the requested txid
  (independently of the optional `txid` marker),
  must compute the canonical header root at the same height, and must resolve
  through a proof-of-work-valid wallet header. Monitor consumers additionally
  require the local ChainTracks root verdict and bind the request's raw
  transaction to its txid. WhatsOnChain, Bitails, and Arcade enforce the same
  invariant when called directly; TSC conversion rejects malformed, sparse,
  oversized, and unsafe-integer proofs. `TaskUnFail` uses a one-shot internal
  authorization guard and re-reads its first mutating page so batches over 100
  cannot be skipped. Existing wire formats and public method signatures remain
  compatible; the optional root-validator argument is additive.

- Authenticate external transaction-status results before they can influence
  wallet state. Results must be uniquely bound to requested txids and have
  consistent mined/known/unknown depth, terminal, and input-conflict fields;
  provider attribution is local, while descriptions and competing txids are
  copied and bounded. Malformed providers fail over instead of supplying
  failure, quarantine, abort-protection, or double-spend evidence. Arcade also
  validates and binds its complete transaction-data response before status
  classification or proof parsing, and WhatsOnChain rejects impossible depth.
  Monitor proof, no-send, and abandonment scans now preserve stable pagination
  while rows leave their query, and a rejected proof counts as one attempt.

- Bound raw-transaction and proof-provider envelopes before inspection.
  Raw results are txid-bound, accessor-free owned byte arrays capped at 32 MiB;
  malformed providers fail over and cannot forge local attribution or mutate
  accepted bytes. Merkle provider notes are copied as bounded scalar data and
  legacy custom services may supply at most eight dense proof candidates.
  Monitor options, task work controls, persisted checkpoints, and polled block
  headers are also validated and copied before they control background work.

- Contain UTXO-oracle evidence and invalid-change review work. Provider results
  are accessor-free, bounded, outpoint-consistent owned data with locally
  configured attribution; malformed responses fail over and never become spent
  evidence. Manual and admin review require canonical identities and exact
  modes, booleans, pages, offsets, tags, and safe monetary totals. Whole-wallet
  compatibility scans have a 10,000-candidate ceiling, and a release rebinds the
  exact classified outpoint, value, basket, ownership, and allocation state
  under the write lock before changing spendability.

- Authenticate and bound script-history and transaction-broadcast provider
  boundaries. History is hash/endian-bound, accessor-free, deduplicated, and
  capped; all WhatsOnChain calls carry validated whole-request deadlines and
  chain responses are copied before use. BEEF and direct raw submissions are
  size- and txid-bound, providers receive isolated snapshots, result identities
  and state invariants are enforced with local attribution, and sensitive or
  excessive diagnostics are discarded. Malformed, throwing, or hung providers
  fail over without forging the wallet's internal timeout marker. A broadcast
  double-spend claim is terminal only after at least one exact input is
  conclusively observed spent; unknown oracle evidence remains retryable.

- Enforce one atomic `sendWith` resource invariant from SDK validation and
  binary decoding through storage, action-batch commit, provider submission,
  and delayed monitor retry. Broadcast sets contain at most 1,000 unique,
  canonical transaction IDs, including the newly created or signed
  transaction. Malformed storage flags cannot diverge from the actual list,
  and an oversized legacy batch is reported and skipped as a whole rather than
  partially broadcast or expanded without bound. If any member cannot be
  resolved or assembled, no ready subset is scheduled or broadcast; members
  already known by the network remain compatible with retrying the rest.

- Make user provisioning and schema lifecycle failure-atomic. A newly inserted
  user and its mandatory managed-change basket now share one transaction, and
  creation-race retry restarts the whole transaction. Knex migration and
  destructive rollback errors propagate, explicit empty-schema state is the
  only rollback terminator, and SQLite foreign-key enforcement is restored in
  `finally` after both successful and failed migration work.

- Keep secrets and untrusted wallet material out of implicit process logs.
  `Setup.makeEnv()` returns generated development keys without printing them;
  invalid BEEF, identity/certificate parsing, permission batching, provisioning
  races, migration failures, and IndexedDB orphan handling no longer emit raw
  objects, transaction/proof data, database details, or row identifiers. The
  existing explicit wallet logger receives only a generic BEEF-validation
  message when a caller opts into it.

- Preserve wallet write atomicity across metadata revival, entity insertion,
  and abort-time chain checks. Soft-deleted baskets, labels, label mappings,
  output tags, and tag mappings now revive in the caller's exact transaction;
  new proof-request and sync-state entities retain that transaction as well.
  `abortAction` queries external chain status before opening an IndexedDB write
  scope, then rebinds the observation to the exact transaction ID and txid
  under the write lock before committing its decision.

- Keep shared-storage schema and process lifecycle under operator authority.
  Authenticated remote migration requests are compatibility no-ops, matching
  remote destroy requests, so a wallet tenant cannot contend on global DDL or
  initialize shared storage metadata.

- Bound authenticated proof-request reads before database and memory work.
  Knex and IndexedDB apply wallet ownership in the same query/cursor scan as
  status, partial, offset, and limit filtering. Custom providers retain a
  bounded compatibility path and must supply exact txids or a provider-native
  scoped query for wallets with more than 10,000 proof requests.

- Bound caller-selected Wallet Storage RPC offsets as well as page sizes.
  Top-level list offsets, nested find paging, and synchronization checkpoints
  are rejected before database/cursor work when they exceed the selected
  resource profile. Operators can raise the explicit ceiling for larger
  histories without changing the wire format.

- Redact internal Wallet Storage failures at every authenticated HTTP response
  boundary. JSON-RPC and action-batch upload routes preserve explicit public
  wallet errors, but generic exceptions and custom `WERR_INTERNAL` diagnostics
  now return only the stable internal-error name and default message. Detailed
  provider, database, and filesystem failures remain available through
  explicitly configured operator logging and telemetry.

- Clarify local-contact authority throughout SDK and Wallet Toolbox identity
  documentation. A saved contact is an authoritative wallet-local trust anchor
  based on the user's independent validation, analogous to accepting a
  self-signed certificate. Its infinite trust is intentionally local—not a
  third-party certification or transferable trust claim—and authenticated
  contact storage proves retention of that decision rather than the underlying
  real-world identity.

- Re-bind cryptographically authenticated identity-overlay certificates to the
  exact lookup they answer before applying trust thresholds. A dishonest lookup
  host can no longer answer an identity-key or public-attribute query with a
  different valid trusted certificate. Local contacts remain authoritative;
  contact lookup matching continues to follow the caller-installed source's
  explicit local trust contract.

- Harden local ChainTracks persistence and legacy bulk tooling. Memory-backed
  trackers no longer share state, IndexedDB and Knex require unique active
  headers and consecutive parent linkage, reorganization walks are bounded and
  fail atomically, direct admissions are authenticated, and Knex serializes tip
  mutation through an internal state row. MySQL now stores 64-character hex
  values as `VARCHAR(64)` and multi-megabyte header objects as `LONGBLOB`; the
  additive migration clears the rebuildable legacy live-header cache before
  widening fields that permissive MySQL could already have truncated. Bulk
  manifests, local readers, exporters, filesystem operations, and lock queues
  now have canonical path, byte, count, continuity, genesis, digest,
  proof-of-work, and progress bounds. Filesystem cache reads are bounded before
  allocation and authenticate writes, while the durable download budget now
  serializes reservations across processes and fails closed on an abandoned
  lock instead of silently resetting or losing allowance.

- Fix the legacy `BHServiceClient` Merkle-root cache so rejected, stale, or
  externally written roots can never become authoritative. Every verdict now
  resolves a bounded canonical header, validates its computed hash and proof
  of work, and binds it to the requested height or hash. Its HTTP reads reject
  redirects and malformed endpoints, retain whole-body deadlines, and enforce
  response and batch ceilings. ChainTracks core options are validated before
  startup, and all library/factory logging is now silent unless the embedding
  application supplies the existing optional logger.

- Treat every remote ChainTracks HTTP/SSE and WhatsOnChain HTTP/CDN/WebSocket
  response as untrusted input: retain the
  deadline through bounded body consumption, bound and idle-timeout streams,
  prohibit redirects and ambiguous endpoint URLs, validate canonical header
  bytes and proof of work, and bind network, height, hash, and reorganization
  results to each request before returning or queueing them. Submitted and live
  header queues are copy-isolated, deduplicated where applicable, and bounded.
  Service-discovered CDN links must remain credential-free public HTTPS with
  DNS-pinned Node connections, legacy history streams are range-ordered and
  chunked, and no declared target contributes to bulk chain selection before
  its complete header and proof of work have been authenticated.

- Authenticate every discovered permission token against its exact BEEF
  outpoint, canonical signed PushDrop fields, locally derived locking key, and
  signed grant content. Basket membership and tags remain selectors only. Bind
  public partial actions and all token mint, renewal, coalescing, and revocation
  flows to the exact authorized final transaction and actual input indexes.
  Include signer-authenticated storage service charges in the exact spend sent
  for permission approval, without changing the BRC-100 API or wire format, and
  fail closed on inconsistent sources or unsafe monetary arithmetic. The exact
  packed platform measurements are 2,184,519 / 520,753 / 397,289 bytes for Vite
  and 1,704,383 / 471,571 / 370,439 for esbuild (raw/gzip/Brotli), with reviewed
  ceilings of 2,230,000 / 535,000 / 410,000 and
  1,740,000 / 485,000 / 380,000 respectively. Mobile measures
  2,344,815 / 597,625 / 454,020 for Metro and
  4,579,110 / 1,919,816 / 1,489,229 for optimized Hermes bytecode, with reviewed
  ceilings of 2,400,000 / 610,000 / 465,000 and
  4,675,000 / 1,960,000 / 1,520,000 respectively.

- Bind UMP renewal to an exact canonical, field-signed predecessor owned by the
  local wallet and require one exact replacement token in the completed action.
  Bind WAB faucet funding to its exact Atomic BEEF target, output-zero R-puzzle
  commitment, actual wallet input index, and returned final transaction ID.

- Bind legacy P2PKH funding imports to the exact atomic signing target and
  final wallet transaction. Reject result-only transaction IDs, ambiguous
  outpoints, oversized or redirected provider responses, and unbounded BEEF
  recursion/source graphs before signing or allocation.

- Atomically consume BRC-103 signed-message nonces across StorageServer replicas.
  The additive `2026-09-16-001 add auth message replay claims` migration creates
  `auth_message_nonces` with a composite session-or-identity scope/nonce
  uniqueness constraint and expiry index. Signed follow-up and unsigned
  initial-request replays are both rejected. Run the migration before deploying
  the new runtime; otherwise authentication processing fails closed.

- Integrate upstream security corrections without dropping the sync recovery contracts.
  Record combined browser/mobile artifact costs and limits in the sync transfer guide.

- Validate replacement proofs across providers before reconciling stale RPC sync metadata; preserve raw transactions and checkpoints on failure.

- Start sync copies conservatively and adapt page work after committed responses.
  Validate at most eight remote proofs concurrently, draining failure work before
  rejecting the page. Preserve all proof and checkpoint checks. Record-transfer
  candidates now use 2.13.0 to distinguish them from published 2.12.0.

- Require an affirmative certifier-signature verification result before
  storing directly acquired or issuer-returned certificates. Identity overlay
  results are verified before decryption and trust scoring, so forged
  certificates cannot become wallet-held or trusted discovered identities. The
  synchronized browser Vite ceilings advance to 1,695,000 raw and 401,000 gzip,
  covering measured 1,694,211-byte and 400,048-byte bundles; Brotli is unchanged.
  The mobile Metro raw ceiling advances to 1,750,000 for the measured
  1,748,892-byte bundle. The browser esbuild raw ceiling advances to 1,323,000
  for the measured 1,321,768-byte bundle, its gzip ceiling advances to 365,000
  for the measured 364,413-byte bundle, and the optimized Hermes gzip ceiling
  advances to 1,442,000 for the measured 1,441,531-byte bytecode; remaining
  compressed ceilings are unchanged.
- Never cache, coalesce, or reuse spending approvals, give each prompt a
  distinct request identity, and paginate the complete action history before
  calculating an authorization token's prior spending.
- Require HTTPS for credential-bearing remote storage and Arcade SSE outside
  explicit loopback development, disable dependency debug output, and avoid
  serializing credential-bearing transport errors. Snapshot formats remain
  unchanged and are documented as wallet-equivalent secrets.
- Make new WAB account creation resumable when wallet setup, funding, KDF, UMP
  publication, or the final acknowledgement is interrupted. The manager accepts
  a clean missing-token result only for a server-declared pending registration,
  finalizes after successful publication, repairs a lost acknowledgement on the
  next login, and preserves fail-closed continuity for active and legacy WABs.
- Add optional bounded sync transfers for oversized records, authenticated pieces,
  durable Knex staging, full-frame SHA-256 verification, and stale-checkpoint
  rejection before merging. Add the two staging tables through migration
  `2026-09-09-001`; reverse only that migration before restarting older code. Frames are limited
  to 64 MiB and ordinary pages keep their existing transport. See
  [the transport and migration guide](./docs/sync-transfer.md).

- Upgrade IndexedDB to schema version 6 with a non-unique transaction-ID/user
  index. Use existing reference, reclaim, commission, and relation keys for
  sync lookups, avoiding repeated scans as a local wallet grows. Preserve
  user filtering, pagination, existing bytes, and duplicate transaction IDs.
  Proof-batch preflight checks resolve only requested transaction IDs through
  the existing index, preserving proof validation and primary-key ordering.
  Older clients requesting schema version 5 cannot open the upgraded database.

- Add negotiated compact sync checkpoints, reusing committed page progress while
  retaining complete writer-side ID mappings and the legacy provider fallback.
  Avoid per-scalar reviver callbacks when decoding binary JSON pages without
  changing marker escaping or byte semantics. Use the already negotiated binary
  codec for large schema-defined sync response byte arrays, reducing wire and
  authentication payload size while preserving legacy arrays and unrelated data.
  Retain authenticated full-copy,
  resume, malformed-input, and transport CPU/payload regression coverage.
  Local packed measurements are 1,701,711 raw / 401,038 gzip / 314,272 Brotli
  bytes (Vite), 1,327,368 / 364,550 / 293,224 (esbuild),
  1,753,648 / 445,136 / 345,369 (Metro), and
  3,557,663 / 1,426,740 / 1,121,821 (Hermes). The raw ceilings become
  1,702,000, 1,327,500, 1,755,000, and 3,558,500 respectively.
  Vite and esbuild gzip ceilings increase to 402,000 and 366,000 bytes.
  Hosted Linux measures 365,818 esbuild gzip bytes and 1,445,624 Hermes gzip
  bytes; the Hermes gzip ceiling becomes 1,446,500.
  The esbuild Brotli ceiling is 293,750 bytes. Asynchronous platform hashing
  for large SDK signature payloads brings the Vite Brotli ceiling to 314,500
  bytes, the Hermes raw ceiling to 3,560,000 bytes, and its Brotli ceiling to
  1,125,000 bytes (measured 1,124,446); other compressed ceilings remain unchanged.
  The added portable sync/progress and decoding paths account for
  the increase; no Node-only backend is introduced into portable bundles.

- Keep Argon2id-backed UMP v3 wallets available in React Native and other
  runtimes without WebAssembly by falling back to an asynchronously yielding,
  standards-compatible JavaScript implementation. The same KDF parameters and
  derived bytes are preserved, so existing tokens require no migration and
  WebAssembly-capable runtimes retain the faster path. The existing public
  `hash-wasm`-compatible utility contract remains intact: secret-bearing,
  non-binary-output, and non-byte-array requests stay on `hash-wasm` and are
  never reinterpreted by a host backend or fallback. Native registration is
  available from both mobile and client roots, concurrent cold callers share
  one preload attempt, and both alternative implementations validate result
  type and length. Unrelated validation errors propagate even without the
  WebAssembly global. The current-main macOS
  reference fixtures measure 1,690,925 raw / 398,461 gzip / 311,955 Brotli
  bytes with Vite, 1,319,059 raw / 362,220 gzip / 291,206 Brotli bytes with
  esbuild, 1,746,067 raw / 442,648 gzip / 343,342 Brotli bytes with Metro, and
  3,542,034 raw / 1,419,515 gzip / 1,117,531 Brotli bytes as optimized Hermes
  bytecode; hosted Linux measures 1,439,166 gzip bytes. Combined with the
  interrupted-registration recovery path above, current measurements are
  1,694,823 raw / 399,940 gzip / 312,528 Brotli bytes with Vite, 1,322,223 raw
  / 364,260 gzip / 291,914 Brotli bytes with esbuild, 1,749,694 raw / 443,665
  gzip / 344,059 Brotli bytes with Metro, and 3,549,495 raw / 1,441,622 gzip /
  1,119,600 Brotli bytes as optimized Hermes bytecode. The reviewed ceilings
  advance to 1,697,000 raw / 400,000 gzip Vite bytes, 1,324,000 raw / 365,000
  gzip esbuild bytes, 1,752,000 raw Metro bytes, and 3,552,000 raw / 1,442,000
  gzip Hermes bytes; Brotli ceilings remain unchanged.

- Extend the BRC-98/99/111 permission-module interface with an optional semantic
  `handleRequest` hook. A module can now return a conforming BRC-100 result
  directly or invoke the underlying wallet operation at most once, while
  existing `onRequest`/`onResponse` transformation modules remain compatible.
  The companion `@bsv/ecpm-permission-module` uses this hook to implement
  `p ecpm` point multiplication without adding a BRC-100 method or wire call.

- Add opt-in prepared BEEF storage for Knex-backed normal `createAction`
  funding. COOK (Create Once, Output Kept) stores a user-scoped, exact,
  independently verified and checksummed proof closure, merges valid hits
  without invoking the canonical builder, and treats every miss or cache
  failure as the existing canonical path. Missing roots and newly finalized
  managed-change transactions are queued only after foreground action work is
  complete; bounded writes, reads, and gradual backfill are separately
  controlled and default off. Reorganizations stale derived artifacts, a
  database proof epoch fences in-flight cross-process writes, purge removes
  unused rows, and prepared data remains outside wallet sync. The
  Knex worker is excluded from portable bundles. Reviewed Vite ceilings advance
  to 1,610,250 raw / 379,750 gzip / 298,000 Brotli bytes and esbuild ceilings
  to 1,255,000 raw / 346,250 gzip / 278,000 Brotli, covering local measurements
  of 1,609,783 / 379,492 / 297,253 and 1,254,603 / 344,792 / 277,384 bytes;
  hosted Linux Vite Brotli and esbuild gzip measured 297,585 and 345,711 bytes.
  The Hermes raw / gzip ceilings advance to 3,374,500 / 1,369,000 bytes,
  covering local measurements of 3,372,554 / 1,348,354 and hosted Linux
  measurements of 3,373,560 / 1,368,128 bytes; Metro and Hermes Brotli
  ceilings remain unchanged.
- Add the built-in BRC-177 `p nosend expiry` module for seconds, Unix timestamp,
  and block-height deadlines. Protected actions are prefunded through an
  accepted transaction, contain no wallet change, and retain a pre-signed
  reclaim across restarts, synchronized storage, devices, and keyless remote
  monitors. Atomic lifecycle transitions, active-storage ownership,
  fail-closed status checks, backoff-controlled recovery of terminally rejected
  reclaims, quarantined race outputs, and locally validated proof finality
  prevent duplicate reclaim activation and unsafe state regression. Wallet
  Permissions Manager authorizes module use and spending
  before prefunding, attributes the funding fee to the requesting originator,
  and rechecks the current monthly ledger before releasing the protected
  action. Existing actions and ordinary `noSend` calls are unchanged. The
  current-main macOS reference fixtures measure 1,662,220 raw / 388,763 gzip /
  305,307 Brotli bytes with Vite, 1,297,621 raw / 355,579 gzip / 285,031 Brotli
  bytes with esbuild, 1,710,494 raw / 430,613 gzip / 334,490 Brotli bytes with
  Metro, and 3,474,604 raw / 1,406,878 gzip / 1,090,948 Brotli bytes as
  optimized Hermes bytecode. The reviewed ceilings advance to 1,665,000 /
  390,000 / 307,000 Vite bytes, 1,300,000 / 357,000 / 287,000 esbuild bytes,
  1,712,000 / 455,000 / 360,000 Metro bytes, and 3,480,000 / 1,410,000 /
  1,095,000 Hermes bytes.

- Report `listOutputs` `totalOutputs` as the size of the whole result set on
  every page, in both the IndexedDB and Knex storage providers. A short final
  page previously returned only that page's length, so a client paging a large
  basket saw the total collapse to the size of the last page; an offset at or
  past the end now counts instead of inferring, and the managed-change spec-op
  no longer discards the total it already computed. Full pages, first pages,
  and empty result sets are unchanged, so no consumer migration is required.
  `balanceAndUtxos` now terminates from page progress instead of relying on the
  former collapsing total, preventing a zero-progress loop after the final page.
  The reviewed Vite raw-size ceiling advances by 500 bytes to 1,607,500,
  covering the hosted Linux measurement of 1,607,015 bytes; the Vite compressed
  and esbuild ceilings remain unchanged.

- Serialize typed AtomicBEEF and competing BEEF in wallet review errors as
  portable JSON arrays, keeping HTTP and relay error recovery compatible with
  both historical array wallets and current binary Wallet Wire wallets.
- Serialize real typed arrays portably in outbound WAB requests while
  preserving arbitrary inbound WAB JSON objects exactly.

- Accept legacy BRC-95 payment envelopes that include unrelated BEEF branches
  by reducing them to the declared transaction and its dependency closure
  before strict proof and BRC-29 validation. Malformed transactions, invalid
  proofs, and incorrectly locked payment outputs remain rejected. The shared
  helper adds 137 bytes to the local optimized Hermes fixture. The reviewed
  ceilings advance by 1,000 bytes to 3,361,000 raw and 1,362,000 gzip, covering
  the measured macOS raw size of 3,360,137 bytes and hosted Linux gzip size of
  1,361,509 bytes; the Brotli ceiling remains unchanged.

- Commit each received wallet-storage sync page and its durable checkpoint in
  one provider transaction. Large IndexedDB replications avoid thousands of
  transaction startup/commit cycles, failed pages roll back without advancing
  the checkpoint, and abort cleanup preserves the original storage error.

- Fill wallet-storage sync pages with adaptive, size-aware source queries and
  add composite SQL indexes for user-scoped proof lookups. Sync clients may
  request optional source record totals for exact progress and ETA displays;
  older clients and providers remain wire-compatible and do not incur count
  queries unless totals are requested. Remote clients also recover from a
  provider's HTTP 413 response ceiling by retrying the read-only sync request
  with a smaller chunk budget and reusing the working limit for later pages.
  Runtime validation rejects malformed remote totals, and MySQL rollback
  restores the foreign-key support index before removing the new composites.
  The retained authenticated candidate-provider benchmark fills a 250-record
  proof page with three source reads (`10, 80, 160`) on SQLite and MySQL.
  Clean macOS fixtures measure Vite at 1,609,916 raw, 379,552 gzip, and 297,188
  Brotli bytes; esbuild at 1,254,827 raw, 344,883 gzip, and 277,729 Brotli
  bytes; Metro at 1,662,714 raw, 419,740 gzip, and 326,785 Brotli bytes; and
  Hermes at 3,371,236 raw, 1,347,950 gzip, and 1,061,946 Brotli bytes. The
  reviewed ceilings advance to 1,611,000/380,000/297,500 for Vite,
  1,256,000/346,000/278,200 for esbuild, and 3,373,000/1,368,000 raw/gzip for
  Hermes. Metro and the Hermes Brotli ceiling remain unchanged.

- Make verified phone changes interruption-safe by staging the replacement key
  in WAB, publishing the UMP rotation, and then finalizing WAB. Authentication
  can recover an interrupted transition from the current or pending key and
  idempotently finish it without creating a second UMP update.

- Prune `inputBEEF` to the dependency closure of explicitly declared action
  inputs before remote request serialization and repeat the pruning on the
  server before verification and persistence. Unrelated proof branches no
  longer consume transfer or validation work or cause an otherwise valid
  action to fail; proof data required by a declared input is still fully
  validated.

- Add a local-first ChainTracks control plane for browser, mobile, and Node
  wallets, including explicit local-primary/remote-only mode, independently
  sourced consistency checks, quorum-backed exceptional fallback, local-clear
  hooks, and opt-in divergence recovery. Add a portable packaged-checkpoint
  cache contract and a Node filesystem implementation with validated reads and
  atomic writes. Coalesce concurrent immutable-file misses, centralize bounded
  fetch retries, enforce whole-response deadlines and byte ceilings, and expose
  cache/download counters and an optional upstream-byte budget. Bulk and live
  ingestion now enforce each header's declared proof-of-work target, and local
  consistency checks detect both quorum-confirmed divergence and a
  quorum-confirmed stuck height before optional recovery. The reviewed platform
  service seam also accepts a composed SDK `chainTracker` directly while
  retaining the existing client-wrapping default. The reviewed platform
  ceilings advance to 1,601,000 Vite bytes, 1,249,000 esbuild bytes, and
  3,358,000 Hermes bytes; their matching gzip/Brotli ceilings are
  377,000/296,000, 344,000/276,000, and 1,360,000/1,070,000 bytes.
- Keep ChainTracks availability independent of immutable-header verification:
  stale heights now return immediately behind a single refresh, complete
  digest/linkage/chain-work/proof-of-work validation can run in a bounded Node
  worker pool, and historical reads release the manager lock before disk,
  network, or worker waits. Filesystem caches use content-addressed objects,
  quarantine rejected entries, and promote validated legacy files without
  deleting the only retained copy. A crash-safe download ledger reserves every
  physical retry before network I/O and survives restarts; failed objects back
  off before another attempt. The reference server keeps probes local, applies
  separate historical concurrency admission, and publishes complete CDN
  generations behind an atomic pointer while retaining rollback generations.
- Age proactive pending-transaction review from immutable request creation
  time, so repeated proof polling cannot keep a rejected transaction below the
  reconciliation threshold forever. A descendant of a locally terminal parent
  now fails from that durable storage evidence; failed-parent outputs remain
  quarantined while unrelated inputs are released for reuse. The shared change
  adds about 1.1 kB to the Vite browser artifact and 3.8 kB to Hermes bytecode;
  the reviewed raw ceilings advance to 1,585,000 and 3,322,000 bytes while all
  compressed ceilings remain unchanged; the esbuild raw ceiling advances to
  1,238,000 bytes.
- Keep mainnet and testnet ChainTracks usable from browser and webview wallets:
  browser runtimes temporarily select the CORS-enabled legacy service while
  Node runtimes retain Arcade/go-chaintracks v2. `Services.getHeight` now falls
  back to WhatsOnChain if ChainTracks is unavailable and preserves the original
  ChainTracks error when both providers fail.
- Route `ttn` wallets through the isolated `teratestnet` overlay preset and
  enable the public TTN Arcade broadcaster/proof provider by default. TTN does
  not register the incompatible legacy ARC BEEF fallback. Other chain defaults
  are unchanged, and an empty Arcade URL explicitly disables Arcade.
- Reconcile Arcade broadcast outcomes as durable wallet state. Retryable
  locktime and parent conditions remain pending, while validator failures fail
  the request and explicit missing-input or conflict evidence atomically fails
  every local transaction copy and quarantines its wallet-owned inputs without
  depending on WhatsOnChain. Cached accepted/seen labels can no longer revive a
  terminal conflict; only a mined event whose Merkle proof validates through
  the configured chain tracker may repair it. Arcade also participates in the
  shared transaction-status service so double-spend review remains conservative
  on networks with no explorer. A scheduled paged pass also reconciles aged
  pending requests from durable Arcade lifecycle state, including orphan-mempool
  losers whose SSE event was missed; mined/known evidence wins over rejection.
  Inconclusive or absent UTXO providers no longer
  masquerade as a spent-output verdict in invalid-change release, stale-input
  reconciliation, proof recovery, or storage diagnostics. Invalid-change review
  returns conclusive read-only findings plus unknown diagnostics. Direct release
  blocks atomically with machine-readable `WERR_UTXO_REVIEW_INCONCLUSIVE` when
  any result is unknown. Monitor Admin uses bounded, five-second-deadline pages
  and can explicitly release the confirmed-spent subset while retaining unknowns;
  every mutation rechecks ownership/allocation under lock and records audit
  evidence. Monitor Admin scans by default and requires explicit confirmation.
  The
  Arcade SSE cursor advances only after both event storage work and cursor
  persistence succeed; either failure leaves the event queued for ordered retry.
- Replace 32-satoshi default-basket fragments with a progressive liquidity
  policy targeting 144 useful 5,000-satoshi outputs. New actions create at most
  eight outputs from real surplus and migrate at most four fee-positive legacy
  fragments, while a same-tier compatibility plan guarantees that optional
  shaping cannot refuse an action the former planner could fund. Explicitly
  funded actions materialize change from their existing surplus without
  gathering pool inputs, and SQLite policy migrations use sync-compatible UTC
  ISO timestamps.
- Prefer completed, then unproven, then sending parents. Plans above 16 inputs
  compare exact transaction-plus-BEEF bytes before accepting pending ancestry;
  pending change remains an unconditional last-resort funding source. Align
  action-batch reservation/planning and add a read-only Monitor liquidity
  report. All work limits are configurable and accept `-1` for explicit
  operator-selected unlimited behavior.
- Restore delayed broadcast for durable permission-token persistence. Permission
  grants no longer inherit network-broadcast latency; the managed-change policy
  handles queued ancestry without hiding it or preferring it over settled funds.
- Isolate each in-memory action batch by explicit staged-output or `sendWith`
  membership, so unrelated immediate actions and `noSend` roots cannot be
  captured by or commit a workspace. Add an exact-input resume protocol for
  expired leases, structured lifecycle errors, and a provider-enforced
  cumulative reservation limit that defaults to 256 outputs and can be
  configured, including `-1` for operator-selected unlimited operation.
- Keep the combined action-batch, managed-liquidity, browser-fallback, and
  fail-safe reconciliation browser/mobile cost bounded by exact packed-artifact
  contracts. Local verification measures 1,557,683 raw / 366,927 gzip / 287,337
  Brotli bytes with Vite, 1,215,983 raw / 333,466 gzip / 268,497 Brotli bytes
  with esbuild, 1,617,544 raw Metro bytes, and 3,271,146 raw / 1,302,110 gzip /
  1,025,812 Brotli Hermes bytes. Reviewed raw ceilings are 1,561,000 Vite bytes,
  1,220,000 esbuild bytes, 1,710,000 Metro bytes, and 3,275,000 Hermes bytes;
  compressed ceilings remain independently governed.
- Fix `WalletStorageManager.getStoreEndpointURL` / `getStores().endpointURL` to
  duck-type provider `endpointUrl` instead of matching
  `constructor.name === 'StorageClient'`. Production minifiers rename classes,
  so the name check left remote stores with `endpointURL: undefined` while
  sync still worked; clients that select a backup by URL (make primary) failed.
- Let Storage Server operators select an explicit listener host while retaining
  the historical omitted-host behavior for existing callers. The official
  Wallet Infrastructure image uses this to bind direct-mode traffic on IPv4
  and to keep the application listener on loopback behind nginx.
- Preserve forward-compatible Storage Server browser preflights by accepting
  additive well-formed request headers when operators have not configured a
  strict `WALLET_STORAGE_CORS_ALLOWED_HEADERS` list.
- Restore completed `createAction` and `signAction` Atomic BEEF results to
  numeric arrays at the public wallet boundary so legacy BRC-100 JSON bridges
  preserve their historical wire shape. Typed byte arrays remain supported by
  `AtomicBEEF` and binary Wallet Wire transports.
- Fix credential-free Arcade/go-chaintracks bootstrap when ChainTracks bulk
  storage is empty. A first batch is now accepted only from height zero and is
  still checked for continuity, proof of work, file integrity, and the exact
  configured network genesis before it becomes available.
- Make ChainTracks credential-free by default on mainnet, testnet, and
  TerraTestNet through the public Arcade/go-chaintracks v2 HTTP and SSE APIs.
  Add explicit STN and Terra Scaling TestNet support, exact per-network genesis
  headers, isolated in-memory storage, and remove silent testnet aliases.
- Add prioritized bulk/live source failover, locally validated last-good height
  operation, source health reporting, bounded request timeouts, browser-safe SSE
  reconnection, network checks, and a globally rate-limited anonymous
  WhatsOnChain fallback for mainnet/testnet. WhatsOnChain keys remain optional
  and rejected configured keys retry header/info requests anonymously.
- Preserve the default automatically negotiated in-memory `noSend` batching and
  `sendWith` lifecycle introduced in #289. Expand inherited txid-only proof
  ancestors for cold clients, preserve caller-declared known txids, report the
  actual viable-change funding shortfall, and document aborting listed staged
  actions by transaction ID.
- Collapse fragmented `createAction` storage work into one atomic write
  transaction, batch proof retrieval and compound-proof validation, overlap
  independent proof reads with persistence, bulk-insert untagged outputs, and
  batch canonical P2PKH verification. The retained 153-input authenticated
  remote PXC workload is below 500 ms at p95.
- Reuse parsed root and counterparty keys and one BRC-42 shared secret per
  counterparty while signing managed BRC-29 inputs, keep funding selection and
  transaction-size accounting linear, and avoid redundant BEEF validation,
  unused process reads, and unconditional commission reads on the successful
  path. Generated scripts, signatures, fees, input ordering, BEEF bytes, and
  error diagnostics remain equivalence-tested.
- Add bounded-cardinality spans for proof decode/merge, persistence, signing,
  verification, result assembly, serialization, and server-side processing.
  No telemetry header or protocol field is added; BRC-103/104, AuthFetch, Auth
  Express Middleware, AuthSocket, JSON-RPC, and wallet wire behavior are unchanged.
- Coalesce only recent timestamp-only touches for already-authenticated shared
  Knex sessions, while immediately persisting every authentication and
  certificate transition. This removes a synchronous replicated PXC write from
  the normal RPC path; exact per-request persistence remains available with
  `touchIntervalMs: 0`.
- Make expired action-batch reservations non-blocking in indexed queries and
  repair MySQL rollback support indexes. Existing databases migrate through the
  normal Knex path, and full PXC down-to-empty/re-upgrade is regression-tested.
- Make UMP account lookup resilient to stale SLAP advertisements and partial
  overlay failure. One verified matching token establishes an existing account;
  otherwise one clean empty response establishes a new account. Malformed,
  rejected, empty, and unavailable peers cannot veto a verified token, and
  malformed or unavailable peers cannot veto a clean empty response. Lookups
  with no usable response remain errors; WAB existing-account continuity still
  prevents replacement-wallet onboarding.
- Resolve competing verified UMP tokens on on-chain proof. A candidate spent
  anywhere in another candidate's BEEF ancestry is superseded (evidence merged
  across hosts serving different depths; ancestry walked iteratively so deep
  update chains cannot exhaust the stack). Forked candidates resolve only when
  exactly one provably consumed a same-identity predecessor token, which
  requires the account's keys; anything less decisive stays an error so a
  wrong token can never be chosen silently. Resolved conflicts report a
  `supersededTokens` count in lookup telemetry.
- Plan legacy `createAction` funding against the exact unreserved managed-change
  set before persistence, claim the selected inputs atomically in one storage
  transaction, and fail economically impossible fragmented wallets before
  inserting a transaction row. Add targeted Knex and IndexedDB indexes and
  remove IndexedDB's per-output transaction-status lookup.
- Avoid building full known-txid indexes on the common single-proof path and
  report privacy-safe createAction candidate, funding, proof-fetch, BEEF merge,
  trim, serialization, and known-history timings. BRC-103/104, AuthFetch, Auth
  Express Middleware, AuthSocket, JSON-RPC, and wallet wire behavior are unchanged.
- Keep remote-storage trace correlation inside the telemetry sink instead of
  adding unsupported headers to AuthFetch requests. BRC-103/104, AuthFetch,
  Auth Express Middleware, AuthSocket, JSON-RPC, and storage wire behavior are
  unchanged.
- Point Wallet Toolbox contributors and AI agents to the canonical stack-level
  contribution and quality policy; keep client and mobile candidate versions
  in release lockstep without changing runtime behavior.
- Harden storage, action-batch, remoting, WAB, authentication, chaintracker,
  and monitor implementation paths while preserving persisted schemas,
  positional call compatibility, and public wallet/storage contracts.
- Refresh compatible rate-limit, MySQL, and React Native build dependencies;
  consolidate entropy, Merkle-path, and action-batch iteration without
  changing persisted data, generated paths, or public wallet contracts.
- Remove generated SQLite test databases before and after every Jest run so
  repeated local validation cannot silently consume unbounded disk space.
- Ship the Express declaration dependency required by the public storage
  server, edge-policy, and rate-limit declarations. Validate authenticated
  storage identities explicitly and normalize multi-value Express 5 headers
  instead of relying on implicit request augmentation or scalar headers.
- Add capability-negotiated action-batch manifest format 2 without changing
  BRC-100. It derives source/output scripts from the authenticated transaction
  graph, retains only the external proof frontier, bulk-loads shared storage
  rows, and commits an already prepared manifest by semantic digest. Version-1
  providers and clients retain their existing behavior.
- Add authenticated `ABP1` multi-blob uploads with bounded gzip/Brotli/identity
  negotiation, decompression limits, prepared-manifest authorization, per-item
  content verification, bounded concurrency, and one-transaction bulk storage.
  The physical request limit chunks unbounded logical transactions; it is not
  a script or consensus limit.
- Add optional script-verifier injection to Wallet, setup helpers, and local
  storage providers. Internal checks use explicit consensus context, distinguish
  resource exhaustion from invalid scripts, and continue verifying resolvable
  inputs when another source transaction is intentionally omitted.
- Retain typed bytes through action-batch planning, hashing, validation, and
  chunk assembly; preload external inputs and shared metadata once per atomic
  manifest; and convert Atomic BEEF only at the historical public `number[]`
  boundary without changing BRC-100 or storage protocol contracts.
- Make StorageServer, AdminServer, and the reusable ChaintracksService
  credential-free public-CORS compatible by default, with opt-in exact origin
  lists and configurable CSP/browser response headers. Add bounded parsers,
  in-flight work and Node connection limits, stable non-sensitive errors, and
  metadata-only request logging. Storage RPC work remains protected by
  BRC-103 identity, per-IP/per-identity limits, method allowlisting, and
  optional payment policy.
- Bound StorageServer work per source IP before BRC-103 authentication and per
  identity before payment/RPC handling. Both stages support shared stores, and
  proxy trust now requires an explicit hop/subnet/predicate configuration.
- Harden CWI/WAB account continuity so overlay failures, malformed or ambiguous
  UMP results, and snapshot-load failures cannot silently enter new-user
  onboarding. Add an expiring WAB auth session, legacy-compatible WAB account
  status inference, canonical E.164 phone identity, bounded KDF/snapshot
  parsing, and fail-closed UMP renewal/broadcast behavior.
- Replace WAB's endpoint-by-endpoint raw `fetch` calls with one typed transport
  enforcing HTTPS (localhost excepted), timeouts, request/response limits,
  redirect and ambient-credential protection, correlation IDs, and privacy-safe errors.
  Wallet authentication, UMP, WAB, and snapshot events now support the SDK's
  opt-in generic telemetry sink without reporting keys, snapshots, payloads,
  OTPs, or Shamir shares.
- Add automatically negotiated, in-memory planning for dependent `noSend` workloads. Capable
  storage providers reserve funding once, perform middle action planning and signing without
  persistence round trips, and atomically commit the complete workspace on `sendWith`. Existing
  BRC-100 arguments and results are unchanged, and providers without `actionBatch: 1` retain the
  legacy path. SQLite, MySQL/Knex, IndexedDB, authenticated remote clients, browser, and mobile
  builds share the same capability contract.
- Add leased per-output batch reservations, expiry cleanup, adaptive pool extension, idempotent
  manifest commits, inline content-addressed blobs up to 4 MiB, and authenticated binary uploads
  in provider-sized chunks with four-way bounded concurrency for larger batches. Broadcast remains
  outside the atomic persistence transaction.
- Make batch funding converge on fragmented wallets at production fee rates. Reservation targets
  include the fee and viable-change overhead of an added input, reactive extensions request only
  the remaining shortfall, and EWMA runway extensions subtract unconsumed reserved funding without
  compounding after empty or partial responses. The regression runs 16 independent actions through
  both the in-process and authenticated remote-storage paths and commits the complete batch.
- Bind remote batch authorization exclusively to the BRC-103 authenticated identity and its active
  storage provider, ignoring caller-supplied user IDs and active-state claims. Restrict JSON-RPC
  dispatch to the public remote-storage protocol so authenticated callers cannot invoke low-level
  provider methods, and rate-limit authenticated RPCs per identity key without limiting workspace
  length. Unauthenticated and cross-user batch-management regressions cover the boundary.
- Replace the cumulative 64-output reservation ceiling with repeatable extensions bounded to 64
  outputs per storage call. Workspaces and spend chains no longer have an action-count or confirmed
  funding-input ceiling; an 80-action independent batch crosses the old boundary and commits.
- Add a retained workload benchmark covering 1, 10, 50, and 250 actions across dependent,
  independent, mixed-input, and two-step signing models, four script sizes, and 25/100/250 ms
  storage latency. Run it with `pnpm --filter @bsv/wallet-toolbox bench:action-batch`.
- Release prep for `2.4.2`: transaction-pipeline, BEEF fetching, and binary transport
  performance improvements described below, published in lockstep for Node, browser, and mobile.
- Transaction pipeline performance: reuse parsed BEEF through `createAction`/`signAction`, retain
  typed bytes internally until persistence compatibility boundaries, and avoid reparsing Atomic
  BEEF during internalization and broadcast preparation.
- Fetch independent BEEF ancestor frontiers and allocated-change proofs with bounded concurrency,
  deterministic merge order, Set-based deduplication, and configurable `maxConcurrency`.
- Negotiate compact base64 JSON-RPC binary values across Node, browser, and mobile clients while
  preserving numeric-array requests and responses for old servers and clients. A 1 MiB payload is
  62.7% smaller on the wire than legacy byte-array JSON.
- Treat non-finite ancestor-fetch concurrency values as the safe default instead of silently
  returning incomplete BEEF, reject malformed binary JSON base64, and decode deeply nested JSON
  iteratively so hostile input cannot overflow the JavaScript call stack.
- Keep binary JSON-RPC requests in the legacy numeric-array format by default so rolling deployments
  cannot route a negotiated request to an older server instance. Homogeneous endpoints can opt in to
  compact requests with `StorageClientOptions.binaryRequests`; compact responses remain negotiated.

- Release prep for `2.4.2`: add a Knex-backed async BRC-103 session manager,
  the shared-session schema migration, and `StorageServer.sessionManager`
  injection so authenticated requests can move safely between replicas without
  sticky routing. Session writes reject stale cross-replica state, expire after
  a configurable TTL, and support explicit pruning. Also add an opt-out that
  skips both per-RPC logging and request-parameter serialization, and add a
  `monitor_events.created_at` index for production proof-latency correlation.
  Declare the runtime `body-parser` and `dotenv` imports explicitly;
  `auth-express-middleware@2.1.1` likewise declares its `mime-types` runtime
  import so strict package managers do not fail when loading the built packages.

- Release prep for `2.4.2`: proof completion now discovers every local
  transaction row sharing the proven txid, repairs notification-set drift from
  concurrent multi-user `internalizeAction` calls, and idempotently completes
  any local copy omitted by a last-writer-wins notification update.

- Release prep for `2.4.1`: define one managed-change policy across Knex and IndexedDB allocation,
  counting, default balance reporting, `balanceAndUtxos`, and `noSendChange`.
  Only complete BRC-29 signer metadata is eligible; custom rows remain visible
  through raw default-basket listing for recovery. `internalizeAction` now
  rejects basket insertion into `default`, prevents managed change from being
  reclassified, promotes verified legacy BRC-29 rows through `wallet payment`,
  and permits incompatible custom rows to be swept to non-default baskets
  without changing wallet balance.

- Release prep for `2.4.0`: security fix for `GHSA-36f9-7rg5-cpf8`. `buildSignableTransaction` now verifies that storage-returned outputs match the caller's requested `args.outputs` before signing (rejects substituted/altered/reclassified/missing outputs), and rejects any unrequested output that isn't client-derived change or a single commission output bounded by `MAX_STORAGE_COMMISSION_SATOSHIS`. `WalletPermissionsManager.createAction` independently verifies requested outputs are present in the signable transaction before authorizing, as defense-in-depth. Protects against a malicious or compromised `StorageClient` operator substituting or injecting outputs that would be signed and broadcast without the caller's knowledge.

- Release prep for `2.3.3`: add Arcade-first wallet service wiring, go-chaintracks
  live client/SSE support, resilient ARC/Arcade status handling, monitor
  rebroadcast safeguards, and callback-token redaction for Arcade SSE logs.

- **Public API change**: `AbortActionResult.aborted` is now typed `boolean` (was the literal `true`). The wallet returns `aborted: false` when it positively confirms the underlying transaction is already on chain (mined or known to mempool) and the abort therefore should not proceed. Callers branching on `result.aborted` should treat `false` as "refused due to on-chain confirmation" and typically follow up with `internalizeAction`. Service-unreachable conditions return `aborted: true` (with an `abortAction-offline-fallback` history note) — refusal is reserved for positive on-chain confirmation, per BRC-100.

- Fix: close the nosend orphan-output failure mode. A `nosend` transaction (created via `createAction({noSend:true})`) could be externally broadcast and confirmed on chain before any `internalizeAction` or `Monitor.TaskCheckNoSends` cycle retired its `nosend` status. Before this change, two paths could then destroy the wallet's bookkeeping for the chain-confirmed tx: `StorageProvider.abortAction` unconditionally promoted `transactions.status` to `'failed'` and `proven_tx_reqs.status` to terminal `'invalid'`, hiding every output the tx produced (including the wallet's own auto-fund change) from the `listOutputsKnex` `txStatusAllowed` filter; and `specOpNoSendActions.postProcess` (bulk-abort path) blanket-set `tx.status = 'failed'` regardless of per-row outcome. Additionally `mergedInternalize` never advanced `transactions.status` or `proven_tx_reqs.status` out of `nosend`, so even a correctly-issued post-broadcast `internalizeAction` silently no-op'd on the lifecycle. Four fixes in defense-in-depth: (1) `mergedInternalize` retires the nosend lifecycle (transition to `unproven` + req `unmined`, or all the way to `completed` if the BEEF carries a BUMP); (2) `Monitor.processNewBlockHeader` now nudges `TaskCheckNoSends.checkNow` alongside the existing `TaskCheckForProofs.checkNow` nudge, wiring up the documented-but-orphaned per-block trigger; (3) `StorageProvider.abortAction` chain-checks signed `nosend` txs via `services.getStatusForTxids` and returns `aborted: false` for `mined` or `known` (mempool-aware) txs without throwing; (4) `specOpNoSendActions.postProcess` pre-filters chain-known rows before bulk-abort and honors per-row `aborted: false` returns so race-window rows that became chain-known mid-page leave their status as `nosend` rather than being blanket-set to `failed`. Service-unreachable handling proceeds with the abort and writes an `abortAction-offline-fallback` history note for forensic audit — abort must remain possible when network confirmation is impossible. One residual edge case (backend returns success+`unknown` for a tx that is actually on chain) is documented in the PR; mitigations include the per-block `TaskCheckNoSends` nudge eventually self-healing and caller-side multi-source chain verification.

- Optimization: `TaskCheckNoSends` aging schedule on the block-triggered `checkNow` path. The unfiltered per-block scan would do an unbounded number of external `getMerklePath` lookups per block as a wallet's `nosend` set grows (escrow, un-aborted tests, abandoned batches). The new schedule keys on row age: rows fresher than 5 min are skipped entirely (protecting in-flight batched-tx workflows that chain `createAction({noSend:true, sendWith:[...]})` builds); 5 min – 1 hr rows check on every trigger; older rows progress to `~hourly` (block-height % 6), `~daily` (% 144), and `~weekly` (% 1008) cadences. Each row's modulo offset is keyed by its `provenTxReqId` so same-tier rows are staggered across the cycle (`(blockHeight + provenTxReqId) % tierInterval === 0`) rather than all firing on the same block. The scheduled daily (no-`checkNow`) cadence is unchanged and still scans every row, providing a safety net for externally-broadcast unmined `nosend` txs regardless of age.

## wallet-toolbox 2.1.27

- Add optional `contactSource` (and exported `ContactSource` / `ContactRecord` interfaces) on `WalletArgs` and the `Wallet` class. When provided, `Wallet.discoverByIdentityKey` consults the local contacts source **before** the in-process `_overlayCache` and before any network call; on a hit, the overlay is not queried at all. `Wallet.discoverByAttributes` consults the contact source's optional `findByAttributes` when present. Contact-source failures are swallowed and fall through to the existing network path so the network is never gated on a flaky contact store. A caller-installed contact source is an explicit personal trust anchor: its records are locally authoritative, not third-party certifier attestations. Synthetic contact results default to type `contact`, use empty certificate-proof fields, and receive infinite trust to express that local policy decision.
- `Wallet.discoverByIdentityKey` and `Wallet.discoverByAttributes` accept `forceRefresh?: boolean`. When `true`, both the contacts short-circuit and the 2-minute `_overlayCache` are bypassed so the network is consulted fresh — useful for a manual refresh action.
- `identityUtils.parseResults` now yields to the host runtime between certificates on UI runtimes (browser / React Native, detected at call time). On Node the yield is skipped to avoid timer overhead. Same total work; the JS thread no longer owns the frame for the duration of the loop, so menu taps and scroll keep working while a large identity result is parsed.
- `identityUtils.parseResults$` — new async-iterable form that emits each successfully parsed `VerifiableCertificate` as soon as it's ready, for callers that want progressive rendering.
- `queryOverlay` widens the per-call grace window for `ls_identity` queries to 300 ms via the new `LookupQueryOptions.graceMs`, so more in-sync identity hosts contribute outputs before the query resolves.
- `@bsv/sdk` dependency switched to the local workspace via `workspace:^2.1.1` so SDK changes flow through without an intermediate publish. Publish-time tooling rewrites `workspace:` ranges to concrete versions.

## wallet-toolbox 2.1.26

- Fix: auto-evict confirmed-stale inputs after any failed broadcast, regardless of how the broadcaster classifies the failure. When a tx is marked failed, `updateTransactionStatus(failed)` previously restored ALL consumed inputs to `spendable: true` to support transient retry. That's correct for fee/script/malformed failures where inputs are still UTXOs, but wrong for cases where the input has been spent on chain by a different tx — the wallet then picks the same already-spent UTXO on the next createAction → infinite missing-inputs broadcast loop. The new `markStaleInputsAsSpent` helper runs after `updateTransactionsStatus(failed)` and queries `services.isUtxo` per consumed input (concurrently across inputs via `Promise.all`), overriding `spendable: false` only for inputs the chain authoritatively confirms are spent. Inputs still on chain (transient/false-positive failures) keep the existing retry semantics. Service errors leave inputs untouched (eviction is opt-in based on positive evidence). Helper is broadcaster-agnostic — applies to ARC's `doubleSpend` (`SEEN_IN_ORPHAN_MEMPOOL`) and to WhatsOnChain/Bitails `invalidTx` (`missing-inputs`) classifications alike. Pre-broadcast races where concurrent createActions reach the same UTXO across separate app processes remain out of scope; that's a separate class of double-spend with its own design space (TaskReviewUtxos enqueue, locked-input semantics).

## wallet-toolbox 2.1.21

- Fix spending authorization bypass in querySpentSince, PR#150

## wallet-toolbox 2.1.20

- Update cdn.projectbabbage.com valid blockheaders file hash.
-

## wallet-toolbox 2.1.19

- Merge PR#146. GenerateChange change to better handle dust situations. Redundant trimInputBeef knownTxids safety check.
- recovery-key-and-password fix

## wallet-toolbox 2.1.18

- fix provideRecoveryKey guard blocking recovery-key-and-password mode
- set authenticationFlow to existing-user after recovery key token lookup

## wallet-toolbox 2.1.17

- add admin web server for visibility into storage and monitor by operations admin
- add recentlyActiveUsers to StorageProvider with optimized override in StorageKnex

## wallet-toolbox 2.1.16

- update Services getStatusForTxids to internally handle provider batch limit

## wallet-toolbox 2.1.15

- audit fix

## wallet-toolbox 2.1.14

- fix update timestamp on all updated currencies

## wallet-toolbox 2.1.13

- update all supported currencies in single exchangeratesapi.io request.

## wallet-toolbox 2.1.12

- Add fundWalletFromP2PKHOutpoints

## wallet-toolbox 2.1.11

- Add UMP v3 token support with Argon2id password key derivation.
- Introduce `derivePasswordKey()` abstraction that dispatches to Argon2id for v3 tokens and PBKDF2-SHA512 (7777 rounds) for legacy tokens.
- Use `hash-wasm` for password-key derivation support in browser/webview-compatible contexts.
- Extend `UMPToken` with optional `umpVersion` and `passwordKdf` metadata fields.
- Update `buildAndSend` to write v3 KDF metadata fields (`umpVersion`, `kdfAlgorithm`, `kdfParams`) to on-chain tokens.
- Update `parseLookupAnswer`, `serializeUMPToken`, and `deserializeUMPToken` to parse and round-trip v3 KDF metadata.
- Export `ARGON2ID_DEFAULT_*` constants (`iterations`, `memoryKiB`, `parallelism`, `hashLength`).
- Keep legacy token behavior unchanged.

## wallet-toolbox 2.1.10

- TaskReviewUtxos added
- TaskReviewProvenTxs added
- TaskReviewDoubleSpends added
- exchangeratesapi.io api key removed from Services. Defaults changed to rely on public chaintracks service which has private api key.
- Fix bugs in TaskSendWaiting
- Add Task namespace with all monitor tasks exports.
- adminStats now splits out abandoned transactions from failed.
- admin site support changes.

## wallet-toolbox 2.1.9

- Fix batch sending bug in TaskSendWaiting

## wallet-toolbox 2.1.8

- Drop no longer required verifyAndRepairBeef method
- Simplify collectCommission tests in offsetKey.test.ts
- Remove duplicate BulkFileDataReader class.
- Reorg createDefault*ChaintracksOptions to reduce duplicated code.
- Reorg auth-method-interactors
- Flip waitForAuthentication grouped permission request event (now first) and activation (now second)

## wallet-toolbox 2.1.7

- Sonarqube recommended changes...

## wallet-toolbox 2.1.6

- Improve change-making algorithm: cap change outputs per transaction to 8 (gradual UTXO pool build-up, smaller BEEFs). Enforce dynamic dust floor so no change output is worth less than 2× the fee to spend it.

## wallet-toolbox 2.1.5

- Update deps, docs, lint

## wallet-toolbox 2.1.4

- Change `Monitor`: Add SSE event hooks.
- Add `ArcSSEClient` to drive SSE event hooks on mobile

## wallet-toolbox 2.1.3

- Change `Monitor`: no retry for invalid beefs in TaskSendWaiting. Cleanup logging.

## wallet-toolbox 2.1.2

- Fix Chaintracks no longer hangs if bulk ingestor fails to reach chain tip.

## wallet-toolbox 2.1.1

### Add `teratest` and `mock` chain types

- Change `Chain` type from `'main' | 'test'` to `'main' | 'test' | 'teratest' | 'mock'`.

**`teratest` chain:**

- Add ARC URL `https://arc-teratest.taal.com` for the teratest network.
- Chaintracks URL follows existing `${chain}net-chaintracks.babbage.systems` pattern.
- WhatsOnChain URL follows existing `https://api.whatsonchain.com/v1/bsv/${network}` pattern.
- Bitails is not available on teratest (only `main` and `test`).

**`mock` chain — full self-contained mock blockchain:**

- Add new `src/mockchain/` module with `MockServices`, `MockChainTracker`, `MockMiner`, `MockChainStorage`, and merkle tree utilities.
- `MockServices` implements the `WalletServices` interface against a local SQLite database (3 tables: `mockchain_block_headers`, `mockchain_transactions`, `mockchain_utxos`).
- Transactions are validated with full script execution via `@bsv/sdk` `Transaction.verify()`.
- Coinbase maturity rule enforced (100 block confirmations required before spending).
- On-demand block mining via `MockServices.mineBlock()`.
- Chain reorganization simulation via `MockServices.reorg()` with `txidMap` for controlling which transactions land in which new blocks.
- Add `TaskMineBlock` monitor task for periodic mining (10 minutes) with `mineNow` static flag for on-demand triggering.
- `Monitor.services` type widened from `Services` to `Services | WalletServices` to support mock chain.
- `Services` class, `createDefaultWalletServicesOptions`, and external service providers (`WhatsOnChain`, `Bitails`) throw explicit errors if instantiated with `'mock'` chain.

**Explicit chain handling across codebase:**

- Convert chain-dependent ternaries to explicit switch statements in `toWalletNetwork`, `genesisHeader`, `Bitails` constructor, WoC WebSocket ingestors, and `ChaintracksStorageNoDb`.
- Each chain value (`main`, `test`, `teratest`, `mock`) is handled explicitly rather than falling through a catch-all else branch.

## wallet-toolbox 2.0.24

Optimize createAction (fewer db transactions)
Add postBeef services soft timeout failover
PR 130 randomBytesHex in Setup

## wallet-toolbox 2.0.23

Add output table indices to speed up listOutputs and createAction

## wallet-toolbox 2.0.20

Add BRC-115 new manifest specs to support group and counterparty permissions.

## wallet-toolbox 2.0.19

Add BRC-114 action time labels for filtering actions by creation time.

## wallet-toolbox 2.0.18

Update bsv/auth-express-middleware 2.0.4

## wallet-toolbox 2.0.17

Update @bsv/sdk to 2.0.4 to fix StorageServer failing from stale AuthFetch sessions.

## wallet-toolbox 2.0.9

Added support for more currency types.

## wallet-toolbox 2.0.8

Add check for cross session signAction errors.

## wallet-toolbox 2.0.7

Add StorageClient.man.test.ts to stress test storage.babbage.systems

## wallet-toolbox 2.0.5

Change sqlite support to better-sqlite3, all tests resolved. Support for existing databases confirmed.

## wallet-toolbox 2.0.4

- Added better group permissions and PACT protocol support
- Added new function for mass revokation of permissions and optimized permission granting flow
- Promise.all!!!

## wallet-toolbox 2.0.3

Hide customInstructions from listActions results.

## wallet-toolbox 2.0.2

Restore upgrade to better-sqlite3

## wallet-toolbox 2.0.0

Update to bsv/sdk 2.0.0

Change sqlite support to better-sqlite3

Changes to improve computing balances (sum of satoshis) over various sets of wallet spendable outputs:

- Added optional ListOutputsArgs argument to Wallet balance method. This enables using the same arguments in a call to listOutputs and balance. This method injects the specOpWalletBalance string constant into the appropriate basket or tag property and returns totalOutputs as its result.
- Fully optimized specOpWalletBalance processing within listOutputsKnex to use SQL sum(satoshis). Much faster than returning arrays of outputs and summing WalletOutput results.
- specOpWalletBalance can now be specified as a ListOutputsArgs tag value. This enables computing sum of satoshis on any basket and with optional tag filtering.
- Implement BRC-112

## wallet-toolbox 1.7.24

- Add full P-label (permissioned label) support per BRC-111 specification.
- Implement P-label format validation: p <moduleId> <payload> with strict parsing rules.
- Updated createAction, internalizeAction, and listActions to handle P-labels with permission module delegation.
- Add comprehensive test coverage for P-label delegation, multi-module chaining, and format validation.
- Added small fix to reject pending promises on grantGroupedPermission error.

## wallet-toolbox 1.7.17

- Fix push.yaml to sync versions, correct root package contents (no mobile), and publish client and mobile

## wallet-toolbox 1.7.15

- Fix specOpInvalidChange to always ignore unbasketted outputs.
- Update dependency to bsv/sdk 1.9.24

## wallet-toolbox 1.7.13

- Fix moreSatoshisNeeded amount in WERR_INSUFFICIENT_FUNDS (was releasing allocated change before saving value).

## wallet-toolbox 1.7.12

- Add pluggable permissions module system (`PermissionsModule` interface) for custom P-basket and P-protocol handlers
- Add `permissionModules` config option to `WalletPermissionsManager` for registering scheme-specific modules
- Support request/response transformation chaining across multiple modules
- Add comprehensive test suite covering P-module delegation, chaining, and error handling

## wallet-toolbox 1.7.11

- Change logging tweaks.

## wallet-toolbox 1.7.6

- Change `WalletLogger` json name from logs[0]

## wallet-toolbox 1.7.5

- Add `WalletLogger` flushFormat property.

## wallet-toolbox 1.7.4

- Really Add `WalletLogger` to package exports (client, and complete).

(Still have to update top level index.all importing index.client importing index.mobile).

## wallet-toolbox 1.7.3

- Add `WalletLogger` to package exports (mobile, client, and complete).

## wallet-toolbox 1.7.2

- Add `WalletLogger` aggregate logger class for use by `Wallet`, `StorageClient` and `StorageServer`,
  implementing the `WalletLoggerInterface` released in latest `@bsv/sdk`.
- Delete `validationHelpers.ts` from `sdk` folder and update code to reference functions and types moved to
  `Validation` namespace exported from `@bsv/sdk`.

## wallet-toolbox 1.7.1

- Add optional skipInvalidProofs to StorageGetBeefOptions

## wallet-toolbox 1.7.0

- Update dependency to @bsv/sdk 1.9.3, makinig this new version a minor bump as well
- Add optional chaintracker to StorageGetBeefOptions
- Add WERR_INVALID_MERKLE_ROOT exception (code 8).
- Change add spendable value to WERR_INVALID_PARAMETER message thrown by createAction

## wallet-toolbox 1.6.43

- Change WERR toJson methods to add code property for HTTPWalletJSON rethrow support.

## wallet-toolbox 1.6.42

- Change WalletPermissionsManager changes

## wallet-toolbox 1.6.41

- Change WalletPermissionsManager changes

## wallet-toolbox 1.6.40

- Change correct import of WERR_REVIEW_ACTIONS in createActions.ts to wallet-toolbox package.

## wallet-toolbox 1.6.39

- Change WalletError unknownToJson error to resolve unknown toJson error.

## wallet-toolbox 1.6.38

- Update to @bsv/sdk 1.8.10

## wallet-toolbox 1.6.37

- Change validationHelpers validateBase64String now polynomial time, sync changes on bsv/sdk
- Change log throw of dummy WERR_REVIEW_ACTIONS.

## wallet-toolbox 1.6.35

- Change specOp WERR_REVIEW_ACTIONS throw to storage layer.

## wallet-toolbox 1.6.34

- Change StorageServer / StorageClient to rethrow WERR errors including WERR_REVIEW_ACTIONS
- Change ChaintracksChainTracker to default to new public services.
- Add WalletError.test.ts and resolve issues related to WERR_errors
- Add retry support to ChaintracksFetch download method to handle WoC rate limits.

## wallet-toolbox 1.6.33

- Add schema migration: outputs spendable index.

## wallet-toolbox 1.6.31

- Change throw WERR_REVIEW_ACTIONS if an input's spentBy is valid

## wallet-toolbox 1.6.30

- Add txid index to proven_tx_reqs table in storage knex schema

## wallet-toolbox 1.6.29

- Add txid index to transactions table in storage knex schema

## wallet-toolbox 1.6.28

- Fix The method `Services`.`getHeaderForHeight` must serialize four byte values LE

## wallet-toolbox 1.6.27

- Change internalizeAction Improve handling of atomic beefs containing transactions unknown to storage.

## wallet-toolbox 1.6.26

- Update to @bsv/sdk 1.8.2

## wallet-toolbox 1.6.25

- Change `WalletPermissionsManager` coalescePermissionTokens logic

## wallet-toolbox 1.6.24

- Add Monitor TaskReorg to handle Chaintracks reorg events, updating ProvenTxs with new merkle proofs.
- Add deactivatedHeaders as optional 4th param to `ReorgListener` in `ChaintracksClientApi`
- Add `ChaintracksStorageApi` `InsertHeaderResult` now includes deactivatedHeaders
- Add `createKnexChaintracks` exported function.
- Add `createNoDbChaintracks` exported function.
- Add `index.mobile.ts` to Chaintracks

- Change `validBulkHeaderFilesByFileHash` updated for 2025-10-06 Babbage CDN update.

## wallet-toolbox 1.6.22

- Change verifyTruthy => validateSatoshis during input validation for createAction.

## wallet-toolbox 1.6.20

- Add DevConsoleInteractor

## wallet-toolbox 1.6.6

- Add robots.txt to StorageServer

## wallet-toolbox 1.6.5

- Add ChaintracksStorageIdb to support in browser header storage.
- Cleanup createDefaultWalletServicesOptions, add comments.
- Some breaking API changes to Chaintracks storage and ingestors.

## wallet-toolbox 1.6.4

- Resolve client dependencies for metanet-desktop, exclude ChaintracksService and Ws ingestors.

## wallet-toolbox 1.6.3

- Resolve client dependencies for metanet-desktop

## wallet-toolbox 1.6.2

- Change defaul chaintracksUrl from npm-registry.babbage.systems to ${chain}net-chaintracks.babbage.systems

## wallet-toolbox 1.6.1

- Add initial port/re-implementation of Chaintracks

## wallet-toolbox 1.5.21

- Add support for listOutputs with negative offsets. (Sorts newest first, offset -1 is newest output).

## wallet-toolbox 1.5.10

- Add automatic request timeouts and deprioritization of postBeef services.

## wallet-toolbox 1.5.7

- One-off authorizations are no longer cached, ensuring they can only be used once.

## wallet-toolbox 1.5.0

- update to @bsv/sdk 1.6.8 and @bsv/auth-express-middleware 1.2.0 (Which include VarInt support for negative numbers, making it a breaking change)

## wallet-toolbox 1.4.10

- when spending non-change outputs, atomically tests spendable before setting to spent.
- change unbasketted new outputs to spendable
- updated WalletStorageManager to use lockQueues for read/write/sync/sp scheduling

## wallet-toolbox 1.4.7

- update to bsv/sdk 1.6.5
- add BHSServiceClient which allows for leaning on BlockHeadersService for chain tracking.
- add ARC callbackURL and callbackToken to createDefaultWalletServiceOptions

## wallet-toolbox 1.4.?

- Only check for proofs when TaskNewHeader sets checkNow, tightens up control of required delay.

## wallet-toolbox 1.4.3

- update monitor logging

## wallet-toolbox 1.4.2

- update monitor TaskNewHeader, TaskCheckForProofs to ignore bleeding edge new blocks and proofs.

## wallet-toolbox 1.4.1

- update to bsv/sdk 1.6.0 with reworked bignum and memory / performance improvements.

## wallet-toolbox 1.3.32

- add permissions caching (5 minutes)

## wallet-toolbox 1.3.30

- Enable gorillaPoolArc for postBeef Services
- Switch Services postBeef multi-service mode from 'PromiseAll' to 'UntilSuccess'

## wallet-toolbox 1.3.29

- add verifyUnlockScripts to both createAction and signAction flows

## wallet-toolbox 1.3.28

- adminStats now includes monitorStats and servicesStats of type ServicesCallHistory (wallet-toolbox/src/sdk/WalletServices.interfaces.ts)
- both sets of stats break down service calls by providers including both recent calls and interval based statistics.
- monitorStats correspond to service requests made by the active Monitor daemon. This includes “delayed” createActions. Intervals are currently 12 minutes.
- servicesStats corresponds to the service requests made by the StorageProvider service. This includes “non-delayed” createActions. Intervals are determined by rate of calls to adminStats, each call starts a new interval.

## wallet-toolbox 1.3.25

- throws INVALID_PARAMETER if a createAction input is a change output.
- logging and potential fix for internalizeAction bug.
- adds gorillaPool to Services but leaves it disabled for now.
- adds service call history logging to Monitor Events table, but not yet tied in to adminStats return value.
- StorageProvider level “find” entity methods now support additional optional orderDescending boolean.

## wallet-toolbox v1.3.4, 2025-04-24

### Add StorageIdb

Adds support for `indexedDB` based wallet storage via the new `StorageIdb` `StorageProvider` class and a new `SetupClient` class.

## wallet-toolbox v1.3.0, 2025-04-23

### Change in Handling of New Outputs NOT Assigned to a Basket

New outputs created by `createAction` / `signAction` that are NOT assigned to a basket are considered immediately SPENT.

Implications:

- Outputs transferred to a second party, either through internalizeAction or custom means, MUST NOT be assigned to a basket
  as this allows them to be spent without your wallet being notified that they are no longer spendable. This is a usage guideline, it is not enforced.
- These outputs will NOT be returned by `listOutputs`, as it only returns spendable outputs.
- These outputs WILL be returned by `listActions` with the includeOutputs option set to true.
- Your wallet will mark any output you include as inputs in your own transactions as spent at the time of transaction creation.
- If a created transaction subsequently fails to be broadcast (abandoned or invalid), the outputs are reset to spendable. This may not happen immediately.

- Preserve the original config-bearing migration return type on the private
  native adapter, with a strict Knex-compatible declaration consumer. Runtime
  migration, owner and transaction behavior remain unchanged.

- Fresh private native baseline schema shares fixed packed-pointer observers
  per binary/text event, preserving current-parent physical rowids and occupied
  legacy/per-ID families. Complete SQL/C/native resource and capacity validation
  is pending; no native cap, archive format or operational table changes.

Fresh native baseline generations use fixed inventory coordinates in the 141 internal source observer names. The event bodies, all 47 physical source tables, clocks and pointer observers are unchanged. Occupied full-name generations retain their complete family; mixed or altered families fail exact validation. The fixed names remove 3,027 SQL definition bytes plus 3,027 separately stored schema-name bytes; page savings remain unmeasured. Actual Linux ARM candidate14 passes the original runtime contract and all twelve C components, including an independent 47-source/423-transition/2,784-check compact-name component. The native authorizer admits the fresh positional spelling only and refuses case-insensitive temporary shadows, altered coordinates, direct events and retired/comparison actors. Actual component feedback: all 48 independent SQL cases pass with zero skips. The genuine cold baseline installs at 326/336 pages, accepts complete old and new observer-name families, rejects mixed/altered families, and restores the exact schema and geometry through real savepoint rollback. The source-owned delivery CLI passes all 13 records and delivers exact candidate14 bytes, with all preparation/component/CLI groups and fixture contents drained. The full packed-plus-baseline installation still fails SQLITE_FULL before journal installation; packed geometry is 319/336 pages. The 6,054 metadata-byte saving is measured, but no packed-plus-baseline page saving or full-system qualification is claimed. Native limits and the original whole-case/property controls remain unchanged; this component does not establish complete #544 qualification.

Fresh authenticated private native migrations create auxiliary archive pages and requests with one clustered composite primary tree each. Both original keys are already non-null; columns, affinities, payloads, request expiry indexing and logical key operations remain unchanged. Ordinary SQLite/MySQL creation and occupied tables retain their existing definitions. The original nullable archive header key, private staging/payload tables, operational source rowids and ten physical identity witnesses are unchanged. Complete fixed DDL, actual private writer, pre-generation state and case-insensitive temporary shadow checks gate creation in the original migration transaction. Actual Linux feedback passes all seven new independent SQL cases and genuine fresh/occupied archive families, temporary shadows, late creation, bad source binding, persisted restore admission, absent/extra index removal and exact savepoint rollback. Cold allocation is 307 pages, packed is 317, and packed plus baseline installs at 336/336. Complete snapshot source binding now validates after compaction. The subsequent journal CREATE TABLE snapshot_journal_generation fails SQLITE_FULL, so complete journal capacity and full #544 qualification remain open. Native candidate14, pin8, limits and all original case/property controls are unchanged.

The fresh native local-packed installer now reconciles its snapshot source binding around the fixed spent-by index compaction. It validates the original complete generation and empty unpublished source, verifies that only the redundant nonunique index disappeared while all observers and identities remain exact, conditionally updates the original binding and validates the complete new generation. The existing layout savepoint owns the index and binding together. The preserved allocation37 sample shows the archive change allows packed plus baseline installation at 336 pages, then exposes the old binding mismatch; The later native39 run validates the complete repaired binding and all four negative controls, then retains the first journal-table SQLITE_FULL failure. Full journal capacity and system qualification remain open.

Fresh private native journal generations group the complete 24 original packed-pointer emitters into four family/event observers. The original positional factory and occupied generation families remain supported. Fixed coordinates and actual unique/physical parent lookups preserve pointer replacement, missing-parent deletion and original event selection. Complete mixed, partial or altered families refuse. Actual feedback passes all 14 independent SQL cases and both genuine native fresh grouped and occupied original positional families. Altered SQL, missing or mixed observers, temporary shadows and a partial group refuse; real savepoints restore the exact schema, generation and geometry. The grouped plan removes 20 trigger definitions and 3,198 SQL bytes while retaining every other definition. Cold fresh journal allocation is 329/336 pages, compared with 330/336 for the original family. Complete packed plus baseline remains 336/336 and the first journal table still fails SQLITE_FULL. The original 32 whole native system cases remain pending; this is component proof, not full-system qualification. A disposable ordinary SQLite copy rebuild saved only six pages and did not fit the complete graph; native VACUUM is not implemented or claimed.

Fresh empty native local packed layouts consolidate parent-admission and key-move guards by fixed coordinate and original error identity. Every original marker, actual-parent check and unrelated quota/content/lifetime definition remains in force; occupied layouts retain their original complete guard families. Mixed, missing or altered definitions refuse. The change is internal schema definition data and introduces no archive or public API migration. Complete combined packed, baseline and journal capacity and full native system qualification remain required before release.

Fresh empty private native local packed layouts now use stable compact internal observer names. Table and index names, preparation/source anchors, every event body, predicate, error and source coordinate remain exact. Complete occupied original and parent-grouped families keep their original names. Complete mixed, missing or altered families and temporary shadows refuse. This internal definition-data change does not change the archive vocabulary or relax native resource limits; combined native capacity and full-system qualification remain pending.

Actual native snapshot schema reads now select at most eight length records per response and transfer groups whose complete BLOB bytes fit the existing 16KiB response allowance. SQL rechecks the aggregate before transfer; longer rows retain their original individually bounded chunks. Temporary row coordinates and lengths remain data in the actual retained transaction. Exact ordering, all original JSON/SQL/name/object bounds, strict UTF-8 and NULL handling remain; there is no cached verdict or changed production quota. Full composed and system qualification remain pending.

Current native all47 baseline installation now uses the existing atomic journal source-addition migration. It validates the complete old/new plans in the actual writer, refuses installation while live capture receipts remain, preserves events, retained floor and bootstrap progress, and rotates the journal epoch so old source bindings cannot resume. Idempotent retries with an already-installed baseline do not repeat the migration. Existing native actor/profile/primary checks, definitions, quotas, deadlines and the source-addition protocol remain unchanged. Full composed and system qualification remain pending.

Whole-feature native test fixtures explicitly admit 16 MiB, matching the existing composed integration allowance. The independent default preview admission remains 4 MiB. The complete schema has a measured minimum above the old 336-page private-stage allowance, so successful full-feature fixtures use the unchanged native formula at their explicit admission (1,360 pages). Five capacity assertions follow that deliberate fixture migration; all original test names, counts, semantic assertions and deadlines remain. Independent four-MiB controls retain the original 336-page ceiling and exercise actual quota exhaustion and rollback; the full-feature fixture verifies genuine packed/baseline/journal sealing after its real native writer completes. No product default, native quota formula, VFS/C implementation or original property control is relaxed. Supported data, copy/WAL/recovery and concurrent-owner peaks still require measurement before a production recommendation; this test admission is not that qualification.

Whole-native full-feature fixture admission separately selects 16 MiB for authenticated decoded/working allocation and 16 MiB for aggregate physical storage, preserving the 64 KiB serialized-row limit. The original derived-TEXT contract requires an 8 MiB working allocator and a 16 MiB decoding budget; admitting only 64 KiB for allocation cannot exercise it. The preview helper retains its original coupled allocation default and adds an explicit optional allocation selection. Small 4 MiB exhaustion controls retain 64 KiB allocation. All native quota/heap/address/FD derivation formulas, production defaults, C candidate and original semantic tests remain unchanged. The full selection derives a 49 MiB SQLite heap and 128 MiB address-space allowance under the existing formula; this is a fixture envelope, not a production recommendation. Current full native and new admission-case validation remains required.

Private content staging captures an owned byte copy before queued I/O, including Node Buffer inputs. Buffer.slice() shares caller memory; staging uses the existing detached-copy helper so caller mutation cannot change a pending append and cleanup cannot erase caller bytes. Finite chunk bounds, working/lifetime charges, replay-prefix comparison, independent stored-byte hashes and cleanup remain unchanged. The original derived-TEXT byte-preservation contract is the regression control.

Fresh private native local schemas retain individual literal field guards and original observer names, and fresh journals retain complete individual positional pointer emitters. This preserves independent historical-emitter conversion and damaged-definition rollback contracts. Complete occupied grouped/named families remain recognizable under their existing exact validators; no occupied database is rewritten. Compact physical tables and source-owned quota, generation, ownership, mixed/missing/altered/TEMP refusal and rollback safeguards remain.

Qualification filesystem readers bind metadata and bytes to the same opened descriptor, preserve the original physical inode checks and close handles on refusal. Worker-asset manifests and compatibility cohort inputs retain their existing finite bounds; qualification fixtures retain every original assertion, case and deadline. The Worker-module transfer oracle uses an independent arbitrary 32-byte mock key rather than hashing password inputs; physical Argon2/KDF execution remains separately required. No public API, archive/database format, production KDF or runtime/resource/default migration is introduced. Full system and exact-head analyzer qualification remain pending.

Packed IndexedDB operational synchronization accepts all supported wallet chains, including regtest, and retains exact source/destination network binding before user registration. Persisted operational checkpoints use that same chain set across reopen; this does not expand the BRC-38 archive main/test format. Authenticated remote destination admission uses the same operational chain validation; real Node/mobile HTTP regtest copies retain committed progress across server replacement. BRC-38 archive negotiation remains main/test. Regression cases cover actual packed manager push/pull and committed reopen on every supported chain, plus regtest atomic rollback, lost-ack progress, namespace isolation and stale-primary refusal. Native migration qualification compares completed source schemas with the current registered migration version while separately proving the required journal stamp; historical process-loss fixtures retain an exact pre-migration cutoff. No public API, archive format, production default or resource limit changes. Full-system and exact-head CI qualification remain required.

Signed sync-state provenance now follows the same admitted key domain through fresh bootstrap, bounded metadata/cursor/frame reads and durable source-provenance storage. The provenance reader starts at the first actual key when no cursor is supplied; an explicit zero cursor still means keys greater than zero. Other entity identifiers stay positive, MySQL source bootstrap stays unsigned, and provenance never writes destination sync-state rows or primary selection. Schema, field encodings, quotas and native ABI are unchanged.

## 2.15.1 candidate

- Prepare `2.15.1` with an SDK4 peer floor of `^4.0.1`; preserve all existing SDK2/3 alternatives and lower bounds. No wire or data migration.
