# Развёртывание на сервере

## Где выполняются проверки CI

Build и CodeQL выполняются только в публичном `maslennikov-ig/content-factory-app`.
В приватном `content-factory-next` остаются история и PR; его задания пропускаются
до выделения runner. Это ожидаемый пропуск, а не подтверждение прогона тестов.
Для выпуска нужна квитанция успешного публичного Build на точном опубликованном
коммите. CodeQL на том же коммите обязателен перед переключением.

Build запускается при push в `main`, для PR и очереди слияния. Push обычной ветки
не дублирует PR; новый запуск той же ветки отменяет устаревшую попытку этого workflow.
Jest выполняется штатными независимыми частями (`--shard`) в восьми параллельных
заданиях с кэшированием `pnpm` store; каждое задание получает собственные
PostgreSQL/Redis. Сохраняются сбор покрытия, `--detectOpenHandles`, все тесты и их
прежние лимиты. Обязательный `full-suite` выполняет быстрый целевой прогон
календарных и ретеншн-тестов со сдвигом `+400` дней, сверяет полный набор из 8
шардов с `jest --listTests`, отказывает при пропуске/дубле/ошибке/чужом коммите,
объединяет покрытие через Istanbul и затем один раз выполняет Node/Python. Все три
итоговые сводки по-прежнему обязательны. Полный ночной и ручной прогон всего
репозитория со сдвигом `+400` дней выполняется в четырёх шардах отдельным workflow
`.github/workflows/time-travel.yml`, не удваивая ожидание каждого релиза. Имена
обязательных проверок сохранены. Промежуточные данные хранятся сутки, объединённое
покрытие и итог проверки — семь дней в `full-suite-results`.

Локальный полный прогон запускается через
[record-suite-receipt.sh](../../scripts/release/record-suite-receipt.sh).
Четыре нативных шарда Jest работают одновременно. У каждого своя пара
PostgreSQL и Redis в Docker, с динамическими портами на loopback. После проверки
полного списка тестов, результатов и объединённого покрытия Node и Python
запускаются по одному разу. Обычные команды разработки `pnpm test` и
`pnpm run test:jest` сохраняют свои точки входа.
Локально нужны образы `postgres:17-alpine` и `redis:7.2-alpine`.
Опциональные сценарии с заранее подготовленными БД запускайте отдельно от
этого изолированного прогона.

Замер после ускорения: полный публичный Build CI — **18:38 вместо 51:30**
(−63,82%), а после перехода на 8 шардов с кэшем `pnpm` и выноса полного прогона
`+400` дней в ночное расписание (`honey-slilxx`) основной Build занимает ~8–10 минут.
[Измерение и доказательства](../../.codex/stages/ci-speed-20261101/outcome.md).

## Current release `01917c27977e`

The production container on `helixa-new` (`factory.aidevteam.ru`) switched on
11 December 2026 (`builtAt: 2026-12-11T11:24:27Z`). It serves public commit
`01917c27977e42a2c54fd93a2e8cb8b8ac44947c` from private
`5fe61b23f492ba79610c29d11570f2e632b3a3fb` (PRs `#1332` and `#1333`, Honey
Badger tasks `honey-o1f81v`, `honey-bnphun`, `honey-tzc5j3`, `honey-lqf6nb`),
under registry digest
`sha256:3a816397f563a898ea5eb98e72f56d09201b366190f0f10511ee0900a9dbfbd2`.

Scope of release `01917c27977e`:

- Telegram documents (`kind: "document"`, up to 50 MB across PDF, `.docx`,
  `.xlsx`, `.md`, `.txt`, `.zip`) in upload validation, MCP media upload,
  `telegram_publish_ready`, `post_publish_ready`, `<tg-document>` rich layout,
  and Telegram `sendDocument` with preserved UTF-8 filenames (`honey-o1f81v`).
- Official Telegram Business Stories via Bot API (`postStory` / `deleteStory`),
  persistent `business_connection` webhook parsing and `TelegramBusinessConnection`
  persistence, `format: "story"` with link widget (`StoryAreaTypeLink`), and
  24h confirmation + `releaseKey` grouping (`honey-bnphun`).
- Telegram Bot API 50 MB native video guardrails (`maxVideoSizeBytes: 52428800`
  in `channels_list` and pre-flight validation) plus scheduled `<video>` rich
  posts (`honey-bnphun`).
- Wave-1 `post_publish_ready` MCP support for `threads`, `vk` (communities +
  VK Clips `shortVideo.create`), and `linkedin` (`honey-tzc5j3`).
- Attaching or reassigning imported `EXTERNAL` posts to unified `releaseKey` /
  `releaseGroupId` releases via authenticated UI endpoint and MCP
  `analytics_release_link` (`honey-lqf6nb`).

Public CI, schema, and production verification recorded before and after
switching:

- Public CI on `01917c27977e42a2c54fd93a2e8cb8b8ac44947c`:
  [Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48768169523)
  (attempt 2: `Test Suites: 29 skipped, 969 passed, 998 total`, `Tests: 331 skipped, 0 todo, 17008 passed, 17339 total`,
  `374` Node tests with `# fail 0`, Python suite green, Docker proofs green) and
  [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48768169461)
  green.
- Pre-switch PostgreSQL backup on `helixa-new`:
  `/var/backups/content-factory-next/postgres/20261211T-pre-01917c27977e-product-only`
  (`3.7M`, SHA-256 `6c2e69dd315ee91421f3046d9b83d2bea618bf656e43f31a881a2ba5cbcb21fe`,
  `912` TOC lines, `mastra_*` count before = `0`).
- Additive Prisma schema apply: live `prisma migrate diff` matched the 4
  statements in [telegram-business-connection-schema-apply.sql](telegram-business-connection-schema-apply.sql),
  validated with [validate-prisma-migration-sql.cjs](../../scripts/operations/validate-prisma-migration-sql.cjs)
  (`--mode update --allow-table TelegramBusinessConnection`), applied inside
  `psql -v ON_ERROR_STOP=1 --single-transaction`; repeat `prisma migrate diff`
  returned empty (`exit=0`), `mastra_*` count after = `0`, `TelegramBusinessConnection`
  table present.
- Post-switch checks on `helixa-new`: `cf-next-app` healthy (`restarts: 0`,
  `CONTENT_FACTORY_RELEASE=01917c27977e`), 3 PM2 processes online (`backend`,
  `orchestrator`, `frontend`, `0` restarts), HTTP 200 on `/api/`, `/auth/login`,
  `/api/public/source`, `/api/public/source/version` (`01917c27977e`,
  `builtAt: 2026-12-11T11:24:27Z`), `/api/public/source/archive` (`16,951,791`
  bytes, SHA-256 `01f598e19d2979b13b4a0a42b5cac66124df89fd760d45f9f29843753b6c188b`),
  and read-only MCP `channels_list` confirming `maxVideoSizeBytes: 52428800`.
- Host artifact retention via [retain-host-artifacts.sh](../../scripts/release/retain-host-artifacts.sh)
  removed superseded image `61f3ba672539` and retained `e757f402fd84`
  (`sha256:4b029400886d9dd647c1ceb4763ace59507e9eb209adcb175f5da703f3dac8cc`)
  as the verified rollback target:
  `CF_DEPLOY_HOST=helixa-new scripts/release/switch-host-image.sh e757f402fd84`.

## Previous release `e757f402fd84`

The production container switched on 11 December 2026 (image built at
`2026-12-11T06:42:36Z`). It serves public commit
`e757f402fd842fa8425dafff98767711714f826d` from private
`c395579e5b634bb1d7cdf4b733d3a1b986b2bd2b` (PRs `#1328` and `#1329`), under
registry digest
`sha256:4b029400886d9dd647c1ceb4763ace59507e9eb209adcb175f5da703f3dac8cc`.
This release delivers near-real-time analytics syncing and 2-hour
follower/subscriber snapshots on the Results (`/analytics`) dashboard: fixes the
4h→8h adaptive sync jitter skip bug with explicit jitter guards and switches
the Temporal post-metrics schedule to 30-minute ticks (`<6h` posts every ~30m,
`6h..72h` every ~2h, `72h..30d` every 20h, older 24h); adds a Redis per-channel
sync lock (`already_syncing`) and `POST /analytics/channels/sync-all`
(`onlyStale` background refresh + 60s manual cooldown, updating
`docs/product/roles-matrix.md` `/analytics` door count `6 → 7`); adds silent
stale-on-visit refresh (`>=15m`), a freshness indicator, and a `Sync all`
action in `ResultsDashboardView`; switches the follower snapshot schedule to
every 2 hours; adds `analyticsSnapshot` support for TikTok (`Followers`) and
YouTube (`Subscribers`); and captures live follower snapshots during
`syncChannel`.

The hosted Build passed on attempt 1 across 16,988 Jest tests in 968 suites
(29 skipped suites, 331 skipped tests), 374 Node tests (`# fail 0`), Python
checks, Docker proofs, and targeted +400-day calendar checks. CodeQL passed on
the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48607923898)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48607924239).

Read-only Prisma preflight (`schema-preflight.sh`) returned `sqlLines: 0` before
switching (zero schema changes). Public `/api/`, `/auth/login`,
`/api/public/source`, `/api/public/source/version` (`e757f402fd84`), and
`/api/public/source/archive` (`16,914,553` bytes, matching source archive SHA-256
`493e22a6128337bdf6cb703c1b5bf28df98e2da3d755021a9fb735d0c2ba5ef3`) returned
HTTP 200 after switching. Direct SSH container/PM2 inspection and
`retain-host-artifacts.sh` were deferred because the operator outbound IP
(`31.220.43.15`) was listed in `fail2ban` (`sshd`) on the host; previous image
`61f3ba672539` remains on the host as the rollback target.

## Previous release `61f3ba672539`

The production container started on 9 December 2026 at 06:46:27 UTC. It serves
public commit `61f3ba672539fe267d714741369918c989474e74` from private
`13139860b93caecdf7286bbbedc12e62481f4974` (PR `#1326`), under registry digest
`sha256:a0a9d06a48a8cb8454d07617aeebc54c7e3e8e549502c7cfe311cc39e91a90b1`.
This release fixes the Results dashboard (`/analytics`) health alert layout and
reduces cognitive load (`honey-fjyowv`): replaces the overflowing single-line
`<Status>` pill around multi-sentence publication queue failure reasons with
clean wrapping rows, right-aligned count badges, plain-language explanation, and
a direct `Open calendar` (`/launches`) link; supplies `hintLabel` alongside
`hint` on all four top KPI `<Metric>` cards so their `?` `<Hint>` triggers
render; and moves permanent explanatory paragraphs across `PageHeader`, `Panel`
headers, `ResultsTable`, `ResultsInsights`, and `ResultsInspectorPanel` into
compact `?` `<Hint>` popovers.

The hosted Build (attempt 2 after one cold-Stop checkpoint timing rerun) passed
across 16,981 Jest tests in 968 suites (29 skipped suites, 331 skipped tests),
374 Node tests (`# fail 0`), Python checks, Docker proofs, and the +400-day
calendar run. CodeQL passed on the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48235912975)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48235913006).

`check-postgres-role-isolation.sh` passed and read-only Prisma preflight
(`schema-preflight.sh`) returned `sqlLines: 0` both before and after switching.
All three PM2 processes (`backend`, `orchestrator`, `frontend`) are online with
zero restarts, worker readiness returned `{"status":"ok"}`, and `/api/`,
`/auth/login`, `/api/public/source`, `/api/public/source/version`
(`61f3ba672539`), and `/api/public/source/archive` returned HTTP 200. The served
AGPL source archive matched SHA-256
`05374e7a36f6c615cce26814d30eef73f182c6a463d22bcb45d6f5b12647c360`
(`16,906,439` bytes). `retain-host-artifacts.sh` removed `356533fac0b8` and kept
`580039c87f55`
(`sha256:f26b45a2a44637ca1a1d683fdd76d46c1a176fe3b6120520f09e5819fe49c412`)
as the rollback target.

## Previous release `580039c87f55`

The production container started on 8 December 2026 at 17:53:44 UTC. It serves
public commit `580039c87f55dff79518997e912e9e5aaceb1dbe` from private
`b02545a2b563ca5555a8f518efbf931c218647de` (PR `#1324`), under registry digest
`sha256:f26b45a2a44637ca1a1d683fdd76d46c1a176fe3b6120520f09e5819fe49c412`.
This release fixes three responsive and navigation UX issues (`honey-2w8eym`):
makes the mobile navigation drawer dismissable via a full-viewport backdrop
overlay and an explicit header close button alongside `Escape`, opens the
primary workspace `Tools` group (`workMenu` including `Results` `/analytics`) by
default under a bounded `24dvh` recent-chat list while preserving manual
collapse across chat switches, and replaces the narrow-screen 12–13 item
vertical Settings menu with a compact single-row `Select` section switcher so
active settings content renders immediately above the fold.

The hosted Build passed on attempt 1 across 16,979 Jest tests in 967 suites
(29 skipped suites, 331 skipped tests), 374 Node tests (`# fail 0`), Python
checks, Docker proofs, and the +400-day calendar run. CodeQL passed on the same
commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48111264105)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48111263717).

`check-postgres-role-isolation.sh` passed and read-only Prisma preflight
(`schema-preflight.sh`) returned `sqlLines: 0` both before and after switching.
All three PM2 processes (`backend`, `orchestrator`, `frontend`) are online with
zero restarts, worker readiness returned `{"status":"ok"}`, and `/api/`,
`/auth/login`, `/api/public/source`, `/api/public/source/version`
(`580039c87f55`), and `/api/public/source/archive` returned HTTP 200. The served
AGPL source archive matched SHA-256
`5d00fcf757ac3f2d56285af1179a95d7f6d32908a3908d4adf6a63a03fe88d5c`
(`16,902,376` bytes). `retain-host-artifacts.sh` removed `82ebc28fcddb` and kept
`356533fac0b8`
(`sha256:b7fe09a4239ea9f509540bf527f48835b8d1c7bf3edf3a2829e63e008ec76292`)
as the rollback target.

## Previous release `356533fac0b8`

The production container started on 8 December 2026 at 15:32:38 UTC. It serves
public commit `356533fac0b8b341a2f6ade4ec6a0a4430e6f9bc` from private
`da2f940019ee31ed1a8eb93aacd2345bc91f5546` (PRs `#1319`, `#1320`, `#1321`,
and `#1322`), under registry digest
`sha256:b7fe09a4239ea9f509540bf527f48835b8d1c7bf3edf3a2829e63e008ec76292`.
This release fixes Google OAuth sign-in and Settings account-linking through the
single registered `/integrations/social/youtube` callback (updating `proxy.ts`
to match browser-bound `oauth_state` cookies instead of legacy `state=login`,
isolating `login` vs `link` state purposes via `GET /auth/google/state` and
`identity-link-return.ts`, and preserving in-place `Register` retry) alongside
Results dashboard Kutt SSRF/SetNull FK hardening and `ResultsInspector` shared
`Button` cleanup.

The hosted Build passed on attempt 1 across 16,976 Jest tests in 966 suites
(29 skipped suites, 331 skipped tests), 374 Node tests (`# fail 0`), Python
checks, Docker proofs, and the +400-day calendar run. CodeQL passed on the same
commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48084734482)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48084734666).

Before container switch, a verified custom-format PostgreSQL backup was recorded
at `/var/backups/content-factory-next/postgres/20261208T153202Z-pre-356533fac0b8-product-only`
(`3,798,936` bytes, `896` readable TOC entries, `SHA256SUMS` verified), and a
guarded single-transaction update (`validate-prisma-migration-sql.cjs`, 5
statements, SQL SHA-256
`61cb3b1f7125ed0f1a1d177f2425d2cc525ebb05eb24d1a8299326d770c20fe8`) updated the
`ON DELETE SET NULL` foreign keys on `AnalyticsTrackedPost` and
`AnalyticsTrackedLink` and added `AnalyticsTrackedPost_organizationId_postId_key`.
`check-postgres-role-isolation.sh` passed and `schema-preflight.sh` returned
`sqlLines: 0` both before and after switching. All three PM2 processes
(`backend`, `orchestrator`, `frontend`) are online with zero restarts, worker
readiness returned `{"status":"ok"}`, `/api/`, `/auth/login`,
`/api/public/source`, `/api/public/source/version` (`356533fac0b8`), and live
Google OAuth sign-in and Settings link callbacks passed verification, and the
served AGPL source archive matched SHA-256
`fb8705c9a7b04815cf95e662a9e8b62399771c80faa1a125bbecebd4a4d0ef96`
(`16,899,375` bytes). `retain-host-artifacts.sh` removed `c2fa92edbce6` and kept
`82ebc28fcddb`
(`sha256:afdc510c8abc61b8b385e1130dfc7a3c240dae35d51976209c60285fa62d49fb`)
as the rollback target.

## Previous release `82ebc28fcddb`

The production container started on 8 December 2026 at 13:13:51 UTC. It serves
public commit `82ebc28fcddbeeb9667b23466153e7165580a457` from private
`431a874c52d3b050a8b1e7f67ac3434f8ea5e692` (PRs `#1314`, `#1316`, and `#1317`),
under registry digest
`sha256:afdc510c8abc61b8b385e1130dfc7a3c240dae35d51976209c60285fa62d49fb`.
This release delivers the multi-tenant Results analytics dashboard epic
(`honey-kwubh5`, subtasks `honey-62s7hr`..`honey-6q0pkh`) and replaces the legacy
two-tab Analytics screen: 24h/72h/7d/30d/latest post metric snapshots,
initial 30–50 post channel sync (`YouTube`, `Instagram`, `TikTok`, `Threads`,
`Telegram` including `parse5` public `t.me` views, `VK`, and `LinkedIn`), and
versioned Temporal workflow `postMetricsSyncWorkflowV1`; `simple-statistics`
outlier index and small-sample protection (`< 5` posts), YouTube grant-gated
derived ratios, null-honest missing metrics, and cross-platform Releases grouped
by `ContentPiece`, `Post.group`, `Campaign`, `releaseKey`, or manual binding;
RU/EN Results dashboard on `@tanstack/react-table` v8 and `recharts` v3 with
format/tag breakdowns, 60–90 day Evergreen repeat queue, and 1-click product
actions; assistant and `/api/mcp` capabilities (`analytics.overview`,
`analytics.posts`, `analytics.insights`) plus `releaseKey` publication binding;
and zero-PII short/UTM link click tracking (`BUILTIN` `/r/:code` and
workspace-isolated `Kutt`) with an inline composer link-tracking toggle.

The hosted Build passed on attempt 1 across 16,967 Jest tests in 965 suites
(29 skipped suites, 331 skipped tests), 374 Node tests (`# fail 0`), Python
checks, Docker proofs, and the +400-day calendar run. CodeQL passed on the same
commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48051161652)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48051161730).

Before container switch, a verified custom-format PostgreSQL backup was recorded
at `/var/backups/content-factory-next/postgres/20261208T131319Z-pre-82ebc28fcddb-product-only`
(`3,769,758` bytes, `836` readable TOC entries, `SHA256SUMS` verified), and a
guarded single-transaction migration (`validate-prisma-migration-sql.cjs`,
42 additive statements, SQL SHA-256
`639adca98cb92c51b11d16a0c25c91dac244eaf61db7c7e3296506b5ff6f5a8a`) created
the six `Analytics*` tables (`93 → 99` public tables, `0` `mastra_*` tables).
`check-postgres-role-isolation.sh` passed and read-only Prisma preflight
(`schema-preflight.sh`) returned `sqlLines: 0` both before and after switching.
The container and all three PM2 processes (`backend`, `orchestrator`, `frontend`)
are online with zero restarts, worker readiness returned `{"status":"ok"}`, and
`/api/`, `/auth/login`, `/api/public/source`, `/api/public/source/version`
(`82ebc28fcddb`), and `/api/public/source/archive` returned HTTP 200. The served
AGPL source archive matched SHA-256
`ce603cbf7a03b54a6c960c66a88d0312a7beed6a1701119c338784fd4196830e`
(`16,881,054` bytes). `retain-host-artifacts.sh` removed `2f383a95aab1` and kept
`c2fa92edbce6`
(`sha256:796ceae9c1112db3e7bdbf786e15497107f1965113bd3db0ca46abdacaee5d54`)
as the rollback target (keep additive `Analytics*` tables; no destructive
down-migration).

## Previous release `c2fa92edbce6`

The production container started on 8 December 2026 at 08:40:40 UTC. It serves
public commit `c2fa92edbce6e7815a53defd9d2e4904049b89b1` from private
`2324193338cef8c20afdc4655624ace3758886da` (PRs `#1311` and `#1313`), under
registry digest
`sha256:796ceae9c1112db3e7bdbf786e15497107f1965113bd3db0ca46abdacaee5d54`.
This release delivers the multi-tenant ElevenLabs voice integration and `/settings`
UI/UX redesign (`honey-ay03ui`): workspace-isolated BYO ElevenLabs API key, monthly
character quota (`0` / empty = unlimited), and usage ledger; avatar voice
selection, consent-gated Instant Voice Cloning, and pronunciation dictionaries;
Scribe v2 + Audio Isolation STT transcription in assistant chat and four native
voice capabilities (`voice.status`, `voice.pronunciation_set`,
`voice.narrate_post`, `voice.narrate_reel`); voiced local Reels with server
alignment evidence and 1-click post voicing with native Telegram `sendVoice` /
`sendAudio`; and a decluttered `/settings` layout with section filters,
collapsed routing/usage disclosures, 2-column search keys, `?` Hints, and
legacy control cleanup.

The hosted Build (attempt 2 after one `+400 days` Stop-checkpoint timing rerun)
passed 16,937 Jest tests in 963 suites (29 skipped suites, 329 skipped tests),
374 Node tests (`# fail 0`), Python checks, Docker proofs, and the +400-day
calendar run. CodeQL passed on the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48009339329)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/48009339468).

The container and all three PM2 processes (`backend`, `orchestrator`, `frontend`)
are online with zero restarts. Worker readiness returned `{"status":"ok"}`,
`/api/`, `/auth/login`, `/api/public/source`, `/api/public/source/version`
(`c2fa92edbce6`), and `/api/public/source/archive` returned HTTP 200, and
read-only Prisma preflight (`schema-preflight.sh`) returned `sqlLines: 0` both
before and after switching. The served AGPL source archive matched SHA-256
`5c0fc86f35b761075cee5c74cef717ceb8bd5dfcec782160a8fffb4e1646dafc`
(`16,773,981` bytes). `retain-host-artifacts.sh` removed `53bfc5577cf0` and kept
`2f383a95aab1`
(`sha256:6b3def507ec7c239f1f645109a6cad3b88ece97f2bc4cf21fced96bbdc4e1692`)
as the rollback target. Live end-to-end verification of ElevenLabs on production
requires entering a workspace ElevenLabs API key in `/settings`.

## Previous release `2f383a95aab1`

The production container started on 7 December 2026 at 10:50:23 UTC. It serves
public commit `2f383a95aab1c5dcc720e34eca3fc2458fc4e441` from private
`4da45da8a4fccea341c6fa3d36920736c0dedddd` (PR `#1309`), under registry
digest `sha256:6b3def507ec7c239f1f645109a6cad3b88ece97f2bc4cf21fced96bbdc4e1692`.
This release fixes five issues from the 7 December multi-channel publishing run:
confirms TikTok `UPLOAD` (`SEND_TO_USER_INBOX`) deliveries with the real
`publish_id` and records structured failure diagnostics (`stage`,
`providerErrorCode`, `publishId`) across `publicationJournal` and
`post_publication_status`; adds silent OAuth auto-refresh parity to
`analytics_channel` for refreshable providers; cleans leaked voice-sample
snippets and inherits workspace language and default avatar for newly
connected channels; exposes `@handle` and `profileUrl` with admin-gated
metadata refresh (`POST /integrations/:id/refresh-profile`); and accepts
`cf-upload-ticket` / `x-cf-upload-ticket` headers with structured 403 upload
errors on `POST /api/mcp-media/upload`.

The hosted Build passed 16,920 Jest tests in 963 suites (29 skipped, 329 skipped tests),
365 Node tests, Python checks, Docker proofs, and the +400-day calendar run.
CodeQL passed on the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47796735279)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47796735169).

The container and all three PM2 processes (`backend`, `orchestrator`, `frontend`)
are online with zero restarts. Worker readiness returned `{"status":"ok"}`,
`/auth/login`, `/api/public/source`, `/api/public/source/version` (`2f383a95aab1`),
and `/api/public/source/archive` returned HTTP 200, and read-only Prisma preflight
(`schema-preflight.sh`) returned `sqlLines: 0` both before and after switching. The
served AGPL source archive matched SHA-256
`f6bd6f4057540523147aea05d8963d6726ed511f4065d834e87955e133323dbd`
(`16,727,400` bytes). `retain-host-artifacts.sh` removed `b70ad1b96af8` and kept
`53bfc5577cf0` (`sha256:06951ac767c5d2b7cbc90afc731e43c38cea63b07b6fd878873e2c7f57a10183`)
as the rollback target. Live read-only MCP verification confirmed
`tokenStatus: "valid"`, `@handle`, and `profileUrl` on YouTube
(`@iimaslennikov`) and TikTok (`@user3718651594583`), and successful
`analytics_channel` calls on both channels.

## Previous release `53bfc5577cf0`

The production container started on 6 December 2026 at 06:48:26 UTC. It serves
public commit `53bfc5577cf020b876ca407a22e2efa54672e50d` from private
`aac3cb01418252dfddc997b7967568b98d21ca31` (PR `#1307`), under registry
digest `sha256:06951ac767c5d2b7cbc90afc731e43c38cea63b07b6fd878873e2c7f57a10183`.
This release adds pre-publish OAuth token auto-refresh for refreshable providers
(`youtube`, `tiktok`, `vk`, `linkedin`, `linkedin-page`, `pinterest`, `reddit`,
`discord`, `kick`, `twitch`, `tumblr`, `whop`, `gmb`, `instagram-standalone`,
`threads`) in `PostActivityV110` before `claimSend` and before live TikTok
`creatorInfo` checks (safely excluding stub-refresh providers like `facebook` and
FB-Page `instagram`), adds `tiktok` (including `private_account_required`) and
`threads` to `providerErrorDiagnostic`, and keeps `tokenStatus` as `valid` for
healthy separate-refresh-token channels (`honey-p2cakw`).

The hosted Build passed 16,920 Jest tests in 963 suites (29 skipped, 329 skipped tests),
351 Node tests, Python checks, Docker proofs, and the +400-day calendar run.
CodeQL passed on the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47615987905)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47615987918).

The container and all three PM2 processes (`backend`, `orchestrator`, `frontend`)
are online with zero restarts. Worker readiness returned `{"status":"ok"}`,
`/auth/login`, `/api/public/source`, and `/api/public/source/version` returned
HTTP 200, and read-only Prisma preflight (`schema-preflight.sh`) returned
`sqlLines: 0` both before and after switching. The served AGPL source archive
matched SHA-256
`01d9db9f8d12f79d0f69eb387e2ae3b14abe44fd1c06bb2c11df60e9c46788a6`
(`16,713,035` bytes). `retain-host-artifacts.sh` removed `84de6e1039f0` and kept
`b70ad1b96af8` (`sha256:868002f19915ad2ee798c5dbf9a02778bbe34eefb501556aca1a8d4ee6a0712f`)
as the rollback target. Live MCP verification confirmed `tokenStatus: "valid"` on
both YouTube and TikTok, automatic OAuth refresh + `private` upload to YouTube
(`iwzmZZ_l7c4`), and localized Russian `private_account_required` diagnostic on
TikTok Sandbox `DIRECT_POST` (`SELF_ONLY`).

## Previous release `b70ad1b96af8`

The production container started on 4 December 2026 at 14:53:57 UTC. It serves
public commit `b70ad1b96af80bd9405e7a9e60f4e9f7f14ef1b4` from private
`d98d682046a8343b003d07bad797908e36134fa7` (PRs `#1302`–`#1305`), under registry
digest `sha256:868002f19915ad2ee798c5dbf9a02778bbe34eefb501556aca1a8d4ee6a0712f`.
This release adds Stage 1 autonomous multiplatform MCP publishing (`honey-wzcaya`):
generalized streaming `media_prepare_upload` + `ffprobe` metadata, signed
query-free `HEAD`/`GET /api/mcp-media/pull/:token/:filename`, Instagram/YouTube/TikTok
parity fixes, `post_publish_ready` / `post_publication_status`, and channel
capability/token-status reporting.

The hosted Build passed 16,902 Jest tests in 963 suites (29 skipped), 351 Node
tests, Python checks, and the +400-day calendar run. CodeQL passed on the same
commit. [Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47350051087)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47350051116).

The container and all three PM2 processes have zero restarts. Worker readiness
returned `{"status":"ok"}`, `nginx -T` confirmed the `600s` streaming proxy
settings on `/api/mcp-media/upload`, and read-only `prisma migrate diff` returned
zero SQL statements both before and after switching. The served AGPL source
archive matched SHA-256
`d7e95b20d2ac20ee0c22ceabd52cd99a18722d1f941ddbaf78a58ea1b9dc9289`
(`16,709,033` bytes). `retain-host-artifacts.sh` removed `cd2f0b72d654` and kept
`84de6e1039f0` (`sha256:6c2cfa68e26939d18eb1fa084eb78639aa51b9062be581d6c8a6df7218af04cd`)
as the rollback target. Live OAuth provider credentials in
`/srv/content-factory-next/app.env` and Cloudflare WAF proxy routing remain
owner actions before live social tests.

## Previous release `84de6e1039f0`

The production container started on 19 November at 10:41:53 UTC. It serves
public commit `84de6e1039f01ba2024e2f91ec70282e8e5ce0a3` from private
`cca17f80db8308343f3d5bbeb14b17ff84aa2acb`, under registry digest
`sha256:f465b646c67d8409dfea05f6219d76cfb8948bbc734bd31edb51a3b76e9c740d`.
Workspace photo transfers have a separate MCP tool. The production Telegram
preview returned a 24-hour approval for the reviewed ready post.

The first hosted Build attempt passed 16,872 Jest tests in 958 suites,
351 Node tests, Python and the calendar run. CodeQL passed on the same commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/44499509959)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/44499510126).

The container and all three PM2 processes had zero restarts. Worker readiness
was `ok`. API, login and source returned HTTP 200. The served source archive
matched SHA-256 `5fefb4d402fd47b0f7e2be6aa5151e0d5255acc1b2c64f1aceca5a0098124381`.
Read-only Prisma checks before and after switching found zero SQL lines.
The previous release `cd2f0b72d654` is the verified rollback image.
[Serving source](https://factory.aidevteam.ru/api/public/source/version).

<a id="current-release-cd2f0b72d654"></a>

## Previous release `cd2f0b72d654`

Public source `cd2f0b72d6542d2f2ad2fc701c78628f2cea0764` was prepared from
private `72efe2739d6e6f742f03fd858eb52bf3c17606ca`. The release adds native
Telegram Rich HTML blocks and inline workspace media. Publish confirmation
binds the media order and exact HTML. [Connector PR](https://github.com/maslennikov-ig/content-factory-next/pull/1297).

The second Build attempt passed 16,870 Jest tests in 958 suites and 351
Node tests. Python and the 400-day calendar suite passed. The first attempt
lost its connection while installing Prisma in one shard.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/44158063107)
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/44158062982).

Production started at 05:04:21 UTC on 18 November 2026. The running
image matches digest
`sha256:7875ca0faec79460b47cbd133750e8e6a00ad19c61d596b69d17041c922156df`.
The container is healthy with zero restarts, all three PM2 processes are
online with zero restarts, and the worker reports `ok`. Prisma checks before
and after switching returned zero SQL lines. The API, login and public
source routes returned HTTP 200. The served archive matched SHA-256
`26f2876ee0b4f14736cf41afa732af9c48d49830b5d248bf5d8f550c0e7af517`.
The verified rollback is `85b4b5501112`.
[Serving source](https://factory.aidevteam.ru/api/public/source).

<a id="current-release-13-november-2026-85b4b5501112"></a>

## Previous release 13 November 2026: `85b4b5501112`

Public source `85b4b55011121ce8ecf99c313e89b6075e74dc28` was prepared from
private `b67ee51bf62034642387d7c1db4768833f696d05`. The release adds native
Telegram headings and lists with ordered photo attachments, plus a direct
multipart route for locally selected photos through MCP. The old single-photo
caption call remains supported.

[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43416941616)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43416941697)
passed on the exact public commit. The imported receipt records 16,859 Jest
tests and 351 Node tests passed, plus Python OK. The first candidate failed
the bilingual capability-error guard. The released candidate includes both
missing translations.

The production container started at 12:20:44 UTC on 13 November. The host
verified digest `sha256:bcb8459a5b76582d9d6c69d47fed5e84ca8a3ee668e6f1e8f5e556609823a8b3`.
The app became healthy with zero restarts and worker status `ok`. Prisma
preflight before and after the switch returned zero SQL lines. The API, login
and source routes returned HTTP 200. The served archive matched SHA-256
`a1b91a63fbf2459f60807811d53dc07e6300038963d178e63fcd353b922a4d62`.
The verified rollback tag is `f7eca4e83263`.

## Previous release 12 November 2026: `f7eca4e83263`

Public source `f7eca4e83263dba11f5c110de908535ecf100bde` was copied from private
`44af89093fc9ef1f5fe21127474b5943bcbf368e`. This release uses the public Build receipt
at both the local image build and registry publication gates.

The imported GitHub artifact matched its SHA-256 and the exact public
source and private trailer. Build passed four ordinary Jest shards, two
calendar shards, one complete-suite aggregation with 351 Node tests and
Python, and 16856 ordinary Jest tests. The local release produced zero
new complete-suite runs. CodeQL passed on the same public commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43260294023) ·
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43260293548).

The switch completed at 2026-11-12T17:27:02Z. The serving image digest is
`sha256:7bd051dba2ee1553a4a69331ee5fc54243be301d9561931bce196947fb4bed8f`. Read-only Prisma comparisons
returned zero SQL lines before and after switching. The app and its three
processes had zero restarts, the worker returned `ok`, and API, login and
source returned HTTP 200. The 16,659,043-byte source archive matched SHA-256
`2b3b93c0614c0c86d6e2bb72da166d3cb74f90ccee6d7bb5d9812836081fd66b`. The previous release `2c59cd8ab84a`
remains available for rollback.

## Previous release 12 November 2026: `2c59cd8ab84a`

Public source `2c59cd8ab84a668a14f6c93ce653e60c85c944e9` was copied from private
`b4c57fa52b30f67f930fad93e31c0ce1d93ade7d`. The release exposes ready Telegram
publication with an owned cover and HTML caption over MCP. The OAuth actor
confirms the exact caption, channel and cover. The existing publication
worker records the Telegram delivery URL for the status tool.

The exact local receipt covers 16844 Jest, 351 Node and 51 Python passes.
Public Build and CodeQL passed on the deployed public commit.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43238459016) ·
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43238458978).

The switch completed at 2026-11-12T15:19:45Z. The serving image digest is
`sha256:5d11bc9ff07930615961c66c6846d1f5bb74198c638c36821c27bfc5e8cd4b38`. Read-only Prisma checks returned zero SQL lines
before and after the switch. The app and its three processes had zero restarts,
the worker returned `ok`, and the API, login and source page returned HTTP 200.
The 16,650,685-byte source archive matched SHA-256
`59df300f49df43c766b8dec74ef31e521286164311c210875716c3dc7b08a241`. The previous release `688ea5901796` is the rollback image.

The authorized live publication used the MCP preview, one-time approval,
submission and status tools. The provider recorded a Telegram post URL.
The channel and message receipt are kept in the private delivery record.

## Previous release 11 November 2026: `688ea5901796`

Public source `688ea5901796ca9d6e54a5aeed4a3b639b780145` was copied from private
`6c6b43f19dee2f28e2aa371292360c05ea6d8e0d`. The scoped reader cache hashes the full
query. Tests cover leading whitespace and a date qualifier after 5,000 characters.
The historical reader branch remains at `42412563a`.

The exact local receipt covers 16,837 Jest, 351 Node and 51 Python passes. The
six hosted Chromium jobs use Ubuntu 24.04 for the locked Playwright version.
The video read deadline test now starts its timeout after the stalled response
begins. Public Build passed all ordinary and calendar-shifted shards, Docker
proofs and the final suite. CodeQL passed.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43075299316) ·
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43075299309).

The switch completed at 18:54:19 UTC. The serving image digest is
`sha256:b53c419dab8a5a510031132468628f673fb4daf921017feeee4eab5d420d1c7b`.
Read-only Prisma checks returned zero SQL lines before and after the switch.
The container reported healthy with zero restarts, the worker returned `ok`,
and API, login and source returned HTTP 200. The 16,643,419-byte source archive
matched SHA-256 `6d69afbb4f1a05fa5b274b312c31da34be4fee679912dc2a099ff8eaf25e466d`.
Host retention kept `688ea5901796` and verified rollback `71d44fed1588`.

## Previous release 11 November 2026: `71d44fed1588`

Public source `71d44fed1588343fe5b02d189d331923740cd877` corresponds to private
source `d0a9589f019ce746e80620acd202e74f39b43638`. The release delivers the
owner-approved native HeyGen presenter profiles, saved looks, voice setup,
per-video review and their native chat controls.

The local release receipt covers 16,835 Jest, 351 Node and 51 Python passes.
Public CI passed all four ordinary and both calendar-shifted Jest jobs, the
complete suite and CodeQL on the published commit. The candidate includes the
fix for the Stop checkpoint cleanup races found by the previous public run.
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43023417984),
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/43023417901).

Image digest `sha256:6b03c19fdb8859ebfa4174fa9fba219d308b5d39990eca4b9757acacc5b59c96`.
The switch completed at 13:28:54 UTC. The read-only schema comparison returned
zero SQL lines before and after switching. The API, login and source page
returned HTTP 200. The source version reported the exact public commit and
the 16,642,137-byte archive matched SHA-256
`190dc154e7b07ad87c91f0eb26eb2e5f1f8c3f94b7cf613992948ee5e642fcd4`.
The container and all three PM2 processes had zero restarts and worker readiness
returned `ok`. The release verification used fixtures for paid provider actions.

Host retention kept `71d44fed1588` and the verified previous image
`588bb1fa244c`. Before rollback, review new HeyGen presenter and look records,
video production revisions, pending video jobs and native chat workflow
checkpoints for compatibility with the previous image. Preserve those records
and their histories.
[Delivery record](../../.codex/stages/heygen-release-20261111/summary.md).

## Previous release 11 November 2026: `588bb1fa244c`

Public source `588bb1fa244c1fd3126a3d117d9c9b821082a708` corresponds to private
source `c5ef8ab7a794bd01ef02bc2a4bd53471e1356d03`. The release includes the selected
Postiz media, preview review and publication recovery changes.

The local release receipt covers Jest 16,153, Node 343 and Python 51 passing
tests. Public CI independently passed Build and CodeQL on the deployed commit.
Ordinary and calendar-shifted Jest each covered 946 files. The ordinary public
run reported 16,151 passes and 278 skips, Node 343 passes and 38 skips, and Python
51 passes. [Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/42973722818),
[CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/42973722767).

Image digest `sha256:0a4c464c520f9937bd3a40c54665c99a1b9d4f335b31ca95b6185153ffdb7785`.
Backup `20261111T072117Z` passed all checksums, five archive inventories and the
cluster globals completion check. The guarded transaction applied 23 additive
statements. Product tables went from 90 to 93, the `Comments` relation and the
47-table Mastra catalog were preserved, and runtime permissions for the three
new tables were verified. The schema diff was empty before and after switching.

The API, login and public source page returned 200. The source endpoint reported
the exact public commit and the archive matched the release SHA-256 at 16,269,026
bytes. The container and all three PM2 processes had zero restarts, and the
worker readiness endpoint returned `ok`.

Host retention kept `588bb1fa244c` and `3d6b8c326e0e`. Before any rollback, check
for new V110 publication or V111 recovery histories and follow the compatibility
procedure. Both active counts were zero at the release readback. Preserve the
journal, new workflow histories and additive schema. [Publication recovery](publication-recovery-v106.md).

## Previous release 6 November 2026: 3d6b8c326e0e

Production public P `3d6b8c326e0edcdeade35a89996caa6c39f8d2a3` binds immutable
private C4 `f44f2a6151170c4f92b4c229487827f3c879a6b2`, tree
`87466950f352391dbf6fcde6fd427bf77c5fd9de`. This engineering release adds native
campaigns, separate script/image-pair/one-video approval, immutable revisions,
resumable local composition, durable Stop/recovery and explicit HeyGen API-source
selection. It does not migrate QA accounts or choose a payer.

C4 complete local Jest/Node/Python passed (15,918 / 343 / 50; suite-owned skips
retained). Unchanged application inputs reuse the accepted C3 build; the published
P image has its own successful four-application build. Exact P main
[Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/42138995720)
and [Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/42138995755)
passed. Public ordinary and +400-day Jest each covered all 924 discovered files:
15,916 passed tests and 274 suite-owned skips; Node 343 passed/38 skipped, Python
50 passed. These are separate populations from the local C4 receipt.

Registry index digest:
`sha256:1acd840c693c548f563b6f3814b09cd38de37d52e6fffa94278a5678665f5073`.
The canonical switch completed at 01:54 UTC on 6 November; app health and deployed
P marker passed. Anonymous HTTPS `/agents` redirects to `/auth`; `/auth/login`
and `/api/` return 200, and `/api/public/source/version` reports exact P.
Backend, frontend and orchestrator were online with zero restarts; worker
readiness returned `{"status":"ok"}`. Only the release lines in `.env` and
`app.env` changed. `/api/public/source` serves HTML; read JSON release identity
from `/api/public/source/version`. The served `/api/public/source/archive`
was read to EOF: 16,124,342 bytes, SHA-256
`7e3ae30b047bef90794f368b44142954e782e8d70608357a8eb396026281ad59`,
matching the accepted P archive.

Before schema apply, backup `20261106T014705Z` passed all checksums, globals
completion and all five custom-dump table-of-contents checks; no restore was run.
Nine guarded statements applied in one transaction: product tables 88→90,
47 separate Mastra tables/catalog unchanged, then empty managed schema diff.
Existing runtime privileges remain; no role, grant or credential change was used.
Before/after readback preserves V2 owner data, pending/native state and workflows;
all 17 foreign containers and their recorded state are unchanged.

After canonical retention, the two local release tags were `3d6b8c326e0e`
(running) and `9c88a65a368b` (rollback). The rollback image digest and
pre-release backup were read back; an actual rollback was not performed.
After new V2 owner work or explicit new HeyGen API-source selection,
do not switch to that V1 image or `0bdd01349db6`. Retained tags alone do not prove
compatibility. Recheck compatibility immediately before rollback and follow the
ordinary release procedure.

The read-only predicate inventories every `SocialFactoryRecord` video-composition
pilot and new revision row, plus all `VideoProductionRevision` rows and ancestry.
Top-level pilot `payload.version` remains `1`; check all five nested markers:
`payload.executionModeV2`, `payload.revisionV2`,
`payload.production.executionV2`, `payload.production.credentialRenewalsV2` and
`payload.production.executionCredentialsV2`. Presence, including unexpected/null
markers, requires review; a top-level version filter or only known base pilot ids
is insufficient. Inspect resolved workspace settings for explicit
`videoSpendPolicy.heygen.credentialSource`, including a `third_party` descriptor;
do not emit keys, secrets or owner identifiers.

V1 rollback requires ALL of: no new V2-bearing/revision owner work, no explicit
new API-source selection, unchanged compatible suspended native state against the
pre-deploy baseline, and a recorded compatibility result. Suspended state includes
pending approvals/questions, tool-call receipts and continuation snapshots.
Unknown/missing/unreadable inventory refuses rollback. Never delete revisions,
clear markers, change the source/payer, auto-answer gates or erase/rewind owner work
to make this predicate pass; keep a V2-capable image or use a reviewed forward repair.
Paid owner trials remain controlled by the owner's in-chat request, budget and two
actual approvals; this deployment does not run one. Account/funding qualification,
editorial acceptance, publication/scheduling and Helixa/payment facts retain their
separate gates.

## Previous release 2 November 2026: 9c88a65a368b

Native agents propose 2–3 task-specific post lengths before generation; manual
channel defaults are a secondary explicit choice. The accepted/edited range is
stored per material and in approval history. Common Telegram rules require an
in-post headline where appropriate, readable structure and evidence-supported
practical value. The existing pre-save review can apply bounded corrections.

Private source `7c718ffc6754691d85d695899b0aaf30475c5e8a` (PRs #1223/#1224);
public/runtime `9c88a65a368ba5408db490e975aeb12c6dffa60e`.
Registry digest `sha256:239d55c7daf5e28aa3635aa136d6b8542a808c614db402267f5be875d739067c`.
Full local Jest/Node/Python (13,942 / 170 / 50), build/types,
[public Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/41457143617)
and [Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/41457143835)
passed. Public CI also covers the complete +400-day suite.

App healthy/zero restarts, all three processes online and worker ready. Empty
schema diff before/after; no SQL applied. Read-only hashes preserve chat/message,
workflow, settings and usage data; foreign containers/mounts/volumes are unchanged.
Public login passes at 390/1440 px, public API/source pages return 200, and the
downloaded source archive matches the release manifest. No real-provider generation
or live Telegram send was performed. [Evidence and limits](../../.codex/stages/editorial-followup-20261102/outcome.md).

Canonical retention preserved current/rollback images, removed two older own tags
and four excess own config backups. Post-retention checks passed; 22.85 GB
(21.29 GiB) remains free. Foreign workloads and volumes are unchanged.

Rollback: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 0bdd01349db6`.
No schema rollback or channel/model-default change belongs to this release.

## Previous release 2 November 2026: 0bdd01349db6

Telegram editorial quality and per-material settings approval, private source
`dc1be38711f1`, public source `0bdd01349db6`, rollback `658f835b5f18`. Exact-source
local Jest/Node/Python suite and public Build/Code Quality passed. App healthy, three
processes online/zero restarts, Prisma diff empty; separate Mastra storage retained
47 tables. Public login and source archive verified; no live Telegram send or paid
model call. [Release evidence](../../.codex/stages/editorial-release-20261102/outcome.md).

## Previous release 1 November 2026: 658f835b5f18

Native Mastra recovery/questions, batched answers, source reads, author-comment
guidance, series grouping/history, avatar/channel context and responsive chat/editor.
Private application source `2e7f6c660ae7e1e484bbad3294931487bc5d68da`;
public/runtime `658f835b5f187138500b3b8824bdb74eefd78116`.
Registry `ghcr.io/maslennikov-ig/content-factory-next@sha256:c2da9dce5161150e5fe9bc2e3d4c7951586533068e6f068995e1ef4617bf7443`.
Nine local release checks, [public Build CI](https://github.com/maslennikov-ig/content-factory-app/actions/runs/41306821235)
and [Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/41306821234)
PASS. Private duplicate CI timeout/reliability is tracked separately in `xanf`.

Empty schema diff before/after; no SQL applied. Healthy/zero restarts, worker ready,
exact source archive; production history, suspended gates, usage and foreign workloads
preserved. Public login 390/1440 px passes; no paid calls. Native instance defaults
now use Terra 6.1 for main/advanced and Luna for classification; encrypted keys,
spending limits and workspace overrides are unchanged. Prior profile retained privately.

Capacity checked before pull: 24.6 GB free versus 14.8 GB required. Own-only retention
keeps this image and `1fd383418d7a`; 24.58 GB remains free. Local original chats,
drafts and services remain intact; only release-owned intermediates were cleaned.
[Closeout and limits](../../.codex/stages/honey-6013/release-closeout-20261101.md),
[chat/editor guide](agent-chat-editor-guide.md).

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh 1fd383418d7a`.
No schema rollback. A full behavior rollback also needs the privately retained prior
instance model profile restored through the native service; image rollback alone does
not revert saved model defaults.

## Previous release 27 October 2026: 1fd383418d7a

Existing suspended chats use current Agent/Memory instructions on their next native
step. Same history/task state/pending gates; no snapshot edits or automatic approvals.
App source `b458f7883bf18115b65dc23500337f9d79a8960a`; public/runtime `1fd383418d7af06d008379ce9fab09d6bf9273eb`.
Registry `ghcr.io/maslennikov-ig/content-factory-next@sha256:2d50a9fdb7d88bb45e52e465df4843f07f1d79c58519d30b516ab64b7f5c124f`. Nine local checks and [Build CI](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40469996402) /
[Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40469995171) PASS. Empty schema diff, healthy/zero
restarts, worker ready, exact source archive; chats/settings/usage/foreign workloads
preserved. No paid calls. [Release/limits](../../.codex/stages/agent-chat-5961/release-instructions-2026-10-27.md).

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh dc5893e2ad73`.
No schema rollback.

## Previous release 26 October 2026: dc5893e2ad73

First-person assistant actions, active status in 16 locales, full model reply
locale and native personal-memory/old approval-card repair. Frozen in-flight
runs keep their original system instructions; new turns use current ones.
Private app source `7f8bc4742df6e26964f2c3e1ccc2141da098d7b3`; public/runtime `dc5893e2ad73aec1648750824907f1b88b96f576`.
Registry `ghcr.io/maslennikov-ig/content-factory-next@sha256:735fb73770c875651d341db25e07f2d05dd3d89eaa3f73d2e6acdb32cd2005a4`. Nine local release gates and [Build CI](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40385804967) /
[Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40385804782) PASS. Exact SHA-bound full suite receipt; all three
halves checked. Types/build reuse unchanged app inputs from 0364884af.
Empty schema diff before/after, healthy/zero restarts, worker ready, exact source
archive; current chats/native snapshots/settings/usage and foreign services kept.
No paid calls or provider changes. Canonical retention keeps rollback `34d3591b2cc1`.
[Release proof and limits](../../.codex/stages/agent-chat-5961/release-voice-2026-10-26.md).

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh 34d3591b2cc1`.
No schema rollback.

## Previous release 26 October 2026: 34d3591b2cc1

Chat instructions load automatically; native questions continue after answers,
recover after reload/process loss and settle Stop without losing saved results.
Usable drafts save with collapsed advisory findings instead of automatic
rewrite/re-review; explicit human fact selection remains. Chat copy is quieter.
Models/search retain the existing production API settings.

Tested private source `3a2670415b46fa73103bccc1b7bfc8f56fdf17a5`; public/runtime
`34d3591b2cc1736fdd83d4d4981e0811a9ab8398`. Registry `ghcr.io/maslennikov-ig/content-factory-next@sha256:1914b50d601f2bea733c40239a51403a509aac4ecb4ceb3f07c28641bbf027c8`.
All nine local release checks PASS: Jest777/13,555 (70 standard skips),
Node167/0FAIL/4skips, Python50. [Build CI](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40355934427)
passes all four jobs; [Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40355934213) passes.
Image/nginx/CLI/eight SDK chunks/registry size PASS (0% growth). Empty schema
diff before/after; no SQL applied. Healthy, three PM2 online/zero restarts,
worker ready. Source archive/version exact; public login1440/390 has no errors,
overflow or writes.45 threads/374 messages/six suspended snapshots/1247 usage
rows/settings/native schema preserved. No paid inference/search or new usage.

Retention keeps current plus verified `2c25a3d13bb7`; only4ba/two old config
copies removed. Own test resources and release intermediates cleaned; foreign
workloads/current AiDevTeam replacement, original checkout and branch refs kept.
New authenticated provider/editorial acceptance remains separate (`eqh5`).
[Delivery proof and cleanup](../../.codex/stages/agent-chat-5961/release-2026-10-26.md),
[owner walkthrough](agent-chat-owner-check-2026-10-26.md). Documentation follow-up
does not change accepted app behavior.

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh 2c25a3d13bb7`.
Keep the existing additive schema; no down-migration.

## Previous release 24 October 2026: 2c25a3d13bb7

HONEY-5962 CI follow-up for HONEY-5961: native continuation-start, cold queued
Stop and approval-admission races are fixed with deterministic native regressions.
Tested private source `48e6c53fcde02695b3aa869116f33d5b937c245a`;
public/runtime `2c25a3d13bb7958b68ba789d237a7378a1054c2a`.
Registry digest `sha256:e3cd81454091854d3270c30f1f74aab632edcf891a096e2bf692f2dd4e181aa2`.

[Build CI](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40108822348)
passes all four jobs; [Code Quality](https://github.com/maslennikov-ig/content-factory-app/actions/runs/40108822396)
passes. Full/calendar CI each pass 763 suites/13,402 tests (153 environment skips);
full CI includes Node 167/0 FAIL/4 skips and Python 50 OK with the three-halves guard.
All nine exact-source local release checks PASS: Jest 772 suites/13,485 tests
(70 existing skips), Node 167/0 FAIL/4 skips, Python 50; types, all four app builds,
branding/docs/process/diff. Full suite took 2172.92s. Image build/nginx/commands-help/
size checks and all eight installed SDK patch chunks PASS.

Prisma diff zero before/after, no schema applied. All 45 threads/374 messages/
1,247 usage rows, six suspended snapshots, settings and old admitted row are exact;
new usage zero. Healthy/0 restarts, three PM2 processes online/0, worker ready.
All 21 foreign containers/mounts, 21 volumes and protected config are preserved.
API/login/source/version HTTP 200; source archive 14,839,560 bytes, SHA-256
`ad934505d257a7acb34aead3694f6f0137731698a975dc5f292ec2b77be4cdf7`.
Fresh public login browser 1440/390px passes with zero mutations/errors/overflow.
Authenticated production dialogue and provider/editorial quality remain separate
from local frozen acceptance; no paid calls or provider/persistent-credential changes.

Canonical retention keeps current + verified `4ba4c5a44225`, removing only the old
e819 image and two configuration copies. Owned temporary helpers/DB/sharing files
are removed; backups, foreign services, original dirty checkout and preview 3496/
4296 are preserved. An initial unauthenticated registry read failed before any
switch; temporary authentication and unchanged size/capacity gates passed on retry.
[CI diagnosis and delivery](../../.codex/stages/agent-chat-5961/ci-followup.md),
[sanitized proof](../../.codex/stages/agent-chat-5961/ci-production-proof.json).

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh 4ba4c5a44225`.
Keep the existing additive video/product schema; no down-migration.

## Previous release 24 October 2026: 4ba4c5a44225

HONEY-5961: exact author questions, partial native answers, continuation after
replies and failure recovery, contextual approvals, retained full source/result
receipts, finite research retries and bounded completed Session memory.
Tested private source `9610d5a623fded2863da974a931bce014b6e7bf0`;
public/runtime `4ba4c5a44225c4353255c4ab445fd3ab1e000c7f`.
Registry digest `sha256:6d11e3973ca93730dc60df0b77acdc2da90c1cb63b066798ffd918ed6a0b5283`.

All nine local release checks PASS: Jest 771 suites/13,476 tests (7 suites/70
existing skips), Node 167 PASS/4 existing environment skips, Python 50 OK;
all four apps built locally and in the image, types/branding/docs/process/diff/
nginx/commands-help PASS. All eight pinned Mastra patch chunks match the tested
source. Twelve final-source native runs with V8 heap 512 MiB retain full sources,
receipts and reconnect history; settled heap spread 3,986,304 bytes, guard 8 MiB.
The whole final suite took 2,473.95 seconds; diagnostics issued no green receipt.

Prisma diff zero before/after, no SQL applied. Native schema and six suspended
snapshots, all 45 threads/374 messages/1,247 usage rows, AI settings and the one
old admitted row are exact; new usage zero. Healthy/0 restarts, three PM2
processes online/0, worker ready. All 21 foreign containers/mounts, 21 volumes
and protected configuration are preserved except intended image/release fields.
API/login/source/version HTTP 200; source archive 14,836,112 bytes, SHA-256
`8f0a68d5438d75f083c35ec7cd751bc6a4e9cbead8df36ef5de8c9a1c293b5d7`, exact to image.
Read-only public login browser at 1440/390px: no overflow/page/API errors or
mutations. Authenticated full dialogue/restart/recovery remains the separate
local frozen acceptance; no paid inference/search, social publishing, provider
connection, credential wiring or model/provider-policy change was performed.

Canonical retention kept current + verified `e819113f113e`, removing only the
old e37 tag and two configuration copies. Three SHA-verified schema helpers,
owned local disposable PostgreSQL/Redis/network and WSL sharing files removed;
backups, rollback, original dirty checkout and preview 3496/4296 preserved.
Public Code Quality CI passed. Original Build CI later failed in its calendar
job and exceeded the full-job 45-minute limit; the owner's CI-only repair and
new acceptance are tracked in [CI follow-up](../../.codex/stages/agent-chat-5961/ci-followup.md).
Follow-up CI exposed native continuation-start, cold Stop and approval-admission
races. The current release above supersedes this version after fresh exact-source
checks, green CI and the guarded production update.
[Delivery and limits](../../.codex/stages/agent-chat-5961/production-delivery.md),
[sanitized proof](../../.codex/stages/agent-chat-5961/production-proof.json).
The documentation/comment follow-up does not change accepted application behavior.

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh e819113f113e`.
Keep the existing additive video/product schema; no down-migration.

## Previous release 23 October 2026: e819113f113e

Video access (API, personal subscriptions and manual upload), including the
preceding table/native-replay release. Tested private source `0852c9fe515a76a476ce973e8d65d06af1434cd6`;
private main delivered through `181d2aa46`; public/runtime `e819113f113ea3c0c65ce00b76cafd2ccd1a8ac1`.
Registry digest `sha256:71d4a58fd3656627b71541744e99dc522603606466cf19d4e9c4488f6c4d3fa7`.

Full release checks PASS: Jest 763 suites/13424 tests (7 suites/70 existing skips),
Node 167 PASS/4 environment skips, Python 50 OK; all 4 apps built both locally
and in the release image, types/branding/docs/process/diff/nginx/commands-help PASS.
Production read-only browser verified all three access choices, disabled provider
connections, manual selection reload and mobile layout without errors. No new
usage, provider connection or video job. Actual execution/recovery is established
by the separate [local browser/Temporal acceptance](../../.codex/stages/content-factory-next-zlq6-subscriptions-20261023/reacceptance.md).

A guarded, backed-up transaction added 11 tables and 4 nullable settings columns;
SQL SHA-256 `1d01b80459872bd358605c20a98e734d98f882b904d259392d52c073f3ffc80a`. Backup:
`/var/backups/content-factory-next/postgres/20261023T130932Z-pre-e819113f113e-product-only` (725 readable TOC entries).
Post-apply runtime grants and empty diff before/after switching PASS. Video tables
remain empty, API credentials/spend policies unset; original settings, Mastra
schema/4 suspended snapshots, 149 messages, foreign containers/volumes and live
configuration are preserved. Runtime healthy, 3 PM2 processes online/0 restarts,
worker ready. Source archive: 14744402 bytes,
SHA-256 `9c32c47dbcdbcbafcc504db8ac636c6f57b3e58f36cf2bee2e09fcbc969e3f1d`.

Canonical retention kept current + `e37c8dac4dbf` and removed only the old
eb26 image and 2 old configuration copies. Six temporary schema helpers, owned
local fixture containers/network and browser credential were removed; backup
retained. Full evidence and the preceding chat-timestamp comparison are in
[release outcome](../../.codex/stages/content-factory-next-video-release-20261023/outcome.md);
private receipts: `~/.local/state/content-factory-next/release-video-20261023/`.

Provider subscription profiles remain disabled; no real accounts, credential
wiring, paid calls or credits. `.7` and epic remain open for real evidence.
See [provider gates](video-subscription-local-acceptance.md). The documentation
follow-up does not change the accepted application source.

Rollback: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh e37c8dac4dbf`.
Keep additive video records/schema; do not run a destructive down-migration.

## Предыдущий выпуск 23.10.2026: e37c8dac4dbf

Исправление таблиц `content-factory-next-t6ko`: штатный Markdown/GFM-рендерер вместо самописного парсера, с сохранением KaTeX и безопасного вывода. Проверенный приватный источник `d81a12ab5e93a02c93d8b5f379107bfde1e5748f`, публичный/runtime `e37c8dac4dbfb3ce6a9520c04bafbc2d305469a3`. Registry `sha256:2f68dc6fed43466eca8207ea8d3e2752e131b44abe0978522d11f411195bccf2`, config `sha256:369e309a088afb94475aeddd44b0b758e8709d2adab396e1b51a80de5b88efdc`. Полный gate дополнительно выявил и устранил гонку native replay `content-factory-next-z2nz`: при ошибке чтения истории текущее поколение теперь загружается до подписки и передаётся существующему фильтру Mastra `minGeneration`.

Исправленный источник прошёл полный набор: Jest 747 наборов/13160 тестов (7 наборов/70 существующих пропусков), Node 140 PASS/4 пропуска окружения, Python 50 OK. Проверки исходников, сборка всех 4 приложений, nginx и commands-help прошли. В обычном production-браузере в том же сохранённом чате Sol проверены таблица 3 столбца/2 строки, 4 формулы в ячейках и все 22 исходные формулы, включая 3 блочные: обе темы, компьютер/телефон, прокрутка клавиатурой и перезагрузка. Новых обращений к модели не было. Все 149 сообщений и настройки ИИ точны; 27 остальных чатов не изменены. У открытого чата изменились только две служебные даты, что подтверждено сравнением всех столбцов без исправляющих записей в БД.

Prisma diff пуст до/после, схема не применялась; схема Mastra и 4 приостановленных человеком задачи сохранены. Приложение healthy/0 restarts, 3 процесса PM2 online/0 restarts, worker ready. 21 соседний контейнер, их монтирования и 21 том сохранены. Архив `13486219` байт, SHA-256 `efda23ea1b44fbd1b9833b56057b302ffaa7a418fb52b72cd909668138f422f6`, совпал с образом. Штатная очистка оставила текущую версию и проверенный откат `eb26f53a52a1`, удалила только старый bf7-образ и 2 копии конфигурации. Временные файлы проверки и локальный браузерный токен удалены. Чужие локальные изменения, индекс Git и локальный стенд сохранены. Квитанции приватно: `~/.local/state/content-factory-next/release-tables-20261023/`.

Откат: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh eb26f53a52a1`.

## Предыдущий выпуск 23.10.2026: eb26f53a52a1

Исправление формул в чате, `content-factory-next-xija`: KaTeX 0.19, безопасный DOM API, локальные стили/шрифты и MathML. Проверенный приватный источник `23efd3094c8bb56633a91ccf76f4acdab2f98224`, публичный/runtime `eb26f53a52a14c9144cb39f11c9a17e1308cf714`. Registry `sha256:96a401a62de87f5c87370794f1708959881aa5a85c4499ba7feacd02c87f308e`, config `sha256:3ffe4a192328f5c0cdeb91c8c2ba8959bd73da504e55dda13affcc8cdb9dd50a`. Все 9 проверок выпуска прошли: Jest 747 наборов/13155 тестов (7 наборов/70 существующих пропусков), Node 140 PASS/4 пропуска окружения, Python 50 OK; образ собрал все 4 приложения, nginx и commands-help прошли.

В обычном браузере на production проверен тот же сохранённый ответ Sol: 22 формулы/3 блочные, перезагрузка, точная история и отсутствие новых обращений к модели. Все 149 сообщений и настройки ИИ сохранены. Открытие чата обновило только две служебные даты его native-thread; остальные столбцы проверены нормализованным хешем без записи в БД. Prisma diff пуст до/после, схема не применялась; схема Mastra и 4 приостановленных человеком задачи сохранены. Healthy/0 restarts, 3 процесса online; 21 соседний контейнер и 21 том сохранены. Архив `13483961` байт, SHA-256 `f8797aecddb83e02cc5a8b2e40b0cacbabcdfda9db2dde08aef2a41e392c1c4e`, совпал с образом. Штатная очистка оставила текущую версию и проверенный откат `bf7e042de228`, удалила только старый fa3-образ и 4 копии конфигурации. Квитанции приватно: `~/.local/state/content-factory-next/release-math-20261023/`.

Откат: `CF_DEPLOY_HOST=root@<host> scripts/release/switch-host-image.sh bf7e042de228`.

## Предыдущий выпуск 20.10.2026: 9be03b5c4132

Эпик `content-factory-next-bxeb` (`bxeb.1`–`bxeb.6`, решения `A1`–`A4`): нативные
пользовательские функции Mastra `1.78.0` — голосовой диктофон в чате
(`AISDKTranscription`, `POST /agent/voice/transcribe`, режимы «В текст» и
«Отправить сразу»), ветвление и клонирование диалогов (`POST /agent/threads/:id/fork`,
`Session.thread.clone`, `memory.cloneThread`), детерминированный скорер голоса
бренда и фактов с нулевым расходом квоты (`MastraScorer`, `mastra_scores`,
`GET /agent/threads/:id/scores`, плашки `VoiceScoreBadge` в `ArtifactLine` и
`PlanCard`), фоновые поручения и колокольчик уведомлений (`BackgroundTaskManager`,
`NotificationsStorage`, `createNotificationInboxTool`, `GET /agent/notifications`,
`POST /agent/notifications/:id/read`, `POST /agent/notifications/read-all`),
двусторонний Telegram-чат с ИИ-помощником (`@mastra/core/channels` поверх
единого `TelegramUpdatesService` с сохранением `support-relay` для `/support` и
непривязанных пользователей) и документация архитектуры (`docs/architecture/mastra-native-integration.md`).

Проверенный приватный источник `66cace3eaa3a7c4d07775078731e746d13724264`
(после выравнивания DI `TelegramUpdatesService` для `apps/commands` и обновления
счётчика дверей `/agent` в `docs/product/roles-matrix.md` поверх `0fc592ed4bfa`),
публичный коммит `9be03b5c4132ebf8c1ccc15c69b2a3a6bfb8e8aa`, образ
`ghcr.io/maslennikov-ig/content-factory-next:9be03b5c4132`.
Registry digest `sha256:8f63ce66f8278cff4a00b9044683f4005db3495ee00ecfef5e853f316d6c857f`,
runtime config `sha256:6e2233c0b8aeec29edbe837bb76296a9b41048be3430b546bea5d80ebb67c26a`.
Полный архив исходников из production (`/api/public/source/archive`):
`13 176 071` байт, SHA-256 `57439c703fe1426038826d36f1e6cfc4af868e6acf452715f232a8a8a7179387`,
совпал с проверенным образом. Все корневые проверки и публичные проверки
GitHub Actions (`Build` и `Code Quality Analysis`) прошли: Jest 712 наборов /
12 723 теста / 70 пропусков, Node 127 / 0 ошибок / 4 пропуска окружения,
Python 50 OK. Проверки `nginx -t` и `apps/commands --help` (код 0, 5 команд) в образе прошли.

Схема Prisma и таблицы Mastra (`47` таблиц `@mastra/pg` `1.31.2`, отпечаток
`a71e1b3535b5a871c523624edbb84318e5b295f2b7971292d9cc45dae4fe8cf0`) не менялись
(`diffExitCode: 0`, `sqlLines: 0`). После переключения `cf-next-app` `healthy`,
перезапусков 0, 3 процесса PM2 `online`; 17 соседних контейнеров и 21 том
сохранены. Штатный `retain-host-artifacts.sh` оставил `9be03b5c4132` и
проверенный откат `0ca38ed190f3` (config `sha256:1a48c3f37e4f3be9d87d878f1badd84fe6ad37d6466024633914b1a70ea92f21`),
удалив устаревшие собственные теги `86008cab0c46`, `dd89af1b4a29` и старые копии `.env.bak`/`app.env.bak`;
свободно `24 740 466 688` байт (`70%` занято).
Откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 0ca38ed190f3`.

## Предыдущий выпуск 20.10.2026: 86008cab0c46

Эпик `content-factory-next-on0i` (`on0i.1`–`on0i.7`, `A1`–`A31`) и задача
`content-factory-next-rafo`: переход на Mastra `1.78.0` (`@mastra/core` `1.78.0`,
`@mastra/memory` `1.38.0`, `@mastra/pg` `1.31.2`, `@mastra/observability` `1.7.0`,
`@mastra/ai-sdk` `1.15.0`), нативные сессии `AgentController`, сжатая подача
свидетельств `toModelOutput` с чтением полных источников по запросу, фоновое
исполнение `DurableAgent` с сигналами и переподключением, маршрутизация моделей
`ModelSelectionProcessor` с цепочкой `ModelWithRetries` и `StreamErrorRetryProcessor`,
инструменты автономности (`ask_user`, `submit_plan`, `task_*`, `set_objective`,
субагенты, расписания `defineSchedule`), боковая навигация чатов и дверь
наблюдаемости `/agent/threads/:id/observability`.

Проверенный приватный источник `f4468131c38fb96aa35f232e0fda49925aec5309`
(после добавления одноразового контейнера `postgres:17-alpine` в тестовые пробы
`agent-durable-recovery` и `agent-native-history`, привязки `exa-key` в
`secret-shapes.ts` к `${UUID}` и кэширования TS-транспиляции в `load-ts-module.cjs`
поверх промежуточных `5180155733f4`/`41e8e56a56a0` и `acfd770aba75`/`aeb7cfe2cf50`),
публичный коммит `86008cab0c4613906ea5f92f9e479c2d88942198`, образ
`ghcr.io/maslennikov-ig/content-factory-next:86008cab0c46`.
Registry digest `sha256:4415ceb23208bda0fcc82e4f85d62842470343d3f5b1137b434f5f1b554c4aa1`,
runtime config `sha256:cb66d3f063fbbc2b6174bc078c129abec05b0a6b55f7b4bf8a3f111a5592788c`.
Полный архив исходников из production (`/api/public/source/archive`):
`13 099 740` байт, SHA-256 `02e904e44e2a629b06e6798dae77db46a00c943f057b2e8eab68f33cc2a34f9e`,
совпал с проверенным образом. Все 9 корневых проверок и все 5 публичных проверок
GitHub Actions (`Build` `39393460574` и `Code Quality Analysis` `39393460565`) прошли:
Jest 704 набора / 12 660 тестов / 70 пропусков, Node 126 / 0 ошибок / 4 пропуска окружения,
Python 50 OK. Проверки `nginx -t` и `apps/commands --help` (код 0, 5 команд) в образе прошли.

По шагам `R1`–`R5` выполнено обновление отдельной базы Mastra `45 → 47` таблиц
(`@mastra/pg` `1.31.2`): резервная копия `/var/backups/content-factory-next/postgres/20261020T061226Z`,
невалидных индексов 0, данные сохранены (`threads=34`, `messages=342`),
отпечаток `a8cdfd9101f62ed7316e5744611007ba055adc50be740cba23fe71b007d47d97` →
`a71e1b3535b5a871c523624edbb84318e5b295f2b7971292d9cc45dae4fe8cf0` (строго
совпал с эталоном), `check-postgres-role-isolation.sh` прошёл. Предпроверка
Prisma до и после переключения: `diffExitCode: 0`, `sqlLines: 0`, схема продукта
(77 таблиц, 0 таблиц `mastra_*`) не применялась. После переключения `cf-next-app`
`healthy`, перезапусков 0, 3 процесса PM2 `online`; 17 соседних контейнеров и
21 том сохранены. Штатный `retain-host-artifacts.sh` оставил `86008cab0c46` и
проверенный откат `dd89af1b4a29` (config `sha256:b69ad9e702c4572d25ad209ea796ea5b715381aba8a3ff0fd2934051cd2afc59`),
удалив промежуточные `41e8e56a56a0`, `aeb7cfe2cf50`, устаревший `88867e1cb4c7` и старые копии `.env.bak`/`app.env.bak`;
свободно `24 986 882 048` байт (`69%` занято). Временный каталог предпроверки удалён.
Откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh dd89af1b4a29`.
Квитанция выпуска: [production-delivery.md](../../.codex/stages/content-factory-next-on0i-native-harness-20261019/production-delivery.md).

## Предыдущий выпуск19.10.2026:dd89af1b4a29

Эпик `content-factory-next-j9p5` /HOBA-5841: решения модели и нативные чаты
Mastra. Проверенный частный источник
`adb43f97357654d3ab513cc08390949d5938a668`, публичный
`dd89af1b4a297474466c5c57377c71b7fcdd81ac`. Все9корневых проверок прошли:
Jest698наборов/12619тестов,Node126/0fail,Python50;70+4существующих пропуска.
На production13проверок чатов/черновика,0ошибок браузера/API. Реальный поиск
и выбор моделью4фактов завершились сохранением/чтением1заготовки за95.751с;
статус partial сохранён, личных вопросов0,6записей учёта succeeded,
неопределённых списаний0. Маршрут OpenRouter/openai/gpt-6-luna и поиск Exa не менялись.
Исходные сообщения/pending/workspace сохранены; публикаций не было.

Registry `sha256:caffe4749fe34c9e6ca1f7009a48baf17dd9c16d7df84028537b57a7b5419ce1`,
config `sha256:b69ad9e702c4572d25ad209ea796ea5b715381aba8a3ff0fd2934051cd2afc59`.
Полный production-архив12968149байт, SHA256
`71eec43810070f5b100fd1a618254c6fc81c3708ba8912dee2d1668eab5f1cac`,
совпал с образом. Prisma diff0/SQL0 до/после, без применения. Свежие схемы
Mastra45/838defs SHAa8cdfd91 иproduct77/1432defs SHA6c1b394c неизменны;
это другая каноническая выборка, чем исторический отпечаток4739.
Healthy/0restarts/3online0;17чужих контейнеров/21том совпали с начальными
снимками. Штатный retain оставил DD+проверенный888, удалил только свои
C4A/da82 и4старые копии конфигурации. Финально25040601088свободных байт.
3проверенных временных файла/каталог и тестовая сессия удалены.

Откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 88867e1cb4c7`.
Все5публичных CI прошли, включая полный набор и сдвиг календаря;
актуальная квитанция — в
[итоге выпуска](../../.codex/stages/content-factory-next-j9p5-implementation-20261018/production-delivery.md).
Первый C4A-контроль остался незавершённым; его результат не заменён
положительным. Исправленная DD-версия принята отдельно.

## Предыдущий выпуск18.10.2026,17:20UTC:88867e1cb4c7

Полная ширина ручных разделов, `content-factory-next-tgeq` /HOBA-5835.
Проверенный частный источник `ce4a5895ccc5395ab4f4a65199f10213ac2acb38`, публичный `88867e1cb4c7e433e62bcdc1ad18d73939624031`.
Все9проверок выпуска/5публичных CI/3части полного набора прошли:
Jest12492pass/70существующих пропусков,Node126/0fail,Python50OK.
42проверки в production: широкий2221px/телефон390px, ручные аватары,
каналы, материалы, адаптации, настройки, справка и редактор рядом с ИИ.
Данные/история сохранены,0платных вызовов и0записей предметных данных.
Фактов сейчас0: проверено пустое состояние; ширина строк — исходники/тесты.

Registry `sha256:80e5cb1962e3f55d593854c71297cd45aae1bf43b662cc209a22e3a00519b841`, config `sha256:06a432dd5cb3d9baa528b4ca507c3ae37b2ef3b9bcc21d0c556986e8b1ed4c00`.
Полный архив12867752байт/SHA256`1e972d76d61ae34421157f445328f352bbc365ae5bbfa12e50533cfc32cb52d0` совпал с образом/публичными исходниками.
Prisma diff0/SQL0до/после, без применения; healthy0/3online0/Mastra45same,
21чужой контейнер/21том сохранены. Финально25223315456свободных байт.
Откат `da82a041c623`, config`sha256:4797db90309331cc732473312a93dcf819092852cc8861f24b313154e6971588`.
Каноническая очистка удалила только свой старыйebdd и2копии конфигурации4f;
3проверенных временных файла и сессия удалены, браузеры/cookies закрыты.
[Квитанции](../../.codex/stages/content-factory-next-tgeq-width-20261018/production-delivery.md).

## Предыдущий выпуск18.10.2026,15:59UTC:da82a041c623

Исправление ширины ИИ-помощника, `content-factory-next-nds6` /HOBA-5834.
Проверенный частный источник `7418b5adaae867f2c9cb410395d57e3b9279b831`,
публичный коммит `da82a041c62309617c737a7ea8f8cf27a297a83e`.
Все9проверок выпуска и5проверок публичного CI прошли. Полный набор:
687Jest suites/12492pass/70существующих пропусков,126Node/0fail,50Python.
Registry digest `sha256:e706b2d141d7283159dc0bb8d5724f763fdce940f7db4b5a89a99e4a3114b0c2`,
runtime config `sha256:4797db90309331cc732473312a93dcf819092852cc8861f24b313154e6971588`.
Полный архив12,867,019байт/SHA256
`a660642d9f37e95a5f80ae80e06cc57e561e38b8a98d2f4a68092279292037e7`
совпадает с опубликованным деревом и работающим образом.

Prisma diff0/SQL0 до и после, схема не применялась. Финальный runtime15:59:05UTC:
healthy/0restarts,3процесса online/0; Mastra45/fingerprint4739 неизменны,
21чужой контейнер и21том сохранены,25,216,012,288свободных байт.
Штатный retain оставил текущийda82 и проверенный откатebdd; удалил только
наш старый4f и2старые копии конфигурации. Временные3schema-файла и их пустой
каталог удалены после проверки хешей; браузеры/cookies/временная сессия закрыты.
Откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh ebdd0fdd6d86`.

Проверка реального production:2221×1100 и мобильная эмуляция390×844,
открытие/скрытие/восстановление материала, возврат в чат и новый разговор.
Чат и ввод заполняют колонку:828px при открытом материале и1933px при скрытом;
на телефоне358px с отступами16px либо390px для панели материала. Переполнения
страницы по горизонтали нет, неотправленный текст сохраняется. Дополнительные
5мобильных случаев проверены касаниями с сохранённой сенсорной эмуляцией.
Заготовка и история диалога точны, исходные поля состояния панели восстановлены;
0запросов модели/0правок предметных данных. Платный сценарий прошлого выпуска
не повторялся. Подробности и ограничения:
[отчёт выпуска](../../.codex/stages/content-factory-next-nds6-width-20261018/production-delivery.md).

## Предыдущий выпуск18.10.2026,13:29UTC:ebdd0fdd6d86

Проверенный private `dd67538d524417749bc46935ffb84431bc3da42f`, public
`ebdd0fdd6d86d44152465f72e678e429d0387715`. Registry digest
`sha256:c1d1c98a02cf0d82958371a7ccdbfb647d8c7ee70b5bb2b8a01329f4fbeabe6f`,
runtime config `sha256:2114bdae51f172b36753074a347aa636fbf0a1d16b23e7524d9ecb5c1d677359`.
Все9проверок выпуска и5publicCI прошли; Jest12492/70прежних пропусков,
Node126/0fail, Python50OK. Полный production-архив12,865,844байт/SHA256
`0f1437ab6d2d584f98f73916aa4ae8e4573585e8af672a6b97dd495dc8cac65f` совпал с образом.
Prisma diff0/SQL0 до и после, схема не менялась; healthy/0restarts,
3процесса online/0, Mastra45/fingerprint4739,21чужой контейнер/21том сохранены.
После штатной очистки25,217,040,384свободных байт; оставлены текущийebdd и
проверенный откат4f6f26a6a22e/config812b88f1. Удалены только3собственных старых
тегаa20/5efa/1bf и6старых копий конфигурации, рабочие файлы не трогались.
Откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 4f6f26a6a22e`.

Свежая цепочка аватар→подключённая тестовая группа→новая заготовка→ответы→
ручные правки подтверждена вместе с точечными контролями исправлений4f/ebdd.
Возврат/правка в панели используют свежую версию без потери набранного текста;
принятие предпросмотра сохраняет ручные правки и историю. Stop проверен на
платном native resume: running/ввод заблокирован→явная сверка terminal,
1POST/без повторной отправки, уже сохранённая правка осталась один раз.
Финальное Да отключило только временный пустой QA-аватар; ИИ теперь сообщает
о выполненном действии, pending0/completed,2потока200/DONE/0ошибок.
Основной1218знаков/shared/manual/API/DB точен, исходный обзор и все прежние
объекты сохранены, профиль канала восстановлен полностью.19записей учёта
terminal17success/2намеренных Stop-failed,2possiblyBilled;0.02761769USD журнала
не доказывает полноту счёта. Публикаций/новых подключений/новых постов нет.
Браузер/cookies/сессия/RPC и3проверенных временных файла хоста закрыты;
рабочая копия выпуска, образ, архив и частный аудит сохранены. Блокировкой
развёртывания этот выпуск не владел. Доказательства: текущийjvrqstage,
`production-delivery-20261018.md` и `production-20261018-*`.
Сбой синхронизации связей managed Linear — отдельный внешний defer;
успешная общая синхронизация не заявлена. Исторические выпуски ниже сохранены.

## Предыдущий выпуск18.10.2026,12:24UTC:4f6f26a6a22e

Проверенный private `1e907ea3e39e70d26dd78ce767f6227fade9e41f`, public
`4f6f26a6a22ed5a4dea23268b85aa9365d8b4959`, registry digest
`sha256:0e7f7a478f90efbade72ae35081084dada8e15ae93863467834e2499babe7c65`,
runtime config `sha256:812b88f1e2b0b4de70aa5c66d6eedddac7300ebc7ecbfac1e5d2fc9a3b0c5fbf`.
Все9 проверок точного источника и5 public CI прошли. Jest12491/70skip,
Node126/0fail, Python50OK. Полный архив12,864,218байт/SHA256
`fe8f0cc8575e6d2b2c6307e3f939984dfdf11bf79dde32c1da47a3ffc14a1971`
совпал с образом и production. Prisma diff0/SQL0 до и после, схема не менялась;
healthy/0restarts,3процесса online/0,21чужой контейнер/21том иMastra45
с прежним fingerprint4739 сохранены. Проверенный откат5efa70e0057e/configce46;
очистка ещё не проводилась.

Свежая цепочка аватар→подключённая тестовая группа→новая заготовка→ответы→
ручные правки сохранена. Контроли4f подтвердили возврат в сохранённый чат,
свежую версию после правки прямо в панели, одно нажатие принятия предпросмотра
и Stop во время платного native resume без повторной отправки. Полный ручной
текст и история сохранены, shared/fresh manual/API совпали. Данные исходного
обзора, все прежние аватары/заготовки/посты и полный профиль канала точны.
Подтверждение Да штатно отключило только вспомогательный пустой QA-аватар,
но ответ ИИ ещё описывал карточку как ожидающую. Исправление этой формулировки
проходит отдельный выпуск/контроль; это не повторная неисправность записи.
Доказательства и актуальный статус: текущийjvrqstage, `production-repair-20261018.md`.

## Предыдущий выпуск17.10.2026,16:29UTC:5efa70e0057e

Приватный проверенный источник `2e9822081974d91209501d4627e731a179807eb7`,
публичный/production `5efa70e0057e1e07f24e93f69efc46173f41fe0e`.
Registry digest `sha256:ddca0287eb19b7cdf67cc48cd885c7f96af1b2155fe240a3849cb6fc3a570b63`,
config `sha256:ce46bbb187552d8af739112c552ee33f4e436d0971137c744d4d83f70dd5d576`.
Полный production-архив12,844,805байт/SHA256
`0ebfb5caf4a0cfee65fad38e8ed4f6c379c0db50d9ad6570481ca8c6e376842a` совпал с образом.
Все9проверок точного источника и5publicCI прошли; Jest12455/70skip локально,
12453/72skip вCI (тот же12525total; имена/причины2добавочныхCI-пропусков неизвестны),
Node123/4пропуска окружения иPython50OK в обоих прогонах.
Ранее224 был отклонён проверкой201строки сводки при лимите200; сводка198исправлена,
полный прогон2eповторён, ограничения и тесты не менялись.

Фактический контроль обычной правки прошёл: тот же запрос в прежнем диалоге
сразу вызвал `piece_rewrite` и штатную карточку107→169знаков. До принятия
ручной текст474/история1 не изменились. Одно нажатие сохранило536знаков;
в истории точные474/человек и365/модель. Смонтированная панель чата,
заново открытый ручной редактор и база совпали.2потока200/DONE,0ошибок,
3записи учёта succeeded;0.00366237USD журнала не доказывает полноту счёта.
Исходный обзор1493/шесть версий и все остальные прежние объекты сохранены.
Полная цепочка аватар→существующая тестовая группа→материал→ответы→адаптация→
броньDRAFT и исправления названия/масштаба/языка подтверждены отдельными
фактическими прогонами в итоговой карте A1–A10 текущегоjvrqstage.

До/после Prisma diff0/SQL0, схема не применялась. Финальный runtime16:29:
healthy/0restarts,3процесса online/0,21чужой контейнер/20томов иMastra45
с fingerprint4739bb8468bce2b175b04cd5b049a2c9d4db64c890176044cecdd65da76a5842 сохранены;
21,216,800,768свободных байт. Штатная очистка сохранила текущий5efa и проверенный
откат1bf4fc85a6d5/config25728f973a0d70bf9be4aa6e5e1c771b3722becb44ebbf945f72b7b02643f23d;
удалены только собственный устаревший058a и две копии конфигурации before-d1e.
Команда отката: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 1bf4fc85a6d5`.
Три проверенных временных файла хоста, браузер/сессия/RPC и блокировка закрыты;
полная рабочая копия выпуска, образ, архив и частный аудит сохранены.
Доказательства `native-preview-final2-*` текущего implementation-stage.

## Предыдущий выпуск17.10.2026:1bf4fc85a6d5

Private8a8fbe3d9564ab52d9aec9211cab98596a4d14ae, public1bf4fc85a6d52783427727c102438a770a5ef005; config25728f973a0d70bf9be4aa6e5e1c771b3722becb44ebbf945f72b7b02643f23d. Все9 проверок точного источника и5CI прошли; healthy/0restarts, schema diff0/SQL0, Mastra45/21чужой контейнер сохранены. Полный архив12,842,701байт/SHA80f98dfa8d51940825a051c755d6f2c1d881c8c922297e2c2e852eebe9de3247 совпал. Проверенный откат058a412aed6e/config07af0138aded3eec1b7fea0c99a7d91964f5710ff904ab90daea32aa732bf9c3.

Название, перенос шапки, настоящий200% и смена языка общих/ручных форм прошли фактический контроль. Кандидатjvrq.20 исправляет вызов штатного предпросмотра по запросу правки; он ещё не выкатан. Ручной текст474знака/история1 и исходный обзор сохранены. Доказательства epic-final-* текущегоjvrqstage; прежние выпуски ниже — история.

## Состояние перед завершающим выпуском17.10.2026:058a412aed6e

Вproduction работает public058a412aed6e43c0585e27158c1a8fece9ab8307,
проверенный private68c2ca01f2c7935704a45a148478990cd49c7209.
Все9 штатных проверок и5publicCI прошли; healthy/0restarts,
Mastra45таблиц и21чужой контейнер сохранены, Prisma diff0/SQL0.
Фактический config07af0138aded3eec; registry manifest0ade4242dacc8774.
Полный архив12,832,415байт/SHAa952501ff6f4b4f2775051cb1748cd20b2e4834f7cb304a429e36658ca2fb7ea совпал.
Проверенная цель откатаd1e03a19cfad/configd73ac6de51066050.
Штатный откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh d1e03a19cfad`.

Свежая проверка создала аватар и материалы, настроила существующую тестовую
группу, сохранила ответы, адаптацию и бронь20октября12:30МСК без публикации.
Прежние43заготовки/22поста/11аватаров точны. Завершающий кандидат исправляет
название при создании, перенос шапки, прежний текст в истории обычной правки
и смену языка встроенных и ручных форм;
он ещё не выкатан. Отменённые проверки промежуточныхc05/8e не считаются принятым
выпуском. Доказательства: текущийjvrqimplementation-stage, fresh-chain-*;
итоговые проверки кандидата и фактический production-прогон записываются отдельно.


## Предыдущий выпуск на 17.10.2026: d1e03a19cfad

Приватный источник `2d1175eb17de420d53d9b3420b2cd80f7755ca67`, публичный
коммит `d1e03a19cfad052c85220696ecb8b91e17e6b880`, образ
`ghcr.io/maslennikov-ig/content-factory-next:d1e03a19cfad`.
Digest `sha256:aa8766bd043b8142c9075a88ec3b4a761ad146d09af41a844444fb5195938a8a`,
config `sha256:d73ac6de51066050c5bbeb4f657673763970464d0f81b214d72dc87299ade07b`.
Архив production: 12 811 671 байт, SHA-256
`b9405b5f3acc27e8daf17622b7a2d2482d7cf55dfe5fe5cb6ba248cc317a7041`;
совпадает с проверенным образом. Все 9 проверок точного источника и 5 заданий CI
прошли: локально Jest 677 / 12 391 / 70 пропусков, в CI 677 / 12 389 / 72;
Node 123 / 0 ошибок / 4 пропуска окружения, Python 50. Два прежних прогона CI
прервались на лимите 30 минут; только лимит полного задания увеличен до 45.
Состав тестов и проверка завершения всех трёх частей сохранены, прежние отказы
не выданы за успешную проверку. Штатные pull и switch прошли; до и после
переключения diff 0 / SQL 0, схема не применялась.

Платный прогон исходной заготовки за **9–16 октября** прошёл одним запросом
и одним обычным выбором четырёх подтверждённых событий 15–16 октября.
**Название и текст обновились автоматически вместе**, через один существующий
вызов draft: название на 39 знаков соответствует периоду, обзор на 1493 знака.
Ручной правки названия после запроса, повторного уточнения дат и отдельной команды
на редактуру не было. Название и полный текст совпали с базой в панели чата
и заново открытом ручном редакторе. В штатной истории видны все 6 версий,
точные исходные 3177 знаков и предыдущие 1042 знака сохранены. Личное наблюдение
автора о подсказках сохранено дословно; новости 6–8 октября удалены.
События и даты независимо сверены с [официальными обновлениями OpenAI](https://openai.com/products/release-notes/).
Два потока HTTP 200 завершились маркером DONE без ошибок; 5 записей учёта
succeeded, из них один draft. Сумма журнала 0.05727408 USD не доказывает
полноту счёта провайдера. Прежний контрольный материал на 676 знаков не изменён;
публикаций, адаптаций и ручных сбросов квот нет.

После штатного удержания: healthy / 0 перезапусков, 3 процесса online,
21 232 914 432 свободных байта; Mastra 45 и отпечаток схемы сохранены,
соседние 21 контейнер и тома не изменены. Оставлены текущий выпуск и проверенный
откат `0c8ab40e912c`, config
`733f4bbdbfcb00083a2e45ad5edb80635271b4255cea94de14c02ce2ec286231`.
Команда отката: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 0c8ab40e912c`.
Удалены только собственные старые теги 3166/f975 и по одной старой копии
.env/app.env. Браузер, RPC, файл сессии и 3 проверенных серверных помощника
закрыты или удалены, блокировка освобождена; учётная запись не менялась.

Доказательства `title-budget-*.actual.*`, `title-paid-original-control.actual.json`,
`title-paid-dom-parity.actual.json` и `title-production-*.actual.json` находятся
в текущем stage. В них только технические метаданные и хеши; исходный текст,
вывод модели, журналы UI и скриншот сохранены в закрытой локальной копии вне Git.
Задача `.11` / HOBA-5816 закрыта с подтверждением Linear; эпик и `.8` сохраняют исходные широкие проверки владельца.

## Предыдущий выпуск на 16.10.2026: 0c8ab40e912c

Приватный источник `859d8ca611612a60628f6cb8f79daeda853dbff8`, публичный
коммит `0c8ab40e912cd00216e100edbd62ae340f109186`, образ
`ghcr.io/maslennikov-ig/content-factory-next:0c8ab40e912c`.
Digest `sha256:1d986ddebbbbee42f537ac3956770493905719c8621f773954e2be41cda8b243`,
config `sha256:733f4bbdbfcb00083a2e45ad5edb80635271b4255cea94de14c02ce2ec286231`.
Полный архив production: 12 806 968 байт, SHA-256
`10787c1f5c357e891beb915b5147de007c5e05a49436914156cf50659bc38f4e`;
совпадает с проверенным образом. Все 9 проверок точного источника и 5 заданий CI
прошли. Локально Jest 677 наборов / 12 375 тестов / 70 пропусков;
CI 677 / 12 373 / 72 пропуска. Node 123 / 4 пропуска окружения, Python 50.
Пропуски не выданы за проверку отдельного окружения. Штатные pull/preflight/switch
прошли: diff 0 / SQL 0, схема не применялась.

Платный контроль исходной заготовки **прошёл одним запросом**: новый период
9–16 октября вместе с исключением 6–8 октября сразу запустил стандартный поиск.
Карточка предложила подтверждённые официальные события 15 и 16 октября;
после одного обычного выбора автоматически сохранён самостоятельный обзор
на 1042 знака. Повторного уточнения дат и отдельной команды на редактуру не было.
Исходные 3177 знаков и прежний обзор на 850 знаков сохранены в истории;
редактор рядом с чатом и заново открытый ручной редактор точно совпали с базой.
Название остаётся отдельно редактируемым: устаревшее название предыдущего
контрольного прогона приведено в соответствие через штатное поле без команды модели.

Отдельный платный контроль предпросмотра на собственном тестовом материале
показал все 676 знаков «до» и 448 «после», совпавшие с публичным ответом сервера.
Раскрытие с клавиатуры, узкий экран 390 px и увеличение через CSS прошли проверку.
Отклонение всех правок сохранило 676 знаков без новой версии. Все 4 потока чата
и 8 записей учёта завершились успешно; публикаций и адаптаций нет.
Сумма журнала 0.06088265 USD не доказывает полноту счёта провайдера.

После штатного удержания: healthy / 0 перезапусков, 3 процесса online;
22 357 901 312 свободных байт, Mastra 45, соседние 21 контейнер и тома сохранены.
Откат `f975a2961f9d`, config
`1d9aa1a2b3365f937a89e98e955c25eef671f35455ae98d3505f523186bf580e` проверен.
Команда отката: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh f975a2961f9d`.
Удалены только собственные старые теги d57/8127 и 2 разрешённые копии конфигураций.
Собственные браузер, RPC, файл сессии и 3 серверных помощника закрыты/удалены;
блокировка снята, учётная запись не менялась, ручных сбросов квот не было.

Эпик и `.8` открыты для исходных более широких проверок владельца; отдельно
записана полировка причин правок, где модель иногда использует названия полей.
Доказательства: `dialogue-final-*.actual.json`, `dialogue-one-request-paid-ui-control.actual.json`
и `dialogue-complete-preview-paid-ui-control.actual.json` в текущем stage.
Предыдущий d57 не переключался в production: CI выявил гонку первого рендера
переводов в тесте; точечное ожидание карточки исправлено, все проверки повторены
на окончательном источнике. Прежние отрицательные доказательства сохранены.

## Предыдущий выпуск на 16.10.2026: f975a2961f9d

Приватный источник `7c8eb3e5a04b9992dd17c6f2db542267deb58133`, публичный
коммит `f975a2961f9d24753f160710cbb995017419b030`, образ
`ghcr.io/maslennikov-ig/content-factory-next:f975a2961f9d`.
Digest `sha256:72b4e9d88fbae1b266df753497c4ed8e79d6d693e8ad61b50c14a542a043a24b`,
config `sha256:1d9aa1a2b3365f937a89e98e955c25eef671f35455ae98d3505f523186bf580e`.
Полный архив исходников из production: 12 793 136 байт, SHA-256
`17d0529f71b7c96ff92129e48d4e498567ab6cc510efc7e7aa89ea1621ee90b5`.
Он совпал с проверенным образом. Все 9 проверок точного источника и 5 заданий CI
прошли: Jest 674 набора / 12 320 тестов, Node 123, Python 50;
70 пропусков Jest и 4 проверки Node с отдельным окружением сохранены.
Штатные pull/preflight/switch прошли, diff 0 / SQL 0: схема не применялась.

Платный контроль исходной заготовки за 9–16 октября **прошёл**: стандартный
поиск получил 20 источников и 2 подтверждённых события с датами и официальными
ссылками. После выбора и отдельной редактуры через тот же чат сохранены
новый заголовок и обзор на 850 знаков. Исходные 3177 знаков остались в истории.
Редактор рядом с чатом и заново открытый ручной раздел показали точный
сохранённый текст. Все 6 потоков чата и 10 записей учёта завершились;
адаптаций и публикаций нет. Ранее созданный контрольный материал не изменён.
Сумма журнала 0.07004274 USD не доказывает полноту счёта провайдера.

После штатного удержания: healthy / 0 перезапусков, 3 процесса online;
22 367 506 432 свободных байта, Mastra 45, соседние 21 контейнер и тома сохранены.
Проверенный откат `8127fc163385`, config `249128fb17626ed8418d88f97813177f46fb165b309a661847f43bf96798c3a7`.
Команда отката: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 8127fc163385`.
Удалены только 2 старых собственных тега и 4 разрешённые копии конфигураций.
Собственные браузер, файл сессии и 3 временных серверных помощника удалены,
блокировка выкладки снята; учётная запись и квоты не менялись.

Общий эпик и `.8` открыты: остаются исходные проверки владельца и отдельные
недостатки диалога — повтор старых дат при уточнении, неверная фраза после
сохранения ресерча и обрезанный предпросмотр полной правки в карточке чата.
Проверка прошла с явным уточнением одного периода и отдельной редактурой;
это не утверждение о безошибочности любых формулировок.
Доказательства: `research-repair-revisions-*.actual.json` в текущем stage.

## Предыдущий выпуск на 16.10.2026: 8127fc163385

Приватный источник `d725dff678aba3f9370d169bf3c30040fd7dc61a`, публичный
коммит `8127fc163385dde41062309198c479f1046404b1`, образ под прежним registry
`ghcr.io/maslennikov-ig/content-factory-next:8127fc163385`.
Digest `sha256:b70da1b9fab39ad6f18c9010f42befcc5428957ec4c386599c4e2b759575195a`,
config `sha256:249128fb17626ed8418d88f97813177f46fb165b309a661847f43bf96798c3a7`.
Полный архив12 791 022байта/SHA-256
`6c9a72c6616959cc7d9c74c82f1a867f3881209505fac8f7cc301426069cc3e7`
совпал с production. Все9 локальных проверок и5 заданий CI прошли;
Jest674 набора/12 319тестов, Node123, Python50;70 Jest/4 Node пропуска сохранены.
Штатные pull/preflight/switch прошли; diff0/sql0, схема не применялась.
Healthy/0restarts,3 процесса online, Mastra45/21 соседний контейнер и тома сохранены.
Проверенный откат `add562bfc20a`, config5f48f278; до удержания свободно19.48GB.

Реальный стандартный поиск за9–16октября нашёл2 подтверждённых новых события
с датами и официальными источниками; старые факты в выбор не попали.
Первое применение сохранило3479знаков, но **не прошло проверку истории**:
`acceptCoreResearch` не добавлял старый текст в revisions. Исходный текст3177
знаков/hash8d02 восстановлен из точной резервной копии обычным UI-редактором;
промежуточный9017 сохранён как версия. Счётчики квот и учётная запись не менялись,
адаптаций и публикаций нет;6 записей учёта терминальны. Глубокая квота месячная3/3;
стандартный поиск продолжен в доступной штатной квоте. Локальная правка истории
и регрессии69PASS готовы; для закрытия#1094 требуется повторный выпуск и
платный UI-контроль с прежним текстом в истории и равенством ручного редактора.
Доказательства: `research-repair-*` в текущем stage. Предыдущие доказательства сохранены.

## Предыдущий выпуск на 16.10.2026: add562bfc20a

По явному разрешению владельца опубликован и выложен «ИИ-помощник»:
приватный источник `126b76819253d02942f58e5131ccdc6fc0515710`, публичный
коммит `add562bfc20aa2edf26e9d343c7d3aae6439a884`, образ
`ghcr.io/maslennikov-ig/content-factory-next:add562bfc20a`.
Digest реестра `sha256:4d3a24ed7583139b2b98620f6234d7b5ed4a393bc0ac767a809d911129f16fa1`,
config `sha256:5f48f2783e9c8a6516e3c4fb3757e127490651abd36f5ff808cfcb2761f2b2bd`.
Архив исходников: 12 779 606 байт, SHA-256
`3aae4eadb9a2f5fa316563ab39ed086a8df11199bbfe7e31f20dca210b8cbe04`;
полная загрузка из production совпала с проверенным образом.

Все9 проверок точного источника прошли: четыре сборки, три проверки типов,
Jest672 набора/12 290 тестов, Node123, Python50, документация и процессные
проверки. Сохранены70 пропусков Jest и4 проверки Node, требующие отдельного
PostgreSQL-окружения. Все5 публичных заданий CI прошли, включая полный набор
и сдвиг календаря. Проверки nginx, CLI help и архива внутри образа прошли.

Штатная загрузка подтвердила digest и свободное место. Проверка новой
Prisma6.5 дала diff0/sql0: схема не применялась. После переключения приложение
healthy, перезапусков0; backend/orchestrator/frontend online. Mastra45 и её
отпечаток,21 соседний контейнер и состав томов сохранились. API, ready, вход
и версия исходников отвечают200. После штатного удержания свободно
22 391 259 136 байт; удалены только два старых собственных тега и четыре
разрешённые копии конфигураций. Проверенный откат `0e8f25e5fe9f`, config
`sha256:911a9b6a7e7fae5118c70698be18111cf258da3a1dc62d38e46a62ba05f723bc`.
Команда отката: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 0e8f25e5fe9f`.

Платный контроль создания в реальном чате прошёл: материал676 знаков сохранён,
редактор чата и ручной раздел показывают тот же текст; запись сохранилась
после финальной выкладки. Контроль обновления исходного обзора за9–16 октября
**не прошёл**: широкий и уточнённый поиски получили свежие источники, но ни
один новый факт не прошёл временной отбор. Старый текст не изменён, новых
адаптаций и публикаций нет. Дефект лимита чтения, диагностики и показа старых
фактов записан в `content-factory-next-jvrq.9`; эпик не закрыт. Это не
подтверждение качества обновления новостей. Временный браузер, файл сессии
и собственные серверные помощники удалены; учётная запись владельца не менялась.
Точные доказательства: `.codex/stages/content-factory-next-jvrq-implementation-20261016/`.

## Предыдущий выпуск на 08.10.2026: cae3cd8340e0

Работает `ghcr.io/maslennikov-ig/content-factory-next:cae3cd8340e0`, публичный
коммит `cae3cd8340e06058365a9c9adca8194858abbb12`, проверенный приватный
источник `e2ec588dca449dcbaefe1b2a56ef42bcb2408a6d`. Digest реестра
`sha256:53cefe055fa9c3a2559afbb2f029932836d391715c53805132c1ac246ea669b0`,
config образа `sha256:a70e865a332aeae3701bfabc5fbb97f9c9b1d04596ab64536fa3c8eef0e8a053`.
Проверенный откат на хосте: `4a8e57d96545`, config `b0a30d6627a3`.
Команда: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 4a8e57d96545`.

Выпущены упрощённое поисковое резюме и сохранение адаптации до подбора времени
канала. При пустом расписании готовый текст остаётся черновиком. Все исходники
интерфейса совпадают с выпуском, где приняты указания ИИ и индикатор обработки.
Анализ стиля сохранён: сопоставимого сравнения нет, задача `.17` принята по
предусмотренному варианту INCONCLUSIVE → RETAIN_CURRENT.

Все девять локальных проверок прошли: 629 наборов Jest / 11493 теста,
Node 122, Python 50; 9 Jest и 4 Node пропуска обозначены явно. Все пять публичных
CI jobs прошли: build, full-suite, календарь+400, native Docker/PostgreSQL31,
CodeQL. CI Jest: 11491/11skip; все три части full-suite прочитаны. В образе
308 тестов логики прошли; дополнительные29 проверок разрешений прошли с
документами, подключёнными readonly — документы не входят в runtime.
Nginx прошёл; справка commands проверена без сети с подменой только Prisma
connect/disconnect, не подтверждает работу команд с БД.

Actual schema preflight нового чистого образа до и после: diff0/sqlLines0,
SQL не применялся. Product77 и Mastra45 сохранили отпечатки. Новый контейнер
healthy/0restarts; native backend/orchestrator/frontend работают. Сохранены
остальные21 контейнер и состав каналов. Пять публичных маршрутов отвечают200;
архив12485122 байта, SHA-256
`aaa8594fb03fbe1947eb25e842d5df0087f97194d12b0cb35402b39a9e7ca089`,
а исходники и bundles совпадают с проверенным образом.

Actual A1 через13 chat POST: шесть полей голоса, одна мысль/CORE/ответ,
готовая адаптация306 знаков при postingTimes=[], затем явная бронь
10Oct18:00UTC без публикационной очереди и изменения текста. Paid generation
учтён отдельно от agent; все26 итоговых записей terminal. Actual три поисковых
ответа Telegram/1C/ставка проверены по новым источникам; ограничения честные.
Четыре типа карточек и контекст брони открываются рядом; mobile390 без overflow.
Аккаунт и собственный инертный канал отключены, прежняя сессия401; история
сохранена, временные credentials/host/app helpers удалены.

После проверок штатное удержание сохранило cae3 и фактический rollback4a8,
удалило только старый собственныйf26 тег и четыре разрешённые копии конфигураций.
Все текущие контейнеры сохранены. До этого оно освободило около17.5GB, сохранив
тогдашние serving4a8 и rollbackf26. Других ресурсов скрипт не удалял.

Получасовая приёмка памяти пройдена:31 измерение за1830.10с,56.79–57.58% по исходной формуле Docker;1792MiB,2 подключённых канала,все33 обработчика,процессы и схемы сохранены.
Итог: `.codex/stages/content-factory-next-0qgn-completion-20261008/root-acceptance.json`.
Общий SaaS/EPIC остаётся открытым: `.5` фиксирует реальные эксплуатационные
пробелы, legal/цены/ChatGPT/offsite и исторический порог ресерча сохранены в Beads.
Восстановления существующих копий и реальной социальной публикации не было.

Исторические записи ниже не описывают текущий хост.

## Предыдущий выпуск 08.10.2026, 17:09 UTC: 4a8e57d96545

Владелец разрешил «Push, Merge, Deploy». Работает
`ghcr.io/maslennikov-ig/content-factory-next:4a8e57d96545`, публичный коммит
`4a8e57d965450e60b6aa0738737e92e71acfd628`, проверенный приватный источник
`5ab9548af74fd98c7100f967d9ad220e1f36ae89`. Digest реестра
`sha256:27abb02a316940d4a0df8ce75080067272aaa9ef97039e5033cb10cf5fcf99cb`,
config образа `sha256:b0a30d6627a34911bd57e31ffe6cd4c24b7b3bd6b86833f5e4cbfb59ca065201`.
Откат: сохранённый на хосте образ `f26f751445a8`, config `15b9bdeb72a4`.

Выпущены одна комплексная автоматическая правка ядра и сохранение
содержательного текста адаптаций. Интерфейс указаний и индикатор обработки
сохранены. Все обязательные локальные проверки и пять заданий публичного CI
прошли. Jest: 627 наборов и 11 508 тестов прошли, 9 тестов пропущены;
Node: 122 прошли, 4 пропущены; Python: 50 прошли. В образе прошли 154 затронутых
теста, проверка запуска команд и nginx. Приложение healthy, перезапусков нет,
три процесса PM2 online. API, входная страница и исходники отвечают HTTP 200;
архив и исполняемые файлы совпадают с проверенным образом. Схема до и после
переключения без расхождений, SQL не применялся. Отпечатки 77 таблиц продукта
и 45 таблиц Mastra сохранились. Заменён только контейнер приложения;
остальные 21 контейнер сохранены.

Проверка схемы читала текущий `app.env` через dotenv в одноразовом контейнере:
`docker --env-file` сохраняет кавычки, а чистому образу недостаёт schema-engine.
Для проверки использован совместимый проверенный engine Prisma 6.5,
смонтированный только для чтения. Временный файл и каталог удалены.
Исправление постоянной процедуры записано в Beads `content-factory-next-0qgn.22`.
Очистка образов проверена только в dry-run: текущий скрипт выбрал бы новый
непроверенный кандидат вместо фактического образа отката `f26f751445a8` и удалил
бы этот образ. Исправление записано в Beads `content-factory-next-0qgn.21`.
До него сохранять фактический откат и не запускать эту очистку.
После выпуска свободно около 12,8 ГБ.

Доказательство: `.codex/stages/content-factory-next-0qgn-editorial-delivery-20261008/root-release-acceptance.json`.
Поиск, сравнение анализа стиля и исходный эпик остаются отдельными открытыми
задачами. Платная проверка качества текста, восстановление копий и новые
социальные действия в этот выпуск не входили.

Исторические записи выпусков ниже не описывают текущий хост.

## Текущий выпуск на 03.10.2026: de615 и откат к48f6

Работает `ghcr.io/maslennikov-ig/content-factory-next:de6151715a70`, публичное
дерево `de6151715a70244263d9ea53de9fc045baf7f961`,
Source-Commit `df1a0b903db9844e8d6edba4dfddd2d9bf41ee6d`.
Index digest `sha256:d74d6127416c652bd6f7b3ca2090bab294afb241bf0bf8c7f1317d5631ce5726`;
config на хосте `sha256:31a791b9f17c736ef55d990d7d4e21512d412f3c0b0d14ad33f6fc374705f53f`.
Штатный откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 48f6a1a5fa48`.
Архив исходников11785541 байт,
SHA-256 `bf739db7906bb2903e6c91e940bbe1eb0d9a8a793872fbb9c2704ffd026b3fc0`.

Точный df1 прошёл все девять локальных проверок, включая Jest611/11009PASS,
Node122PASS/4PGskip и Python50. Фактический public Build37069977798 прошёл build,
полную трёхчастную suite, календарь+400 и native31. CodeQL переиспользована только
по доказанному совпадению прежнего apps/libraries дерева; новый кандидат с правками
продуктовых исходников требует нового фактического CodeQL запуска.

Переключение22:27:43Z: healthy0/1792MiB, все39 чужих контейнеров и33 очереди сохранены.
Prisma diff пуст; Product77/1431 и Mastra45/838 без DDL/восстановления копий.
Строгий первый pull отказал до загрузки. После точной проверки нулевых ссылок
удалён только старый собственный hosted438f тег; freed2923073536B, локальная и
опубликованная копии сохранены. Serving48/rollback6076 и чужие ресурсы сохранены.
После переключения штатное удержание ещё не запускалось; доступный откат48f6
проверяется перед каждым следующим переключением, исторические D5 уже не цель.

Текущее B1, сводка поиска, ручные шесть полей, адаптация и Windows1440/390 прошли.
MCP initialize/tools-list66 без tool/model вызова. Три собственных стенда отключены:
16 базовых доступов отозваны, история/учёт сохранены. A1 ещё выполняется отдельно.
Фактический анализ восьми текстов завершился с9SUCCESS/0pending после таймаута
клиентского helper; повторного POST не было. TONE/TOPICS600 содержат повреждённые
незакрытые цитаты: качество FAIL, источник повреждения неизвестен. Следующее
исправление готовится в новых V2 результатах; история не переписывается.
Холодные3/60с53.65% и поздние thin62.58% не являются полным тёплым замером.
Исходный порог строго<60%, все33 очереди и обычный GC сохраняются.
Реальная клиентская публикация и подключение ChatGPT остаются неподтверждёнными.
Владелец исключил восстановление существующих копий/отдельные учения, не работу сервиса.

## Предыдущий выпуск 02.10.2026: 6076 и прежний откат кD5

На этом этапе работал образ `ghcr.io/maslennikov-ig/content-factory-next:6076c28eb033`,
публичное дерево `6076c28eb0337d8be78b733146f0235f34b2fa8c`,
`Source-Commit: 1c7c86f838f4a165d4695b5e3f12cd828b893a12`.
Digest реестра — `sha256:784caf919f246be77362348569c6b7c1de6ed818278af95b0e37f3910d22d2f6`;
config на хосте — `sha256:b6b12dfe7975af13008baeb9b00c1d362f70ace2c9ed5ed60dfc6a91a3a7eef4`.
Штатный откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh d5b71523ad0b`.
Образ D5 сохранён на хосте; копии конфигураций имеют суффикс
`.bak-before-6076c28eb033`.

Точный1c7 прошёл девять локальных проверок: три проверки типов, четыре сборки,
Jest607/10777PASS/9SKIP, Node122PASS/0FAIL/4SKIP, Python50OK, документация,
оформление, процесс и diff. Публичные Build37010513897 и Quality37010514013
успешны для точного6076; приняты журналы полной проверки, сдвига календаря и
нативного Docker/PostgreSQL. Отсутствующая Chromium-проверка в CI остаётся
оговоркой. Более поздние изменения исходников не покрываются receipt1c7.

Фактический Prisma diff пуст: Product77/1431 и Mastra45/838 сохранились.
DDL и восстановление существующих копий не выполнялись. Контейнер healthy,
перезапусков нет; лимит1792MiB и остальные39 контейнеров с Config/HostConfig,
процессами и compose сохранены. Изменены только две переменные выпуска.
API, вход и исходники отвечают200; готовность очередей проверена через Temporal.
URL `/api/public/readiness` не реализован и не является проверкой готовности.
Полный архив11750299 байт, SHA-256
`31c6e53730214d6a33e94d662ff210b4619495a560ef6e274c6184a3f27f746b`.

Первый строгий pull отказал до загрузки. По разрешению владельца оформлено
точное исключение: после сверки всех40 контейнеров, локального образа, реестра,
слоёв и нулевого числа ссылок удалён только собственный старый тег459378515e24.
Освободилось2922430464 байт; неизменённый порог повторного pull пройден.
Локальный и опубликованный459 сохранены; повторная загрузка занимает неизвестное
время. Чужие образы, общий кэш, тома, базы и SQL/GPG копии сохранены.
Штатное удержание сохранило6076 и D5, удалив только две старые собственные копии
`.env.bak-before-cb456e7b0479` и `app.env.bak-before-cb456e7b0479`.

Новые собственные проверки: черновик B1, завершённые поисковые резюме,
ручные шесть полей голоса, анализ восьми текстов, адаптация430 символов в трёх
абзацах, браузер1440/390 и MCP66. Всего15 успешных учтённых вызовов, незавершённых
нет. Все три тестовых стенда отключены, их ключи отозваны; история сохранена.
Реальная клиентская публикация и фактический ChatGPT этим не подтверждаются.
TONE599 снова содержит оборванную цитату: отдельное исправление9f2f/c164
принято в исходниках, ещё не выложено. Оно сохраняет законченный префикс92
символа, удаляет507, проверяет опоры после объединения и не добавляет вызовы.

Полный замер14:13:39–14:44:09Z:31 измерение за1829,935797с,
64,1037–64,8228% по исходной формуле Docker. Порог строго ниже60% не пройден.
Все33 обработчика активны; процессы, исходники, схема и идентичность канала
внутри окна сохранены. Точная идентичность канала до выпуска неизвестна.
Принудительный GC, исключение очередей и повышение лимита не применялись.
Следующий общий кандидат требует новой точной приёмки и полного наблюдения;
экономия от отдельных SDK не выводится из этого замера.
В него готовятся отложенная загрузка публичного SDK X, загрузка кнопки Farcaster
после появления в браузере и ограниченный числовой замер V8. Эти изменения ещё
не подтверждены новым рабочим образом; текущая версия остаётся6076.
Эпик остаётся незавершённым. Доказательства: `application-release-6076c28eb033-root-acceptance.json`,
`owned-product-runtime-6076-root-closeout.json` и
`hot-memory-6076c28eb033-root-threshold-decision.json` в приватном каталоге стадии.

## Предыдущий выпуск 02.10.2026: d5b715 и прежний откат к459

Сведения ниже относятся к моменту выпуска D5. Старый тег459 уже удалён на хосте
при подготовке6076; текущая доступная цель отката указана выше.

Работает образ `ghcr.io/maslennikov-ig/content-factory-next:d5b71523ad0b`,
публичное дерево `d5b71523ad0b66a8b0ba60de9c47cb69533123b7`,
`Source-Commit: 99e99377ce699d0d6d904571e2a775419b785529`.
Digest реестра — `sha256:04ff9bdc925e7e6c0a429ec8c35b1be1b15f15649fddbfbb5a92d2bd233c3bad`;
config на хосте — `sha256:721472c1a4634820712f11fa432b37f6c5c6077f78dfaaf117392c4e72427b1c`.
Штатный откат: `CF_DEPLOY_HOST=helixa-prod scripts/release/switch-host-image.sh 459378515e24`.
Этот образ сохранён на хосте. Копии конфигураций до переключения имеют суффикс
`.bak-before-d5b71523ad0b`.

Точный99 прошёл все девять локальных проверок выпуска: три проверки типов,
четыре сборки, Jest606/10719PASS, Node122PASS/0FAIL, Python50OK и проверки
документации, оформления, процесса и diff. Явные пропуски окружения сохранены.
Build36997995254 и CodeQuality36997995248 завершились успешно для точного
публичного коммита; сверка сохранённых журналов и привязок CI принята.
Дальнейшие правки этого runbook не расширяют покрытие исходного receipt99.

Фактический Prisma diff нового образа пуст. Product77/1431 и Mastra45/838
сохранили контрольные суммы; DDL и восстановление копий не выполнялись.
Контейнер healthy/0restarts, лимит1792MiB сохранён. Публичные API, вход,
готовность и версия исходников отвечают200. Полностью скачанный архив содержит
11740361 байт, SHA-256
`c3e5f266e2a10ee6a8e36a89eb917e861c93af09f5d7f804c10b17af77a056fd`.
Остальные39 контейнеров, их Config/HostConfig и процессы, а также compose
сохранились; изменились только `CF_IMAGE` и `CONTENT_FACTORY_RELEASE`.

Первый штатный pull отказал до загрузки:10,66 ГБ доступно при требуемых12,37 ГБ.
По общему разрешению владельца root оформил отдельное точное исключение:
удалён только неиспользуемый собственный тег `cb456e7b0479` после свежей сверки
всех40 контейнеров, реестра, полного списка слоёв и отсутствия ссылок.
Фактически освободилось2922348544 байт; неизменённый порог повторного pull пройден.
Работающая459 сохранилась и стала целью отката. Локальный/опубликованный cb456
и его исходники сохранены; более старый откат требует повторной загрузки
неизмеренной длительности. Чужие образы, общий кэш, тома, базы и SQL/GPG копии
не затрагивались. Штатное удержание сохранило D5 и459, удалив только две
старые собственные копии `.env.bak-before-27a3d02850c3` и
`app.env.bak-before-27a3d02850c3`; все39 контейнеров и рабочие файлы сохранены.

Короткое наблюдение3/60с не является приёмкой памяти: старые записи обработчиков
оставались после переключения. Полный замер11:55–12:26Z завершён:31 измерение
за1829,916с,62,7557–63,7630% по исходной формуле Docker. Порог строго ниже60%
не пройден. Все33 обработчика активны; контейнер, процессы, схема, исходники и
единственный активный канал внутри окна сохранились, перезапусков нет. Точной
идентичности канала до выпуска не доказано: прежние данные содержали лишь
агрегаты. Лимит1792MiB сохранён; принудительного GC или исключения очередей нет.
После полного отказа по порогу принято узкое отложенное создание клиента
Farcaster2ee/8c0a96f87 вместе с исправлением тона49daf/d762. Их общий выпуск
требует свежих полных проверок и нового сопоставимого наблюдения; экономия ещё
не измерена. Механический перенос Nostr не принят: публичный корневой API
не позволяет сохранить исходные захваченные значения WebSocket.

Свежий черновик и адаптация прошли: выбран ручной голос,449 символов и три
связных абзаца, два успешных вызова модели, черновик без назначенного времени.
В браузере1440/390 проверены сохранение, перезагрузка и пять шагов руководства;
тестовый канал внесён явно, реальное подключение или публикация не заявляются.
MCP отвечает и возвращает66 инструментов. Все три собственных тестовых стенда
отключены, их ключи отозваны; результаты, учёт вызовов и история сохранены.

Резюме1С завершено и честно сообщает о нехватке материалов: обрыв0qgn.8 закрыт.
При этом пять страниц слабо отвечают предмету; причина UNKNOWN, код запросов,
маршрутизации и допуска источников не изменился. Новое описание тона снова
обрывается внутри цитаты на границе слова:0qgn.9 остаётся открытой до выкладки
и фактической проверки расширенного узкого исправления49daf/d762.
Эти результаты не объявляют весь EPIC или SaaS завершёнными. Доказательства:
`application-release-d5b71523ad0b-root-acceptance.json`,
`owned-product-runtime-d5b71523ad0b-root-closeout.json` в приватном
`.codex/stages/content-factory-next-0qgn-product-runtime-release/evidence/`.

## Предыдущий выпуск 02.10.2026: 459 и прежняя цель отката

Работает образ `ghcr.io/maslennikov-ig/content-factory-next:459378515e24`,
собранный из публичного дерева `459378515e24611daaaf23572fc59b62ca3412d7`
с `Source-Commit: 3bc4bea11727f004c573b824f7e0ae3b88065318`.
Digest реестра — `sha256:ffeb76da381b84988122525c728fca1e2e555d6ebf8be7a2a3a41d26bc3e8ff5`;
config образа на хосте — `sha256:adf2aaa5777d72d1eb38c783fd994e5b6261383d8933fbffd0a0bbb39035f630`.
Откат выполняется штатным `switch-host-image.sh cb456e7b0479` с заданным
`CF_DEPLOY_HOST`; этот предыдущий образ сохранён на хосте. Копии `.env` и
`app.env` до переключения имеют суффикс `.bak-before-459378515e24`.

Точный исходный коммит прошёл полный локальный выпуск: Jest604/10643PASS,
node122PASS/0FAIL, Python50OK, четыре сборки, типы, документацию и процессные
проверки. Явные пропуски проверок окружения остаются пропусками. Публичные
Build36974058930 и CodeQuality36974058998 завершились успешно; полный CI
подтвердил все три части `pnpm test`, отдельный сдвиг календаря на400 дней и
реальные Docker/PostgreSQL/Redis проверки. Это доказательства исходного
коммита3bc4, а не более поздних правок этой записи.

Перед переключением фактический `prisma migrate diff` вернул пустую миграцию.
Product77/1431 определений и Mastra45/838 определений сохранили контрольные
суммы; DDL не применялся. После переключения контейнер healthy/0restarts,
API, вход, исходники и архив отвечают200; все33 очереди проходят readiness.
Архив исходников —11719711 байт,
SHA-256 `d0975a3bcca61ba7b976444303e26991407911ce194ff07968b2e9189acf1ad2`.
Остальные39 контейнеров и compose сохранились; в рабочих файлах изменились
только `CF_IMAGE` и `CONTENT_FACTORY_RELEASE`.

Первый pull штатно отказал:10,68 ГБ свободных при требуемых12,37 ГБ. В рамках
явного разрешения владельца на необходимые действия по всему EPIC root
оформил отдельное исключение и удалил только неиспользуемый собственный тег
`27a3d02850c3`, предварительно сверив локальный образ, реестр, все40 контейнеров
и отсутствие ссылок. Освободилось2,92 ГБ; новый pull прошёл неизменённый порог.
Мгновенный откат к27 на хосте теперь требует повторной загрузки; его локальный
и опубликованный образ сохранены, длительность загрузки не доказана.
Работающий cb456 сохранился и стал целью отката нового выпуска. Штатное
удержание после проверок сохранило459 иcb456, удалив только две старые копии
конфигурации `.env.bak-before-438665412829` и
`app.env.bak-before-438665412829`. Общий кэш, чужие образы, тома, базы и SQL/GPG
копии не затрагивались. По уточнению владельца восстановление копий и отдельное
упражнение по восстановлению не выполняются; сервис должен продолжать работать.

Исторический полный31/1829,867с замер459 завершился64,42–64,62%: исходный
порог60% не пройден; ранний замер55,47–55,52% его не заменяет. Новая живая проверка
поиска дала4 русских источника по ЕРИР/маркировке Telegram и5 источников по1С;
генерация сохранила черновик за23 секунды. Отдельный обрыв резюме1С записан в
`content-factory-next-0qgn.8`; эти результаты не объявляют весь EPIC или запуск
SaaS завершёнными. Доказательства выпуска:
`application-release-459378515e24-root-acceptance.json` в приватном каталоге
`.codex/stages/content-factory-next-0qgn-product-runtime-release/evidence/`.

**Статус:** `runbook`
**Проверено:** 2026-08-17 (развёртывание `61897268` выполнено по этому порядку целиком).
Выпуск через реестр целиком проведён 20.08.2026: образ `1ab0c6198333` собран из
отдельного worktree, опубликован, вытянут на хост, digest сверен, `CF_IMAGE`
переключён, `cf-app` поднят и проверен.

Второй выпуск через реестр проведён 21.08.2026: образ `428b7da3` собран,
опубликован, вытянут на хост, digest сверен
(`sha256:d8d79108…32501ee4`), `CF_IMAGE` переключён, `cf-app` поднят и
проверен. Заодно `CONTENT_FACTORY_RELEASE` в `app.env` приведён к выпущенному
коммиту: до этого он отставал на две версии, и ошибки приписывались не тому
коду. Прежние `.env` и `app.env` сохранены рядом с суффиксом `.bak-428b7da3`.

Дальше тем же порядком и без отклонений прошли `ad7ce9b6` (digest
`sha256:a0ea9070…fcfa136a`), `4fabf455` (digest `sha256:114da26c…18fa3930`) и
`0eec171a`. У каждого рядом лежат копии конфигурации с
суффиксом `.bak-<тег>`, и каждый раз `migrate diff` возвращал `0`. Порядок
перестал быть однократным упражнением: три выпуска подряд по одному тексту.

Выпуск раздела «Контент» проведён 23.08.2026 по тому же тексту: образ
`1e5e64ab` собран из отдельного worktree на релизном коммите, опубликован
(digest `sha256:1d2c25e3…e3d04dec`), вытянут на хост со сверкой digest,
`CF_IMAGE` и `CONTENT_FACTORY_RELEASE` переключены, копии конфигурации
сохранены с суффиксом `.bak-1e5e64ab`, `cf-app` поднят и здоров за 45 секунд.
`migrate diff` вернул `0` — схему этого раздела применили отдельно 23.08.2026,
и она сошлась. Отдельное дерево сборки здесь не рекомендация, а условие:
`make-source-archive.sh` отказывается работать на дереве, отличном от `HEAD`, а
в общем дереве в это время правили код параллельные агенты. Порядок выполнен на
восьми шагах и ни на одном не отклонился.

Второй выпуск того же дня — `110d2d11` (digest `sha256:72b5daac…c8d0e1ab`),
копии конфигурации с суффиксом `.bak-110d2d11`, `migrate diff` снова `0`. Он
добавил недостающий экран разбора и объяснённый отказ вместо голой 500 при
возврате версии.

Третий выпуск раздела — `5935909250f4` 23.08.2026 (digest
`sha256:f8f648f6…c420a3e`), копии конфигурации с суффиксом
`.bak-before-59359092`, `migrate diff` снова `0`: работа не добавила ни одной
таблицы и ни одной колонки. Он открыл три двери, которые интерфейс обещал, а
продукт не держал: ручной путь мастера голоса, вкладку «Бриф» и приём файлов.
`cf-app` здоров через минуту, три новых маршрута зарегистрированы, без сессии
отвечают `403` (а несуществующий — `404`), потребление сразу после выката —
**975,6 МиБ (54%)**, то есть ровно там же, где замер 22.08.

Четвёртый выпуск раздела — `6b283a565b94` 24.08.2026 (digest
`sha256:af64f616…50ac6d76`), копии конфигурации с суффиксом
`.bak-before-6b283a56`, `migrate diff` снова `0` и `mastra_*` в базе продукта
по-прежнему `0`. Он закрыл пять дефектов, найденных вторым прочтением
предыдущего выпуска. `cf-next-app` здоров за 20 секунд, потребление
**962,4 МиБ (54%)** — там же, где 22.08 и 23.08.

Пятый выпуск раздела — вечер 26.08.2026, **пять образов за один вечер**, и это
само по себе находка. Порядок: `030cd035` (аватар вместо описательного блока,
цитаты из свежих постов), `1506d909` (корпус принадлежит аватару), `e6933ed1`
(разбор тоже принадлежит аватару), `d04368ad` (`null` внутри `in`), `a5e0635c`
(два маршрута без `?avatar`). Работает `a5e0635c27d6`, цель отката —
`a5c9570f36b0`. Копии конфигурации с суффиксами `.bak-before-<тег>` у каждого.
`CONTENT_FACTORY_RELEASE` заодно приведён к работающему коммиту: он стоял на
`ac2c7119a887` при работавшем `a5c9570f36b0`, то есть врал на два выпуска.
`cf-next-app` здоров за минуту на каждом переключении, потребление 940–996 МиБ
(52–56 %) — там же, где 22–24.08.

Выпуск раздела «Контент» после разбора жалоб владельца — `f7849ac290ca`
29.08.2026 (digest `sha256:b0090f5c…52b0e3c3`), копии конфигурации с суффиксом
`.bak-before-f7849ac2`, `migrate diff` вернул пустую миграцию: работа не
добавила ни таблицы, ни колонки. `cf-next-app` здоров за 51 секунду,
потребление **896,9 МиБ (50 %)** — там же, где 22–26.08. Четыре публичных
адреса отвечают: `/api/`, `/auth/login` и `/api/public/source` — `200`,
`/content` и новый `/content/avatars/<id>` — `307` на `/auth` без сессии.
В журнале за шесть минут ни одной настоящей ошибки: два `connect() failed`
относятся к секунде до старта Nest, ещё две строки попали в grep только
потому, что в имени маршрута есть слово `errors`.

Проверено, что образ несёт саму работу, а не только её номер: в собранном
фронтенде есть `.next/server/app/(app)/(site)/content/avatars/[id]`, в
бэкенде — маршрут `passport/field` в контроллере и в контракте, а
`BrandProfileSection` не встречается нигде: удалённая секция удалена и в
сборке.

**Шаг удержания выполнен в тот же день, с разрешения владельца.** На момент
выпуска наших тегов было пять при норме два и 7,4 ГБ свободных (91 %). Удалены
поимённо `0a41c0059a4f`, `86c3469c85b7` и `367cd8795bf0` одной командой
`docker rmi`; остались работающий `f7849ac290ca` и цель отката `0438c7887a31`.
Списки образов хоста до и после совпали ровно на этих трёх строках — 42 образа
стало 39, чужого не тронуто. Диск: 68 → 53 ГБ занято, свободно 7,4 → 22 ГБ
(91 % → 71 %). Цель отката проверена `docker image inspect`, стек цел.

Замечание к весу: `f7849ac290ca` весит **2,72 ГБ** против 4,76–4,78 ГБ у
августовских образов. Это первый наш тег, вернувшийся к размеру до подорожания,
и если так пойдёт дальше, запас по диску перестанет съедаться за четыре
выката.

Выпуск двери суперадмина к пересчёту чисел — `ccf7a0c77640` 29.08.2026 (digest
`sha256:e22061ad…6b5c77bb`), копии конфигурации с суффиксом
`.bak-before-ccf7a0c7`, `migrate diff` снова вернул пустую миграцию. Второй
выпуск дня и второй подряд весом **2,72 ГБ** — прежние 4,76 ГБ были не нормой,
а чем-то, что ушло. `cf-next-app` здоров за 57 секунд, потребление **862,8 МиБ
(48 %)**. Три публичных адреса отвечают `200`, в журнале за пять минут ни одной
ошибки, кроме тех двух, что всегда попадают в grep по имени маршрута
`/admin/errors`. Проверено, что образ несёт работу: `analysis/refresh` есть в
контроллере и в реестре поверхностей, `recalibration` — в собранном сервисе.

Шаг удержания выполнен сразу же, с разрешения владельца: `0438c7887a31` удалён
поимённо, остались работающий `ccf7a0c77640` и цель отката `f7849ac290ca` — ровно
два, как требует правило. Списки образов хоста до и после совпали на одной
строке, 40 образов стало 39, чужого не тронуто. Диск 56 → 51 ГБ занято,
свободно 20 → 24 ГБ (75 % → 69 %). Цель отката проверена `docker image
inspect`, стек цел.

Впервые за месяц оба наших тега весят одинаково и мало — по 2,72 ГБ вместо
4,76. Раздел «удержать два образа» писался, когда каждый выпуск съедал по 2,4
ГБ уникальных слоёв; если вес удержится, это перестанет быть еженедельной
заботой. Ещё один выпуск — и можно будет сказать это утвердительно.

Этот выпуск и есть тот ещё один. Выпуск дизайн-системы — `0840cc5f2c6c`
29.08.2026 (digest `sha256:d8be939a…1b5960ca`, id образа `9436d92e`), копии
конфигурации с суффиксом `.bak-before-0840cc5f`, `migrate diff` вернул `0`,
`mastra_*` в базе продукта `0`. Третий выпуск дня и третий подряд весом
**2,72 ГБ**: 4,76 ГБ были не нормой, а чем-то, что ушло. Локальный
`docker images` показывает у этого образа 4,18 ГБ — это учёт buildx вместе с
манифестом аттестации, а не то, что уезжает на хост; сверять вес надо на хосте.
`cf-next-app` здоров за 20 секунд, потребление **959,1 МиБ (53,5 %)** — там же,
где 22.08, 23.08 и 24.08. Четыре публичных адреса отвечают `200`; в журнале за
пять минут две строки `connect() failed` от проверки здоровья в 15:50:54, то
есть до того, как бэкенд занял порт 3000, и больше ничего.

Проверено, что образ несёт работу, и проверено снаружи: кнопка отправки на
`/auth/login` приезжает с классом `cf-pressed-fill`. Нажатое состояние описано в
`DESIGN.md` с самого начала, но у общей кнопки его не было — оно жило только во
фронтендовом двойнике, который этот выпуск удалил вместе с тремя остальными
парами. Раньше на этой странице такого класса не было.

Шаг удержания выполнен сразу же. Разрешение владельца дано вместе с разрешением
на выпуск и названо в нём отдельной строкой — правило «разрешение на выпуск не
покрывает удаление» соблюдено тем, что удаление было названо, а не тем, что его
не было. `f7849ac290ca` удалён поимённо, остались работающий `0840cc5f2c6c` и
цель отката `ccf7a0c77640`. Списки образов хоста до и после совпали на одной
строке, 40 образов стало 39, чужого не тронуто. Диск: 54 → 51 ГБ занято,
свободно 22 → 24 ГБ (72 % → 69 %). Цель отката проверена `docker image
inspect`, стек цел — пять контейнеров.

**Что этот вечер стоит помнить.** Диск общего хоста ушёл с 25 ГБ свободных до
4,4 ГБ (95 %) за четыре выката: каждый наш образ теперь весит 4,74 ГБ, а не
2,72 ГБ, как августовские. Раздел «удержать два образа» — не уборка при случае,
а часть выката, и «после того как новый образ проверен» на практике означает
«в тот же вечер». С разрешения владельца удалены поимённо `030cd035`,
`1506d909`, `e6933ed1` и `48894004`; осталось 17–22 ГБ и ровно два наших тега.

Выпуск уборки — `e7fea25cab30` 30.08.2026 (digest `sha256:81ba77ae…5792b97`,
id образа `ffef95d9`), и он существует ровно затем, чтобы убрать из боевого
контейнера чужие тексты, описанные ниже. Продуктового кода в нём нет: относительно
`ac9e978a582a` изменились `.dockerignore`, два теста и этот runbook. **Схема не
менялась**: `migrate diff` внутри нового образа вернул `0` и «This is an empty
migration». На хосте образ весит **2,76 ГБ** против 4,78 ГБ — 1,95 ГБ оснастки
уехали ровно так, как считалось на бумаге. Внутри образа корпусов и
`second-ruler/.venv` нет, а `measure.cjs` и `embed.py` на месте: правило не
превратилось в «выкинуть каталог целиком». `cf-next-app` здоров за минуту,
потребление **889,5 МиБ (49,6 %)** — ниже прежних замеров. Четыре публичных
адреса отвечают `200`; в журнале две строки `connect() failed` от проверки
здоровья до того, как бэкенд занял порт 3000, и больше ничего.

Проверено, что выпуск не потерял обязательного: `/api/public/source` отдаёт
страницу и архив на 5 233 816 байт — те же байты, что собрал
`make-source-archive.sh`, — и называет коммит `e7fea25cab30`. Это стоило
проверить именно здесь: исправление сужает контекст сборки, а `var/source/`
Git тоже не хранит, и слишком широкое правило унесло бы вместе с оснасткой
исполнение AGPL. Три боевых голоса после смены образа по-прежнему несут
`brand-voice-analyzer/1.1.0` и норму `voice-norm/ru-2026-08-30`.

Шаг удержания выполнен по разрешению владельца, данному отдельной строкой:
`ccf7a0c77640` и `ac9e978a582a` удалены поимённо, 41 образ стал 39, чужого не
тронуто, стек цел — пять контейнеров. На хосте ровно два тега: работающий
`e7fea25cab30` и цель отката `0840cc5f2c6c`, проверенная `docker image inspect`.
Диск 22 ГБ свободно (71 %).

**Выпуск оказался не единственным.** Раздутый вес был признаком, и по нему
нашлись остальные: у тринадцати тегов в реестре сжатый вес совпадал с
`ac9e978a582a` — 1,79 ГБ против 0,73–0,74 ГБ у здоровых. Проверка локальных
копий подтвердила материал внутри: у восьми образов 26.08–28.08 все три
корпуса, у пяти — один, и у всех тринадцати `second-ruler/.venv` вместе с
весами. То есть тексты уезжали в реестр с 26.08.2026, а не один раз.
Все тринадцать удалены поимённо по разрешению владельца; тегированных версий
стало 21, и у каждой оставшейся сжатый вес 0,73–0,74 ГБ. Сверять надо было по
всем страницам API: `per_page=100` без `--paginate` показывал 33 версии из 34 и
один тег прятался за границей страницы.

Проверять вес полезно и вот почему: посчитать сжатый размер тега в реестре можно
без единого `docker pull` — `docker manifest inspect` отдаёт размеры слоёв, и
тридцать три тега проверяются за минуту. Признак сработал задним числом, поэтому
он стал шагом выпуска: см. [«Вес образа»](#вес-образа-проверка-на-то-чего-никто-не-назвал).

Выпуск голоса — `ac9e978a582a` 30.08.2026 (digest `sha256:bdefd8b9…47065623`),
восьмая и девятая волны эпика `content-factory-next-pl1`. **Схема не менялась**:
`migrate diff` против боевой базы вернул `0` и «This is an empty migration» —
всё новое живёт в колонке `metrics`. `cf-next-app` здоров за минуту, потребление
**953,7 МиБ (53,2 %)** — там же, где 29.08. Четыре публичных адреса отвечают, в
журнале за тридцать строк ни одной ошибки. Цель отката — `0840cc5f2c6c`.

**Вес объяснён 30.08.2026, и объяснение оказалось дефектом приватности.** На
хосте образ весит **4,78 ГБ** против 2,72 ГБ у двух предыдущих. Слоёв в обоих
по 14, и все четырнадцать `diffID` на хосте совпадают с локальными — содержимое
то же, а разошёлся ровно один слой, `COPY /app /app`: 2,41 ГБ → 4,47 ГБ. Внутри
него `/app/scripts` вырос с 1 МБ до 1,95 ГБ, и это
`scripts/evidence/voice-eval`: Python-окружение с PyTorch, скачанные веса
`StyleDistance` и `LUAR-MUD` — и **2,1 МБ корпусов с текстами трёх настоящих
людей**, каждый файл с `organizationId` и `avatarId` рядом с текстом.

`.gitignore` держит этот материал вне репозитория и говорит почему: «personal
text: it stays on the machine that measured it», а окружение и веса «never enter
the repository». В `.dockerignore` этого правила не было, а `COPY . /app`
`.gitignore` не читает. Правило добавлено, и его держит
`tests/evidence-material.build-context.test.cjs` — он проверяет и названные
пути, и общее «что игнорирует Git под `scripts/evidence`, того нет в контексте
сборки», с единственным исключением `var/source/`, которое обязано ехать.

Что это значит для уже уехавшего: тексты лежат в слое образа `ac9e978a582a` —
внутри работающего `cf-app`, в трёх тегах на общем хосте и в приватном реестре.
Продукт их не читает и наружу не отдаёт; убрать их можно только пересборкой с
новым `.dockerignore` и перевыкатом, а очистку реестра владелец решает отдельно.

Локальный `docker image inspect` показывал 1,79 ГБ — это сумма сжатых слоёв в
containerd-хранилище, а не то, что займёт диск хоста; сверять вес надо на хосте.
Диск 18 ГБ свободно (78 %).

**Шаг удержания не выполнен.** На хосте три наших тега: `ac9e978a582a`,
`0840cc5f2c6c` и лишний `ccf7a0c77640`. Удаление на общем хосте требует
отдельного разрешения владельца, и разрешение на выпуск его не покрывает —
так написано в этом же разделе, поэтому шаг оставлен владельцу.

**Что этот выпуск НЕ двигает сам по себе.** Три боевых голоса несут
`brand-voice-analyzer/1.0.0` и норму `voice-norm/ru-2026-08-25`; проверено
запросом сразу после переключения. Новый анализатор, свежесть описания и
расширенная норма достаются только тому разбору, который будет сделан заново.
Действующие голоса продолжают описываться прежними числами, пока не нажата
дверь оператора `POST /api/content-intelligence/voice/analysis/refresh?avatar=`
поимённо для каждого. Это не дефект выката, а его устройство: норма
версионируется ровно затем, чтобы уже показанное человеку число не переписывалось
задним числом.

**Дверь нажата владельцем 30.08.2026 в 10:09, проверено чтением базы.** Три
новых разбора несут `brand-voice-analyzer/1.1.0` и норму
`voice-norm/ru-2026-08-30` с десятью измерениями; `postLayout` версии
`post-layout/1.0.0` посчитан и лежит на месте. Все три активные опубликованные
версии голоса ссылаются `measurementId` именно на них, то есть описание, которое
видит человек, объяснено новым разбором, а не прежним. Числа сдвинулись так, как
и должен был сдвинуть переход на сорок свежих постов вместо всей истории: у
владельца эмодзи 6 → 3 на тысячу знаков, канцелярит 12,4 % → 6,8 % при корпусе
108 → 40. Старые строки остались на месте — новая версия не переписала ни одного
уже показанного числа.

Шестой выпуск — `5affd674a3fd` 28.08.2026 (digest
`sha256:e552163e…c2ecfa14`, id образа `abb0c53c`), копии конфигурации с
суффиксом `.bak-before-5affd674`, `cf-next-app` здоров за 45 секунд, все четыре
публичных адреса отвечают `200`. Он несёт шестую волну эпика
`content-factory-next-pl1`: две доли ошибок вместо одного процента похожести,
шестнадцать тем на стенде и таблицу правок автора.

**Впервые предпросмотр против боевой базы оказался чистым.** `migrate diff`
вернул ровно семь наших операторов и ни одного `DROP` — разделение runtime-ролей
21.08 вынесло `mastra_*` в отдельную базу, и та причина, по которой этот раздел
трижды писал «валидатор отказал», исчезла вместе с ними. Страж прошёл против
настоящего расхождения, а не только против стенда; таблиц в базе продукта стало
71 → 72, `mastra_*` `0` → `0`, повторный `migrate diff` печатает
`This is an empty migration.`

Применять надо **от owner-роли**, а не от runtime: права раздаются через
`ALTER DEFAULT PRIVILEGES FOR ROLE <owner>`, и таблица, созданная кем-то другим,
осталась бы приложению не видна. Проверять после применения одним запросом к
`information_schema.role_table_grants` — у `*_runtime` должно быть ровно
`SELECT, INSERT, UPDATE, DELETE`.

Предпросмотр запускается не с рабочей машины: у боевого Postgres нет host-порта.
Контейнер из **нового** образа поднимается в сети стека
(`content-factory-next_internal`) с `--env-file app.env`, и `prisma migrate diff`
идёт оттуда. Одна ловушка: `docker --env-file` не снимает кавычки, поэтому
`DATABASE_URL` приезжает внутрь вместе с ними и Prisma отвечает `P1013 — scheme
is not recognized`. Кавычки снимаются в скрипте, который монтируется внутрь
файлом: цепочка `ssh → sh → docker → sh` съедает любое экранирование.

Диск на этот раз не был препятствием: 17 ГБ свободных до выката, 21 ГБ после
удержания двух тегов. Поимённо удалены `d04368adc7f9` и `a5c9570f36b0`; работает
`5affd674a3fd`, цель отката — `a5e0635c27d6`, и её наличие проверено
`docker image inspect`.

Седьмой выпуск — `70ccf7492332`, в тот же день 28.08.2026 (digest
`sha256:af5a55ae…d8d23623`), копии конфигурации `.bak-before-70ccf749`,
`cf-next-app` здоров за 45 секунд, четыре публичных адреса `200`. Схема не
менялась. Он открывает бесплатный вход к мерке похожести: кнопка
«Пересчитать мерку» на паспорте голоса, разбор без модели и перестановка
штампа разбора одним действием.

Проверять новый маршрут стоит по имени из контракта, а не по памяти:
`VOICE_API_BASE` это `/content-intelligence/**voice**`, а не `/brand-voice`,
хотя файлы, экраны и половина названий в коде говорят `brand-voice`. Запрос по
угаданному пути отвечает `404`, и это выглядит как незарегистрированный
маршрут. Правильная проверка без сессии — `403` на новом пути и `404` на
заведомо несуществующем:

```bash
curl -o /dev/null -w '%{http_code}\n' -X POST \
  https://factory.aidevteam.ru/api/content-intelligence/voice/analysis/refresh  # 403
curl -o /dev/null -w '%{http_code}\n' -X POST \
  https://factory.aidevteam.ru/api/content-intelligence/voice/analysis/nonesuch # 404
```

Тег образа берётся из `git rev-parse --short=12 HEAD`, а не с глаза по выводу
`git log --oneline`: тот печатает восемь знаков, и дописанные к ним четыре
оказались чужими. Образ от неверного тега не портится — содержимое собирается
из архива по `HEAD`, — но тег на хосте перестаёт называть коммит, из которого
собран. Здесь это исправлено переименованием до публикации.

Схема применялась трижды и по-разному, что и показывает, где проходит граница
валидатора:

- **аватары** (`BrandPersonaKind`, `name`, `isDefault`, снятие `@unique` с
  `organizationId`) — валидатор отказал: `DROP INDEX` по нашей таблице он
  считает деструктивным и требует отдельного плана. План был — решение
  владельца, названное вслух; четыре оператора применены одной транзакцией
  после резервной копии `20260826T180521Z-pre-avatars`;
- **корпус по аватарам** (`BrandVoiceSample.avatarId`, дедуп на
  `[organizationId, avatarId, contentHash]`) — снова `DROP INDEX`, снова руками,
  та же копия. Таблица была пуста: 0 образцов, 0 профилей;
- **разбор по аватарам** (`BrandVoiceMeasurement.avatarId`) — `DROP` нет,
  прошло штатным путём через `validate-prisma-migration-sql.cjs` с
  `--allow-table BrandVoiceMeasurement`.

Каждый раз `mastra_*` до и после — `0`, и после третьего применения
`migrate diff` вернул `0`.

**Резервная копия снимается без метки в имени.** `CF_BACKUP_ID` проверяется
регуляркой `^[0-9]{8}T[0-9]{6}Z$`, поэтому `…Z-pre-avatars` отвергается ещё до
дампа — обёртка при этом успевает остановить и вернуть `cf-app` и
`cf-temporal`, то есть простой уже случился, а копии нет. Снимать без метки и
переименовывать каталог после.

Заодно исправлено расхождение, о котором предупреждает абзац про `428b7da3`:
`CONTENT_FACTORY_RELEASE` в `app.env` стоял на `110d2d11`, то есть отставал от
работавшего `5935909250f4` на один выпуск. Проверять эту строку стоит **до**
переключения, а не после: она попадает в отчёты об ошибках, и пока она врёт,
ошибка приписывается не тому коду.

Что этот выпуск дал проверить бесплатно: **потолок тела проверяется до
проверки прав**, потому что он живёт в middleware перед парсером, а не в
guard. Значит его можно проверить на боевой без всякой сессии и не записав ни
байта — тело даже не разбирается:

```bash
curl -s -w '\n%{http_code}\n' -X POST \
  'https://factory.aidevteam.ru/api/content-intelligence/voice/samples?retry=1' \
  -H 'content-type: application/json' --data-binary @oversize.json
# {"code":"VOICE_PAYLOAD_TOO_LARGE", ...}
# 413
```

Query-строка здесь не украшение: именно она и была дырой, которую закрыл этот
выпуск. Маршрут без неё обязан отвечать так же.

Что показал выпуск `5935909250f4`: **`tsc --noEmit` не ходит туда, куда не
ведёт ни один импорт**. Разборщики `.docx` и `.pdf` не были достижимы из графа сборки
бэкенда, поэтому их рабочие процессы не компилировались в `dist` вовсе — в
образе разбор искал бы `.ts`-исходник, которого там нет, и ни один зелёный
прогон об этом не сказал бы. Проверять стоит не только «типы сходятся», но и
«файл вообще попал в сборку»: `docker run --rm --entrypoint sh <образ> -c 'find
/app -name "*.worker.entry.js" -not -path "*/node_modules/*"'` занимает
секунду.

Что предыдущий выпуск показал про порядок: **полный Jest не проверяет типы**. Сборка
образа упала на шести `TS2339` там, где 161 набор тестов был зелёным — тесты
грузят TypeScript через стриппер и до `tsc` дело не доходит. Перед сборкой
образа стоит прогнать `node_modules/.bin/tsc -p apps/backend/tsconfig.build.json
--noEmit`: это полторы минуты против пятнадцати, потраченных на сборку, которая
всё равно упадёт.

Раздел «Применение Prisma-схемы» впервые прогонялся на боевой базе 20.08.2026,
и только шаги 1–5. `migrate diff` вернул статус 2, но весь его вывод — 105
строк — оказался дрейфом `mastra_*`: ни одного оператора по нашим таблицам.
Новая таблица выпуска уже существовала в базе с предыдущего развёртывания,
поэтому отбор и применение (шаги 6–8) не выполнялись и схема не менялась;
число таблиц `mastra_*` осталось 29. Резервная копия шага 4 снята
(`20260820T110327Z`). **Шаги 6–8 на боевой базе по-прежнему не исполнялись.**

Выпуск 21.08.2026 прошёл этот раздел до шага 3 и на нём закончился: статус `0`,
вывод — одна строка `-- This is an empty migration.`, применять нечего. Копию
шага 4 порядок в этом случае не требует, и она не снималась.

Статус 2 перестал быть обычным чтением — но только на этом инстансе и только
после 21.08.2026. Дрейф `mastra_*` печатался, пока стороны расходились: схема
описывала восемь моделей, а база несла 29 таблиц. Теперь моделей в схеме нет
(`grep -c '^model mastra_'` внутри образа даёт 0 при 67 моделях всего), и
таблиц `mastra_*` в базе продукта тоже нет — своё хранилище Mastra уехало в
`contentfactory_mastra`. Обе стороны говорят одно и то же, поэтому дрейфу
неоткуда взяться. Читать это надо так: на инстансе, прошедшем переход, статус 2
теперь означает настоящую работу, и разбираться с ним нужно, а не списывать на
Mastra. На инстансе, который перехода не проходил, верен прежний абзац.

**Пятый выпуск раздела — `ac2c7119a887` 24.08.2026 (digest
`sha256:724787c5…55cc1a19`), и он первый, который действительно изменил схему
боевой базы.** Одна колонка `ProjectBrandProfileVersion.measurementId`, индекс
к ней и внешний ключ. `migrate diff` вернул **статус 2 и ровно три оператора,
ни строки постороннего**: таблиц `mastra_*` на этом инстансе ноль, поэтому
привычного шума не было вовсе, и отбор шага 6 совпал с diff дословно. Валидатор
пропустил их с `--allow-table ProjectBrandProfileVersion`, `psql` применил одной
транзакцией, повторный `migrate diff` после этого вернул `0`. Так шаги 6–8
исполнились на боевой базе впервые за всё время. `cf-next-app` здоров за 20
секунд, ноль перезапусков, **907,6 МиБ (50,7%)** — ниже прежних замеров.

Переноса данных в нём нет, и это решение, а не упущение: валидатор отклоняет
`UPDATE` как изменение данных, а переносить нечего — прежний указатель жил на
разборе и при второй активации переписывался на месте, так что значение, ради
которого стоило бы затевать перенос, было утрачено ещё до выпуска. Старая
колонка остаётся читаемой, и версии, активированные до этого выпуска, находят
свой разбор через неё. На этом инстансе цена решения оказалась нулевой:
`ProjectBrandProfileVersion` и `BrandVoiceMeasurement` на боевой базе пусты,
разделом «Голос» там ещё никто не пользовался. Откат образа безопасен в обе
стороны: колонка необязательная, старый код её не знает и не трогает.

**Отступление от шага 4, сделанное сознательно.** `postgres-backup.sh`
отказывается работать без `CF_BACKUP_QUIESCED=1`, а этот guard ставит обёртка,
которая ради общей точки по четырём базам останавливает `cf-app`, `cf-temporal`
и `cf-listmonk` — то есть создаёт окно недоступности. Ради трёх добавляющих
операторов в одной транзакции это несоразмерно, и копия снята иначе: `pg_dump
--format=custom` базы продукта плюс `pg_dumpall --globals-only`, без остановки
чего-либо, в
`/var/backups/content-factory-next/postgres/20260824T074211Z-pre-vme18-product-only`
с `checksums.sha256`. Копия проверена на читаемость тем же `pg_restore`, что и
делал дамп (17.9): 671 запись в оглавлении, обе затронутые таблицы на месте.
Важная мелочь: `pg_restore` из `postgres:16-alpine` этот дамп не читает
(`unsupported version (1.16) in file header`) — проверять копию надо
инструментом той же версии, что её сняла, иначе «проверка» доказывает только
несовпадение версий. Годится это отступление ровно для additive-DDL: там, где
diff трогает данные или несколько баз сразу, нужен полный артефакт с общей
точкой.

**Шестой выпуск раздела — `fa9867e53198` 24.08.2026 (digest
`sha256:9639b74d…eac57c02`), первый после сквозного прогона на стенде.** Схему
он не трогает: `migrate diff` внутри нового образа сразу вернул `0`, поэтому
шаги 6–8 не запускались вовсе, а откат остаётся одной строкой `CF_IMAGE`.
Содержание — семь находок прогона (`vme.21.1`–`.4`, `.7`, `.8` и цепочка
`vme.21.6`): числа разбора теперь сохраняются до вызова модели, экран разбора не
спорит с собственным отказом, отложенная часть корпуса названа, пятая строка
голоса и полная строка аудитории доходят до паспорта, и бриф оставляет за собой
материал, из-за отсутствия которого библиотека не могла наполниться ни в одном
рабочем пространстве. `cf-next-app` здоров за 45 секунд, ноль перезапусков,
**970,9 МиБ (54,2%)**. Страница исходников отдаёт этот же коммит и sha256
`7b87ac89…425fa643`.

**Седьмой выпуск — `48894004b847` 24.08.2026 (digest
`sha256:a89e3cd4…590526dd`), первый, прошедший через настоящую модель.** Владелец
выдал стенду тот же ключ, что работает на боевой (OpenRouter,
`openai/gpt-5.6-luna`), агентный слепок впервые отработал на живом корпусе — и
вернул одно поле голоса из пяти. Причина оказалась в нумерации ссылок между
двумя шагами конвейера: 32 из 37 наблюдений модель называла именами, которых в
системе нет. Вместе с этим выпуском едут ещё три находки того же прогона
(`vme.21.9`–`.12`). Схема снова не тронута, `migrate diff` вернул `0` из нового
образа. `cf-next-app` здоров за 57 секунд, ноль перезапусков, **850,1 МиБ
(47,4%)**. Шаг удержания отработал второй раз: на хосте `48894004b847` и
`fa9867e53198`, 25 ГБ свободно, чужого не тронуто.

**Восьмой выпуск — `a5c9570f36b0` 24.08.2026 (digest
`sha256:abb83f82…b3795ca5`).** Открыт вход, на который карточка корпуса
указывала с самого начала: выгрузка Telegram Desktop (`result.json`) наконец
доходит до `parseTelegramExport`, который был написан и никем не вызывался.
Вместе с ним — `truncateChars`: обрезка заголовка по 80 знакам разрывала эмодзи
пополам, Postgres отказывался принять половину символа, и один значок ронял
загрузку целого канала. Схема не тронута, `migrate diff` `0`. `cf-next-app`
здоров за минуту, ноль перезапусков, **894,5 МиБ (49,9%)**. Удержание отработало
третий раз: `a5c9570f36b0` и `48894004b847`, 25 ГБ свободно.

**Первый выпуск из опубликованного дерева — `a74aaa76f99b` 01.09.2026 (digest
`sha256:34b8eebc…8e1e876f`, id образа `d1324e8d`).** Тег впервые называет коммит
**публичного** репозитория, а не приватного: порядок 31.08.2026 переносит дерево
в клон, собирает там и связывает квитанцию трейлером `Source-Commit`
(`4c3cff0b8648`). Проверено на выходе: `/api/public/source` называет
`a74aaa76f99b` и отдаёт архив с sha256 `8ff66a9d…6200f76e` — те же байты, что
напечатал `make-source-archive.sh`. CI публичного репозитория подписал те же
байты независимо: четыре задания зелёные, включая «The suite, one year on».

Выпуск догоняет боевую до `main` после недельного отставания в 31 коммит, из
которых продуктовый код трогает **один**, и только комментарий — формулировку
оферты AGPL в `source.controller.ts`. Остальное — стражи, тесты, скрипты
выпуска, переезд в публичный репозиторий и документация. **Схема не менялась**:
между `e7fea25cab30` и этим коммитом в `prisma/` нет ни одного изменённого
файла, а предыдущий выпуск уже возвращал `0`.

Квитанция снята локально под Node 22.23.2 на чистом дереве: **227 наборов Jest /
3118 тестов**, `node --test` 93 pass 0 fail, python 29 OK. Вес в реестре 0,74 ГБ
против 0,74 ГБ у предыдущего — разница 0 % при допуске 25 %; на хосте 2,72 ГБ.
`cf-next-app` здоров за 49 секунд, потребление **944,4 МиБ (52,7 %)**, после
пересоздания — **826,3 МиБ (46,1 %)**. Три публичных адреса отвечают `200`, в
журнале за 120 строк ни одной ошибки.

Пересоздание понадобилось из-за находки, ради которой этот абзац и написан:
`CONTENT_FACTORY_RELEASE` в `app.env` стоял на `0840cc5f2c6c` при работавшем
`e7fea25cab30`, то есть **отставал на два выпуска** — ровно та ошибка, что
описана выше про 26.08. Сборщик ошибок всё это время приписывал события не тому
коду. Значение приведено к `a74aaa76f99b`, копия прежнего — `app.env.bak-before-a74aaa76`,
прежний `.env` — `.env.bak-20260901`.

Вместе с выпуском на хост доставлен исправленный
`scripts/operations/postgres-backup.sh` (`ec6885a6`): прежняя копия удаляла
артефакт, который сам же и записала, когда вызывающий пришпиливал
`CF_BACKUP_ID`. На боевой дефект не срабатывал — обёртка `run-postgres-backup.sh`
момент не пришпиливает, проверено чтением, — но копия на хосте отставала.
Прежняя рядом как `postgres-backup.sh.bak-20260901`, права `700` как у соседей.

**Шаг удержания выполнен в тот же час, по отдельному разрешению владельца.**
Разрешение на выпуск его не покрывало, поэтому шаг сначала был оставлен и заведён
задачей `content-factory-next-y7gw`; владелец разрешил отдельной строкой, и
задача закрыта выполнением. `0840cc5f2c6c` удалён поимённо — перед удалением
проверено по `{{.Image}}` каждого контейнера хоста, что на этом id не работает
никто, включая чужие. Списки образов до и после совпали ровно на одной строке,
40 образов стало 39. Остались работающий `a74aaa76f99b` и цель отката
`e7fea25cab30`, чей id `ffef95d9` проверен `docker image inspect` уже после
удаления. Стек цел — пять контейнеров. Диск: 56 → 53 ГБ занято, свободно
20 → 23 ГБ (75 % → 71 %).

**Выпуск `5d9b745ea0d8` 02.09.2026, цель отката `f2452df947e8`.** Догоняет
боевую до `main` после волны прогона 01.09: этап поста как поле, привязка
Telegram, язык пользователя, подписки «Откуда идеи». Схема приложена **до**
переключения образа из одноразового контейнера нового образа — порядок,
который эта ремарка и породила (см. «Применение Prisma-схемы»): боевая
отставала на `User.language`, обе таблицы `ContentLead*`, `Post.editorialStage`
и три колонки `User.telegram*`, а `User.language` читается на пути входа, так
что при обратном порядке сломался бы вход, а не календарь. Копии сняты до
применения: `/srv/content-factory-next/backups/pre-*.dump`. Вместе с выпуском
остановлен рабочий процесс `send_email` v1 на боевом Temporal: он ждал
`condition()` без предела, вызывающие переведены на `send_email_v2`, очередь
была пуста.

**Разрешение владельца на этот выпуск дано устно в той же сессии и покрывало
все четыре действия поимённо: выкладку, применение схемы к боевой базе,
остановку `send_email` v1 и `push` в `origin/main`.** Записано здесь
02.09.2026 задним числом — в тот день запись не была сделана ни здесь, ни в
handoff, ни в Beads, и аудит того же дня нашёл её отсутствие
(`content-factory-next-fkft`). Правило, ради которого эта строка стоит:
разрешение, которого нет в runbook, следующий читатель считает
несуществующим, и он прав — устного слова через неделю не найдёт никто.
Запрет по DNS в тот день соблюдён, ничего не менялось.

**Выпуск `6f98b58b0765` 03.09.2026, цель отката `5d9b745ea0d8`** (digest
`sha256:e963a74c…2ebd1aa6`, id образа `1ebc84e7`). Двенадцать коммитов волны
02.09: карточка поста в календаре, письма продукта в обеих темах, путь
«найдено поиском» до человека, обучение как проводник по своему контуру, плюс
находки аудита 01–02.09.

**Разрешение владельца дано одной строкой — «Push, Merge, Deploy» — и покрывает
push в `origin/main`, публикацию в открытый репозиторий и выкладку.** Уборку
образов на хосте оно не покрывает: это отдельное действие на общем сервере, и
оно ждёт отдельного слова (см. «После переключения: удержать на хосте только
два образа»). Слияния как шага не было — работа велась на `main`, ветки под
слияние нет; «Merge» в этой строке — публикация дерева в открытый репозиторий
(`6f98b58`), из которого и собран образ.

**Схема не менялась.** `schema.prisma` между `79127f23` и `8a8837f6` не тронут,
а `migrate diff` из одноразового контейнера **нового** образа вернул `-- This is
an empty migration.` — то есть боевая база уже совпадает со схемой.

Ловушка, на которой этот шаг сначала тихо соврал: `--env-file` у Docker **не
снимает кавычки**, поэтому `$DATABASE_URL` приезжает внутрь контейнера вместе с
`"`, и Prisma отвечает `P1013 database string is invalid`. При перенаправлении
вывода в файл это выглядит как пустой diff — то есть ровно как «изменений нет».
Кавычки надо снимать внутри контейнера, а к результату diff относиться как к
результату только вместе с кодом возврата.

Найдено попутно: `CONTENT_FACTORY_RELEASE` в `app.env` стоял на `a74aaa76f99b`
при работавшем `5d9b745ea0d8` — снова отставание на выпуск, та же ошибка, что
описана выше про 01.09 и 26.08. Сборщик ошибок весь этот день приписывал события
не тому коду. Значение приведено к `6f98b58b0765`; копии прежних файлов —
`.env.bak-before-6f98b58b0765` и `app.env.bak-before-6f98b58b0765`.

Квитанция снята локально под Node 22.23.2 на чистом дереве: **258 наборов Jest /
3384 теста**, `node --test` 113 pass 0 fail, python 29 OK. Вес в реестре 0,74 ГБ
против 0,74 ГБ у предыдущего — разница 0 % при допуске 25 %. `cf-next-app`
здоров за минуту, ноль перезапусков, потребление **869,8 МиБ (48,5 %)**. Три
публичных адреса отвечают `200`, `/api/public/source` называет `6f98b58b0765`,
в журнале за 120 строк ни одной ошибки. Новые адреса на месте: `/onboarding` и
`/content?tab=brief` отвечают `307` (перенаправление на вход), а
`/api/onboarding/progress` — `403`, то есть маршрут есть и закрыт стражем.

**Выпуск `a63227c58446` 03.09.2026, цель отката `6f98b58b0765`.** Роли
(`saas.2.1`): подключение канала под администратора, `AiUsageRecord.userId`,
роль `EDITOR`; с ним две починки изоляции арендаторов (`editTag`,
`getMediaById`) и скрипты переключения и удержания. **Схема менялась** —
колонка, индекс, внешний ключ и значение перечисления — и применена **до**
переключения образа по разделу «Применение Prisma-схемы»; подробная запись с
двумя ловушками того дня стоит там же, под «Добавление значения в
существующее перечисление». Копия базы до применения:
`/var/backups/content-factory-next/postgres/20260903T095548Z-pre-saas21-product-only`.
Разрешение владельца на четыре действия поимённо записано в том же разделе.

Квитанция снята локально под Node 22.23.2 на чистом дереве: **263 набора,
3461 тест**, `node --test` 113 pass 0 fail, python 29 OK, `tsc --noEmit` 0 на
трёх приложениях. `cf-next-app` здоров за 31 секунду, ноль перезапусков,
**993 МиБ (55,4 %)**.

**Чего в этой записи нет, потому что выпускавшая сессия этого не записала:**
digest и id образа, вес в реестре против предыдущего, ответы трёх публичных
адресов и `/api/public/source`. Шаг удержания после этого выпуска выполнен, но
тоже не записан: аудит 03.09.2026 прогнал `retain-host-artifacts.sh --dry-run`
и застал хост уже в целевом состоянии — работает `a63227c58446`, цель отката
`6f98b58b0765` на месте (`docker image inspect` по digest `1ebc84e7…`),
`5d9b745ea0d8` удалён, по три копии конфигурации каждого вида, диск 53 ГБ
занято, 23 ГБ свободно (71 %), `cf-next-app` здоров. Удалять было нечего.

**Выпуск `a4f1863f9010` 03.09.2026, цель отката `a63227c58446`** (digest
`sha256:0b470d8a…088750d9`, id образа `a3ff3da2`). Правки аудита 03.09
(`content-factory-next-w4ij`, приватный коммит `48b77f55`): удаление,
выключение и включение канала под администратора, письмо отклонённому
агентству, комментарий только к своему посту, фрагмент из поиска не
предзаполняет утверждение факта, стражи на каждую починку.

**Разрешение владельца дано двумя строками в той же сессии: «Даю тебе все
разрешения, сделай все сразу» — на коммит, `push` в `origin/main`, удержание на
хосте и два отложенных решения по §9.5 (карта раздела §10), — и «Ну давай
проведем выпуск, чтобы у нас ничего не потерялось» — на публикацию дерева и
образа и переключение хоста.** Записано здесь в тот же час.

**Схема не менялась**: `schema.prisma` между `a63227c58446` и этим коммитом не
тронут, `migrate diff` из одноразового контейнера нового образа против боевой
базы вернул `0` и «This is an empty migration». Квитанция снята локально под
Node 22.23.2 на чистом дереве: **266 наборов, 3483 теста**, `node --test` 113
pass 0 fail, python 29 OK. Вес в реестре 0,74 ГБ против 0,74 ГБ — разница 0 %
при допуске 25 %. Образ на хосте сверен по digest до переключения;
`switch-host-image.sh` записал `CF_IMAGE` и `CONTENT_FACTORY_RELEASE` из
одного значения, контейнер подтвердил `a4f1863f9010`. `cf-next-app` здоров за
минуту, ноль перезапусков, **985,2 МиБ (55,0 %)**. Три публичных адреса
отвечают `200`, `/api/public/source` называет `a4f1863f9010`, sha256 архива
`6b38d0a0…877d71d5` совпадает у страницы, у скачанного архива и в
`source.json` контейнера; `/content?tab=brief` отвечает `307`; в журнале за
120 строк ни одной ошибки. Удержание выполнено сразу по постоянному
разрешению: образы `a4f1863f9010` и `a63227c58446`, удалены копии
`.env.bak-5d9b745ea0d8` и `app.env.bak-before-e7fea25c`, диск 53 ГБ занято,
23 ГБ свободно (71 %).

**CI публичного репозитория на этом коммите красный — и был красным на двух
предыдущих выпусках, `6f98b58b0765` и `a63227c58446`, чего никто не записал.**
Два задания из четырёх. Первое, «Docker-capable execution proofs»: проверка
миграции этапа поста искала `UPDATE … COMMIT;`, а `COMMIT;` из
`editorial-stage-schema-apply.sql` убран аудитом 02.09 ради `psql
--single-transaction`; локально проверка пропускается без базы, поэтому три
выпуска подряд её видел только CI. Второе, «The suite, one year on»:
`--setupFiles=<файл сдвига календаря>` в командной строке *заменяет* список из
`jest.config.cjs`, а не дополняет его, поэтому под сдвигом не загружался страж
записи в дерево, добавленный 02.09; зонд стража писал настоящий файл в
`apps/frontend/src`, и три сканера дерева падали на нём посреди прогона.
Локально воспроизведено (`pnpm run test:time-travel 400`, два зонд-файла
остались в дереве). Обе починки — в тестах, не в продукте; следующий выпуск
несёт их, чтобы у работающего коммита CI был зелёным.

**Выпуск `efafe77fe64e` 03.09.2026, цель отката `a4f1863f9010`** (digest
`sha256:3959767c…3dd9ff33`, id образа `b2311c63`; приватный коммит `fe026564`).
Ровно две починки тестов из абзаца выше и записи в runbook и handoff; продукт
не менялся. Разрешение — то же «давай проведём выпуск», выпуск сделан в той
же сессии ради зелёного CI у работающего коммита. Схема не тронута, `migrate
diff` из нового образа `0`. Квитанция: 266 наборов, 3483 теста, `node --test`
113/0, python 29 OK. Вес 0,74 ГБ, разница 0 %. Контейнер подтвердил
`efafe77fe64e`, здоров за минуту, ноль перезапусков, **930,2 МиБ (51,9 %)**.
Три адреса `200`, sha256 архива `8e9a997d…3edd070e` совпадает у страницы,
архива и контейнера, `/content?tab=brief` `307`, в журнале ноль ошибок.
Удержание сразу: образы `efafe77fe64e` и `a4f1863f9010`, `a63227c58446`
удалён, по одной лишней копии `.env.bak*` и `app.env.bak*` снято.
**CI публичного репозитория на этом коммите зелёный, все четыре задания —
первый зелёный «Build» после `5d9b745ea0d8`.**

**Выпуск `5f657ccf294e` 07.09.2026, цель отката `47cd8475c442`** (digest
`sha256:7f144302…6226ba66`; приватный коммит `c0dac822`, эпик
`content-factory-next-k879`). Волна по решениям владельца того же дня.
Проверки там, где текст окончательный: штампы, антикопия и похожесть на голос
считаются на каждой адаптации и черновике входа без модели (`checks.slop`,
`checks.antiCopy`, `checks.voice`); одна строка качества под текстом на сути,
результате адаптации и в окне поста (две бесплатные двери, 800 мс, от 120
знаков), молчит на чистом тексте; каталог запрещённых фраз стоит и в промпте
адаптации. Удалены платная починка предложения (`POST …/text-check/repair`
отвечает 404), мёртвая лента голоса и кнопка «Проверить на штампы». Раздел
«Помощь» с одиннадцатью вопросами последним пунктом меню (`/help`). Опоры
текста в правой колонке заготовки, `BriefReceipt` удалён. Публикация в
Telegram остаётся от имени канала ботом (решение `m2eg.25`).
**Разрешение владельца** — того же дня: «давай сначала доделаем, потом
задеплоим, но разрешение даю тебе сразу». **Схема не менялась**: `migrate
diff` из нового образа — статус 0, «This is an empty migration»; `mastra_*`
0 → 0. Квитанция на `c0dac822`: 403 набора, 5160 тестов, `node --test`
124/0, python 46 OK, `tsc` 0 на трёх приложениях, `pnpm run build` прошёл.
Контейнер подтвердил `5f657ccf294e`, здоров, ноль перезапусков, 998 МиБ
(55,7 %); `/` и `/auth/login` `200`, `/help` `307` без сеанса, `text-check`
`403` без сеанса, журнал чист после старта. Удержание сняло копии
`*-before-7e2b10bf1100`. Публичный коммит `5f657cc` с нормальным сообщением.

**Выпуск `47cd8475c442` 07.09.2026, цель отката `9b538b9a2e25`** (digest
`sha256:bba0110c…c119f9f8`; приватный коммит `d16a4630`). Довесок к волне
прогона: аудит 24 заметок владельца против кода нашёл шесть хвостов, все
закрыты одним потоком (`agent/S8-tails`): «Показать текст» → «Текст целиком»,
заголовок группы в свёрнутой панели каналов стал разделителем с подсказкой,
«⋮» получил область 32×32, с экрана входа убран мёртвый блок черновика
(`BriefReceipt` больше нигде не смонтирован; решением владельца от 07.09.2026
единственное, чего не было в компактной квитанции, — факты и неподтверждённое —
переехало в правую колонку страницы заготовки, а сам компонент удалён), подсказки поводов и фактов называют вкладку
«Новая заготовка», заголовок «На что это опирается» в теле черновика.
Разрешение — постоянное от 07.09. **Схема не менялась**: `migrate diff` из
нового образа — статус 0, `mastra_*` 0 → 0. Квитанция на `d16a4630`: 403
набора, 5154 теста, `node --test` 124/0, python OK, `tsc` 0; «через год»
зелёный. Контейнер подтвердил `47cd8475c442`, здоров, ноль перезапусков,
1007 МиБ (56,2 %); адреса `200`/`307`, правило таблицы в CSS, журнал чист.
Публичный коммит на этот раз с нормальным сообщением (`47cd847`).

**Выпуск `9b538b9a2e25` 07.09.2026, цель отката `7e2b10bf1100`** (digest
`sha256:b431a6bc…82809b70`; приватный коммит `553a74c9`, слияние ветки
`wave/walk-2026-09-07`). Волна по живому прогону владельца (эпик
`content-factory-next-m2eg`, 25 задач, семь потоков Opus 5 в worktree, макеты
`docs/design/desert-lab/pieces/` одобрены до кода): заготовка пишется сразу
после заполнения брифа и открывается сама, вопросы живут на её странице
(дверь `POST /content-intelligence/pieces/:id/answer`); таблица заготовок
впервые рендерится таблицей — Tailwind молча ронял варианты `min-[…]` при
`screens` с `raw` (страж в `design.guard`); карточка канала сохраняется (PUT
слал форму ответа вместо формы DTO — 400 на каждом сохранении); аватар из
`result.json`, разбор потоком `POST …/voice/analysis/stream`, nginx `/api/`
ждёт 300 с; адаптация без поиска в вебе, окно поста без галочек и без ворот
проверки (решение владельца 07.09 отменяет ворота 04.09), внутренний поиск
на `@orama/orama` 3.1.18 и «Свои тексты по теме»; «С чего начать» первым
пунктом меню; панель каналов на одной геометрии.

**Разрешение владельца — постоянное от 07.09 («даю все разрешения, не
останавливайся, больше не спрашивай»)**, подтверждено в тот же день словами
«в целом мне нравится» по макетам и ответами на три вопроса волны.

**Схема не менялась**: `migrate diff` из одноразового контейнера нового образа
против боевой базы — статус 0, «This is an empty migration»; `mastra_*` 0 → 0.
Квитанция на `553a74c9`: **403 набора, 5155 тестов**, `node --test` 124/0
(4 пропуска без Postgres), python 46 OK, `tsc --noEmit` 0 на трёх
приложениях; набор «через год» зелёный; докер-пруфы зелёные (Mastra 29
таблиц, dump/restore). Вес 0,75 ГБ, разница 0 %. Контейнер подтвердил
`9b538b9a2e25`, здоров за полминуты, ноль перезапусков, **1006 МиБ
(56,1 %)**. `/`, `/auth` — `200`; `/content`, `/launches`, `/onboarding` без
сеанса — `307`; `/api/content-intelligence/materials/related` без сеанса —
`403`; в отданном CSS есть `@media (min-width:720px){.table\:block…}`;
`/api/public/source` называет `9b538b9a2e25`; в журнале за 150 строк ни одной
ошибки. Изъян публикации: заголовок публичного коммита `9b538b9` остался
шаблоном «<subject: what changed, in one line>» — force-push в защищённую
ветку запрещён, образ и архив исходников от этого не зависят; следующий
выпуск получит нормальное сообщение. Удержание снято сразу после
переключения. За владельцем: второй заход по странице живого теста.

**Выпуск `7e2b10bf1100` 07.09.2026, цель отката `a6be7f3fbb92`** (digest
`sha256:0078e137…6b3c05ff`; приватный коммит `31794ce2`). Малая волна после
заготовок — четыре задачи `tu3k.6`, `.10`, `.11`, `.12`, три агента Opus в
worktree и корень: значок «настроено» у канала читается из
`GET /integrations/list` (флаг `writingProfileStored`, без новых запросов);
на странице заготовки человек выбирает вид адаптации, когда у площадки их
несколько (новый примитив `ui/segmented.tsx`, на него же переведены две ручные
полосы раздела «Контент»), кнопка «В архив», восемь наборов на поток адаптации
(нашли и закрыли: текст ошибки сервера затирался общей фразой); событие
`search-started` объявлено в контракте, `pieces/core-write.ts` под стражем
потребителей ИИ, поиск по словам видит архив по флагу; дверь списка
интеграций и публичная `GET /public/v1/integrations` читают отдельный
`getIntegrationsForChannelList` с `select` на 15 полей — без `token` и
`refreshToken` (общий `getIntegrationsList` оставлен широким: `intake.service`
читает `deletedAt`, автопостинг отдаёт строку дальше).

**Разрешение владельца — «Да, даю тебе все разрешения, не останавливайся,
больше не спрашивай, просто делай»** в ответ на отчёт, который называл выпуск
малой волны и задачу `tu3k.12`. Записано здесь в тот же час.

**Схема не менялась**: `migrate diff` из одноразового контейнера нового
образа против боевой базы вернул `0` и «This is an empty migration».
Квитанция на `31794ce2`: **397 наборов, 5011 тестов**, `node --test` 124/0,
python OK, `tsc --noEmit` 0 на трёх приложениях; докер-пруфы зелёные; набор
«через год» упал один раз на `public-funnel-runtime-proof` (`status 1` вместо
`0`) — на машине висели брошенные контейнеры прошлых пруфов
(`cf-public-funnel-*` 41 час, `cf-role-object-proof-*` двое суток), после их
снятия повтор того же набора под сдвигом зелёный; публичный CI на `7e2b10b`
зелёный обоими заданиями. Вес 0,74 ГБ, разница 0 %. Контейнер подтвердил
`7e2b10bf1100`, здоров за полминуты, ноль перезапусков, **1007 МиБ
(56,2 %)**. Четыре адреса `200`, `/content/pieces` без сеанса `307`,
`/integrations/list` без сеанса `403`, `/api/public/source` называет
`7e2b10bf1100`, в журнале за 150 строк ни одной ошибки. Удержание снято
сразу: образы `7e2b10bf1100` и `a6be7f3fbb92`. За владельцем: прогон
«Контент → Заготовки» и замер живости.

**Выпуск `a6be7f3fbb92` 07.09.2026, цель отката `cd636483ba0a`** (digest
`sha256:f3901f5a…c503e508`, id образа `f3901f5a`; приватный коммит `4895c8fa`).
Волна «заготовка и адаптации» (эпик `tu3k.9`, план владельца утверждён 06.09):
человек сначала делает нейтральную заготовку — суть одним текстом из его слов
дословно плюс бриф, без площадки и без манеры, — потом решает, во что её
превратить: адаптация под канал со своим текстом. Шесть потоков Opus в
worktree по одному на поток, без рецензента и без платной проверки на стенде
(владелец: «скорость важнее тестов и UX-проверок»). Что изменилось: суть пишет
один вызов роли `draft` под операцией `intake` (`pieces/core-write.ts`: слова
человека дословно, неподтверждённые чужие числа в промпт не попадают, аватар
не участвует, запрещённые обороты из каталога штампов, детерминированный
запасной путь, отчёт проверки на штампы хранится с заготовкой); вход одной
мыслью пишет заготовку один раз до цикла по каналам, канал стал необязательным
(события `piece`, `piece-questions`, `search-started`); интервью до трёх
вопросов за шаг, модель предлагает ответ первой, ответы хранятся дословно,
вопросы под Telegram; пять дверей под `/content-intelligence/pieces`
(список, заготовка, адаптация NDJSON под потолком ИИ, удаление адаптации,
архив; редактор пишет); экран: вкладка «Заготовки» первой — таблица с колонкой
на площадку и клеткой состояния («опубликовано · дата», «запланировано»,
«черновик», «не ушло», «ещё нет» пунктиром, «нет канала», «пока не знаем»),
строка раскрывается на месте, страница заготовки `/content/pieces/[id]`, вход
называется «Новая заготовка»; окно поста на токенах продукта, клетка таблицы
открывает то же окно, что календарь. **Ловушка обучения аватара закрыта тем же
коммитом, что схема**: `recordFromPost` сравнивает текст адаптации, заготовка
без него наблюдения не даёт.

**Разрешение владельца дано в той же сессии одной строкой — «Разрешение на
деплой даю» — в ответ на отчёт, который называл выпуск поимённо: слияние в
`main` и `push`, публикация дерева и образа, применение схемы к боевой базе до
переключения, переключение хоста.** Записано здесь в тот же час.

**Схема менялась один раз**: `piece-adaptation-schema-apply.sql` (шесть
nullable-колонок и один индекс) применён **до** переключения по полному
порядку раздела «Применение Prisma-схемы», без отступлений: предпросмотр
`migrate diff` снят из одноразового контейнера **нового** образа на хосте и
состоял ровно из трёх наших операторов (`DATABASE_URL` для `--env-file` надо
брать из `app.env` **без кавычек** — Docker их не снимает, и Prisma отвечает
`P1013 scheme is not recognized`); валидатор принял три оператора с
`--allow-table ContentPiece --allow-table ContentDerivation`; `psql
--single-transaction` от роли-владельца `contentfactory`; колонки 0 → 6,
индекс 0 → 1, `mastra_*` 0 → 0, строк `ContentPiece`/`ContentDerivation` 2/0
до и после; повторный `migrate diff --exit-code` вернул `0` и «This is an
empty migration». Копия базы до применения:
`/var/backups/content-factory-next/postgres/20260907T041851Z-pre-pieces-product-only`
(`product.dump` 1,3 МБ + `globals.sql`, `SHA256SUMS` сверены, 699 записей в
оглавлении, обе таблицы на месте). Квитанция на `4895c8fa`: **396 наборов,
4973 теста**, `node --test` 124/0, python OK, `tsc --noEmit` 0 на трёх
приложениях; «через год» на 400 дней (396/4973) и докер-пруфы прогнаны
локально до публикации; публичный CI на `a6be7f3` зелёный обоими заданиями
через семь минут. Вес в реестре 0,74 ГБ против 0,75 ГБ, разница 0 %.
Контейнер подтвердил `a6be7f3fbb92`, здоров за полминуты, ноль перезапусков,
**1005 МиБ (56,1 %)**. Четыре адреса `200`, `/content/pieces` без сеанса
`307`, дверь заготовок без сеанса `403`, `/api/public/source` называет
`a6be7f3fbb92`, в журнале за 150 строк ни одной ошибки. Удержание снято
сразу: образы `a6be7f3fbb92` и `cd636483ba0a`, `443bd0a450c8` удалён, по
одной лишней копии `.env.bak*` и `app.env.bak*` снято, диск 58 ГБ занято,
18 ГБ свободно (78 %). За владельцем: прогон «Контент → Заготовки» и замер
живости — один повод через заготовку и напрямую в канал; открыты `tu3k.6`,
`tu3k.10`, `tu3k.11`.

**Выпуск `cd636483ba0a` 06.09.2026, цель отката `443bd0a450c8`** (digest
`sha256:b3c1be8e…9905f6cc`; приватный коммит `db54b552`). Волна «вход одной
мыслью» (`tu3k.1`–`.4`): владелец на живом прогоне назвал восемь полей брифа
«слишком сложно» и велел чинить сразу, «скорость важнее тестов» — четыре
потока Opus, без рецензента и без платной проверки на стенде. Что
изменилось: `POST /content-intelligence/intake` (NDJSON, ≤3 канала) — мысль,
ссылка или чужой пост → один вызов `extract` за утверждениями, до трёх
проверок чисел поиском, один вызов `extract` заполняет бриф, ворота
`evaluateBrief` без изменений, вопросов не больше двух и только про тезис и
факты (позицию, возражение и адресата модель предлагает сама с пометкой
«предположение»), затем генератор на каждый канал с подсказками `intake`
(блок брифа, строки канала между примерами и ограничителями, `provider` в
контекст и голос, антикопия 8 слов с одной повторной попыткой) и черновик
DRAFT с контекстом на каждый канал; карточка канала «Как пишем сюда»
(`GET/PUT/DELETE /integrations/:id/writing-profile`, редактор), умолчания
Telegram из исследований владельца; проверка на ИИ-штампы без модели
(30 правил RU + 15 EN, `POST /content-intelligence/text-quality/slop-check`);
экран: один вход, две двери (календарь «Из мысли» вместо скрытой за
биллингом кнопки генерации; вкладка «Бриф» открывается входом, «Вручную» —
вторая витрина), карточка вопросов, квитанция «Что модель поняла», находки по
кнопке. Попутно починено: LangGraph молча терял необъявленный ключ
состояния, и предложение «Можно добавить» с 05.09 не доходило до экрана.
**Схема менялась один раз**: `integration-writing-profile-schema-apply.sql`
(одна nullable-колонка `Integration.writingProfile`) применён **до**
переключения: валидатор принял оператор с `--allow-table Integration` по
diff со стенда (предпросмотр из нового образа на хосте не снимался — это
отступление ради скорости), `psql --single-transaction`, колонка 0 → 1,
`mastra_*` 0 → 0, интеграций 1 → 1. Копия базы до применения:
`/var/backups/content-factory-next/postgres/20260906T133817Z-pre-writingprofile-product-only`,
1,3 МБ, 714 записей в оглавлении, суммы сверены. Квитанция на `db54b552`:
**392 набора, 4875 тестов**, `node --test` 124/0, python 46 OK, `tsc --noEmit`
0 на трёх приложениях; набор «через год» и докер-пруфы прогнаны локально до
публикации; публичный CI на `cd63648` зелёный обоими заданиями. Контейнер
здоров, ноль перезапусков, **999 МиБ (55,8 %)**. Четыре адреса `200`, три
новые двери отвечают 403 без сеанса. Удержание снято сразу. Тем же днём
владелец разрешил `SOURCE_DIRECT_FETCH=true` на боевом (`tu3k.5`): строка в
`app.env`, перезапуск `cf-app`, без пересборки — сервер читает ссылки,
вставленные во вход, и ленты идей. За владельцем: прогон со стадии D на новом
входе; открыты `tu3k.6`–`.8`.

**Выпуск `443bd0a450c8` 05.09.2026, цель отката `da34f1a9e832`** (digest
`sha256:7dabe428…f1b8e53`; приватный коммит `da056915`). Волна «поиск в
черновик» по решению владельца 05.09 (`2ua.1` → эпик `ec48`): «можно
разрешить брать непроверенные находки… не по метке „не проверено“, а „взято из
поиска“… ограничивать я бы никак не стал». Четыре потока Opus в worktree,
рецензия чтением (P0 нет; три P1 и четыре P2 закрыты до выпуска: строка
происхождения считала находки подтверждениями, перевод строки в выдержке мог
подделать границу блока промпта, однострочная выдержка со ссылкой терялась,
записка вела на витрину, где находки нет, дедупликация возвращала отвергнутое,
запрет доменов оператора не касался находок), повторная платная проверка на
стенде (`docs/product/material-quality-check-2026-09-05-second-pass.md`: **5 из
7 текстов опираются на материал против 0 из 5** в первом проходе; найдена и
закрыта потеря половины поиска при сроке ожидания второго запроса, `ec48.3`) и
прогон боевого `da34f1a9e832` прогонщиком вместо владельца (`fn33.145`: роли
разграничены верно; без единого канала окно поста не открывалось никому —
`fn33.148`, теперь календарь объясняет, что подключить; экран «Агент» честно
говорит, что ИИ не подключён — `fn33.153`; язык фильтра этапов — `fn33.146`;
десять P3 записаны). Что изменилось: строитель контекста пускает свежие
находки поиска как `provenance: SEARCH` (`inclusionReason =
SEARCH_UNCONFIRMED`), в промпте они помечены `EVIDENCE FROM WEB SEARCH, NOT
CONFIRMED BY A PERSON` одной строкой каждая, правило «числа, даты и нормы —
только из блока и со ссылкой»; генератор сам ищет в вебе, когда человек не дал
материала (один поиск на генерацию, находки сохраняются как доказательства с
переиспользованием по адресу); запрос на языке темы всегда, страна по языку;
выдержки очищены от навигации и подвалов, AMP-копии схлопнуты, только https;
окно поста, витрина и панель поиска показывают «Взято из поиска». **Схема не
менялась**, шага данных нет, откат — переключение образа. Квитанция на
`da056915`: **379 наборов, 4607 тестов**, `node --test` 124/0, python 46 OK,
`tsc --noEmit` 0 на бэкенде и фронтенде; «через год» 400 дней зелёный;
докер-пруфы локально зелёные до публикации дерева; публичный CI на `443bd0a`
зелёный обоими заданиями. Контейнер здоров, ноль перезапусков, **968 МиБ
(54,0 %)**. Четыре адреса `200`. Удержание снято сразу после переключения. За
владельцем: продлить ключ GPG общего бэкапа до 16.09.2026 (см.
`postgres-backup.md`), нажать «Подключить Telegram» на `/admin/users`,
вопрос `fn33.159` (нужен ли черновик без канала), тарифы `or3.9`.

**Выпуск `da34f1a9e832` 05.09.2026, цель отката `035029af3c18`** (digest
`sha256:99a112d2…c836d39`; приватный коммит `9e4d7474`). Волна «решения
владельца 05.09» (24 задачи закрыто: `fn33.28.19`, `.28.19.1`, `fn33.90`,
`.90.1`, `.90.3`–`.90.12`, `odb8.4`, `uvh8`, `2ua`, `fn33.130`, `.131`, `.133`,
`.135`–`.137`, `.139`): владелец ответил на девять вопросов и уехал со словами
«даю все разрешения — делай»; разрешение покрывает `push`, публикацию дерева и
образа, применение схемы к боевой базе, переключение хоста и платную проверку
на стенде. Семь потоков Opus в worktree, рецензия чтением (P0 нет, три P1
закрыты до выпуска: помощник `/copilot/chat` и весь раздел медиа без роли,
выученные правила не доезжали до промпта), прогонщик ролей на стенде (40
проб дверей совпали с матрицей; **`DELETE /integrations` с пустым телом
помечал удалёнными все посты области** — `fn33.90.3`, DTO + проверка канала +
отказ репозитория; восемь протечек экрана Пользователя закрыты). Что
изменилось: аватар учится на правках — существенные пары «было/стало» (≤200 на
аватаре), один платный вызов `extract` на пачку из 30 самых старых, 1–3
правила, до 10 в новой колонке `ProjectBrandProfile.learnedRules`, правила
идут в промпт генерации как наблюдения, промпт обучения огорожен; роли:
Пользователь смотрит, Редактор пишет (посты, метки, «Контент», наборы,
подписи, автопост, помощник, медиа), Администратор владеет (вебхуки, каналы и
все их настройки) — `Sections.EDITOR`, 130 дверей в матрице, свой текст
отказа редактору в 16 локалях, экран читает роль из сеанса до отрисовки; поиск
по словам в архиве и на витрине фактов; `docs/product/tariff-levers.md` (31
рычаг, 13 вопросов: **без `STRIPE_PUBLISHABLE_KEY` ни один тарифный предел не
действует**); платная проверка материала `2ua` (0 из 5 тем опирались на веб —
непроверенный поиск в черновик не идёт по спецификации памяти; починена
честность промпта при пустом материале и окно поста называет непроверенные
фрагменты со ссылкой на «Откуда факты», лишний английский хвост только при
ссылке); панель поиска: сводка на языке читателя, http отказан на экране с
причиной, 503 с кодом вместо 500, даты. **Схема менялась один раз**:
`brand-voice-learned-rules-schema-apply.sql` (одна nullable-колонка) применён
**до** переключения по разделу «Применение Prisma-схемы»: предпросмотр из
нового образа содержал ровно этот оператор, валидатор принял его с
`--allow-table ProjectBrandProfile`, `psql --single-transaction`, колонка
0 → 1, повторный diff пуст, `mastra_*` 0 → 0, аватаров 4 → 4. Копия базы до
применения (то же отступление, что 24.08–05.09):
`/var/backups/content-factory-next/postgres/20260905T124600Z-pre-learnedrules-product-only`,
1,3 МБ, 714 записей в оглавлении, суммы сверены. Шага данных нет. Квитанция на
`9e4d7474`: **374 набора, 4542 теста**, `node --test` 117/0, python OK,
`tsc --noEmit` 0 на бэкенде и фронтенде; докер-пруфы и набор «через год»
прогнаны локально до публикации дерева; публичный CI на `da34f1a` зелёный
обоими заданиями. Контейнер подтвердил `da34f1a9e832` (маркер прочитан из
контейнера), здоров, ноль перезапусков, **1017 МиБ (56,8 %)**. Четыре адреса
`200`, новые двери отвечают 403 без сеанса. Удержание сразу: образы
`da34f1a9e832` и `035029af3c18`, по одной копии `.env.bak*` и `app.env.bak*`
снято. Прогон на боевом сеансом владельца — за владельцем; ему же вопрос
`2ua.1` (пускать ли непроверенный поиск в черновик с пометкой); открыты
`fn33.132`, `.134`, `.138`, `.140`–`.144`, `fn33.90.2`, `.90.13`, `or3.9.1`,
`odb8.4.1`, `fn33.28.19.2`.

**Выпуск `035029af3c18` 05.09.2026, цель отката `dcb6eae72608`** (digest
`sha256:1a3f14f2…32c5997`; приватный коммит `19444b15`). Малая волна по
находкам прогонщика после «зачистки» (`fn33.119`–`.129` без `.123`, десять
задач закрыто): два потока Opus. Родные названия языков без чужой
капитализации; выбор языка в шапке — кнопка с клавиатурой, плитки языков тоже
кнопки; одно слово «ИИ» в русском; заголовок вкладки следует языку профиля без
перезагрузки (`Metadata.other` + клиентский спутник); способ входа словами;
область без имени названа по языку регистрации (`workspace_default_name`,
существующие строки `Workspace` не переименованы — показ подменяет); счётчик
страниц списка аккаунтов учитывает поиск (поле `matching` в ответе
`/admin/users`); «Проверить сейчас» выключена вместе с проверкой лент;
отписка через окно продукта; «Каналы», «Выше», «Ниже» в окне поста. Схема не
менялась: предпросмотр из нового образа пуст. Квитанция на `19444b15`: **361
набор, 4336 тестов**, `node --test` 116/0, python OK, `tsc` 0; докер-пруфы
локально зелёные. Вес 0,75 ГБ, разница 0 %. Контейнер подтвердил
`035029af3c18`, здоров, ноль перезапусков, **1007 МиБ (56,2 %)**. Четыре адреса
`200`. Удержание сразу: образы `035029af3c18` и `dcb6eae72608`, `fc9fa77148f6`
удалён, по одной копии `.env.bak*` и `app.env.bak*` снято, диск 56 ГБ (74 %).
Решение владельца 05.09: области с именем `Workspace` на боевой не переименовывать, показа достаточно.

**Выпуск `dcb6eae72608` 05.09.2026, цель отката `fc9fa77148f6`** (digest
`sha256:dc2de49e…638571c`; приватный коммит `41447f87`). Волна «зачистка»
(32 задачи закрыто: `fn33.32`, `x63z`, `fn33.100`–`.102`, `.105`, `5w6u`,
`saas.2`-часть, `fn33.99`, `.76`, `.28.5`, `.28.18`, `.92`–`.97`, `.113`–`.118`,
`.123`, `nkei`, `ni7x`, `p3gq`, `za05`, `cl19`, `nq7e`, `th1s`, `y5fb`, `4s0l`,
`71m.7`): владелец уехал со словами «даю все разрешения, доделай всё и
задеплой». Двенадцать потоков Opus в worktree, рецензия чтением (P0 нет, один
P1 закрыт до выпуска: карта ролей оператора `AI_ROLE_MODELS` подмешивалась в
конфигурацию области на собственном ключе), прогонщик по одиннадцати экранам
стенда (все шаги волны пройдены, 11 новых P3 записаны в Beads, один P2
`fn33.123` закрыт до выпуска). Что изменилось: удаление аккаунта с
единоличной непустой областью идёт через второе подтверждение с перечнем (постов,
каналов, материалов, участников) и уносит область каскадом; модель ИИ
выбирается по роли вызова с настройкой на организацию и запасным `textModel`,
расход пишет роль; подсчёт администраторов внутри пишущей `Serializable`-
транзакции (гонка двух понижений реально давала ноль администраторов);
идентификаторы приглашений uuid; страж изоляции по методу вызова; потолок
60/мин на двери ИИ (`ai_rate_limited`, 429); помощник в окне поста
поднимается по нажатию, счётчик, ряд каналов и повтор читаются; экраны и
подписи по-русски; скрипты выпуска проверяют тег до `ssh` (**старый
`switch-host-image.sh` выполнял подстановку из тега**) и читают маркер из
контейнера; квитанции промежуточных проверок по хешу входов. **Схема
менялась дважды одним шагом**: `ai-role-models-schema-apply.sql` (две
nullable-колонки) и `organization-cascade-schema-apply.sql` (44 внешних ключа,
88 операторов `DROP/ADD CONSTRAINT`) применены **до** переключения по разделу
«Применение Prisma-схемы» **одним объединённым файлом и одной транзакцией**:
валидатор сверяет весь `migrate diff` с полным списком `--allow-table`, так
что два файла порознь он отвергает — объединять и проверять вместе.
Предпросмотр из нового образа содержал ровно эти 90 операторов и ничего
больше, повторный diff пуст, каскадных ключей 30 → 74, `mastra_*` 0 → 0,
областей 5 → 5. Копия базы до применения (то же отступление, что 24.08, 03.09
и 04.09): `/var/backups/content-factory-next/postgres/20260905T075257Z-pre-cleanup-product-only`,
1,3 МБ, 699 записей в оглавлении. Шага данных нет. Квитанция на `41447f87`:
**355 наборов, 4290 тестов**, `node --test` 116/0, python OK, `tsc --noEmit` 0
на трёх приложениях; докер-пруфы и набор «через год» прогнаны локально до
публикации дерева. Вес 0,75 ГБ, разница 0 %. Контейнер подтвердил
`dcb6eae72608` (маркер прочитан из контейнера), здоров, ноль перезапусков,
**1006 МиБ (56,1 %)**. Четыре адреса `200`, обе новые двери замаплены.
Удержание сразу: образы `dcb6eae72608` и `fc9fa77148f6`, `d782858045fa`
удалён, по одной копии `.env.bak*` и `app.env.bak*` снято, диск 56 ГБ (74 %).
Прогон на боевом сеансом владельца — за владельцем; открытые решения:
`fn33.28.4`, `fn33.90`, `c6k.16`, `3aw`, `or3.9`, вид поиска `odb8.4`,
восемь расхождений по знакам платформ (`platform-mark-display-rules.md`),
предел «20 подписок» как общий, а не тарифный (`ni7x`).

**Выпуск `fc9fa77148f6` 05.09.2026, цель отката `d782858045fa`** (digest
`sha256:77ad2d0f…e83f1b1`; приватный коммит `b27e25cc`). Волна «окно поста»
(`fn33.28.1`–`.17`, 16 задач закрыто): пять потоков Opus в worktree, рецензия
чтением, три прохода прогонщика по стенду. Пост из раздела «Контент»
открывается для планирования явным решением человека — кнопка «Подтверждения
проверены» (`POST /posts/:id/context-review`) записывает, кто и когда, отметка
привязана к снимку и снимается при его подмене; окно поста сведено к ядру и
этапу, панель контекста и лента голоса стали одной строкой происхождения,
исследование ушло из окна, тег/повтор/этап на одном примитиве, стандартная
оболочка; квота ИИ видна у платных кнопок (`GET /settings/ai/allowance`);
помощник не зовётся без ключа; отказы раздела по-русски. **Найден и закрыт
дефект боевого с августа**: любой пост с контекстом сохранялся с 500 из-за
трёх `await import('@contentfactory/…')`, которые `nest build` не
переписывает; теперь статический импорт и страж. Разрешение владельца — «Да
разрешаю, делай» в ответ на список шагов поимённо. **Схема менялась**: две
nullable-колонки `Post.contentContextReviewedAt/ById`, применены **до**
переключения по разделу «Применение Prisma-схемы» — предпросмотр из нового
образа ровно один оператор, валидатор `--allow-table Post`,
`psql --single-transaction`, повторный diff пуст, `mastra_*` 0 → 0 (Mastra в
отдельной базе с 21.08). Копия базы до применения (то же отступление, что
24.08, 03.09 и 04.09, без остановки сервисов):
`/var/backups/content-factory-next/postgres/20260905T050233Z-pre-contextreview-product-only`,
1,3 МБ, 699 записей в оглавлении, `Post` на месте. Шага данных нет: постов на
боевой ноль. Квитанция на `b27e25cc`: **340 наборов, 4125 тестов**,
`node --test` 116/0, python OK, `tsc --noEmit` 0 на трёх приложениях. Вес
0,75 ГБ, разница 0 %. Контейнер подтвердил `fc9fa77148f6`, здоров, ноль
перезапусков, **980 МиБ (54,7 %)**. Четыре адреса `200`, обе новые двери
замаплены. Удержание сразу: образы `fc9fa77148f6` и `d782858045fa`, по одной
копии `.env.bak*` и `app.env.bak*` снято, диск 55 ГБ (74 %). **CI открытого
репозитория на `fc9fa77` красный в двух заданиях, оба — тесты, не продукт**:
докер-пруф `post.content-context` держит рукописную таблицу `Post` без колонок,
которые читает новый `SELECT`; тест паритета квоты сравнивал класс `Date`
через `expect.any(Date)`, а под фейковыми таймерами Jest поверх сдвинутого
календаря это два разных класса. Оба поправлены следующим коммитом без
пересборки образа; см. запись ниже о его CI. Прогон на боевом сеансом
владельца (окно без контекста, пост из раздела с «Подтверждения проверены»,
подсказка квоты у «Найти») — за владельцем.

**Выпуск `d782858045fa` 04.09.2026, цель отката `55c5e2362d8e`** (digest
`sha256:73355e95…c425946a`, id образа `ef1ce7b2`; приватный коммит `8443eedc`).
Вторая половина волны находок живого прогона (`fn33.15`–`fn33.118`, 81
задача закрыта): шестнадцать потоков Opus в worktree, пять прогонщиков по
блокам 1–8 на стенде, две рецензии чтением. Черновик из окна поста снова
создаётся и правится (с 20.08 `POST /posts` падал на композитной связи, окно
закрывалось молча); смена пароля внутри продукта; вторая область; блокировка
отделена от ожидания одобрения; создатель области — `ADMIN`, последнего
администратора снять нельзя; действия администратора инстанса проверяют
источник запроса; открытая ссылка-приглашение не обходит одобрение;
помощник не грузится на предпросмотре. Разрешение владельца — «Даю тебе все
разрешение» в ответ на список из четырёх шагов поимённо. **Схема менялась**:
колонка `User.blockedAt`, применена **до** переключения по разделу
«Применение Prisma-схемы» — предпросмотр из нового образа ровно один
оператор, валидатор `--allow-table User`, `psql --single-transaction`,
повторный diff пуст, `mastra_*` 0 → 0. Копия базы до применения (то же
отступление, что 24.08 и 03.09, без остановки сервисов):
`/var/backups/content-factory-next/postgres/20260904T144125Z-pre-blockedat-product-only`,
1,3 МБ, 699 записей в оглавлении, обе затронутые таблицы на месте. **Шаг
данных после переключения**: `workspace-role-superadmin-to-admin.sql`,
строк `SUPERADMIN` до — 5, после — 0, строк `ADMIN` стало 6. Квитанция
на `8443eedc`: **328 наборов, 4024 теста**, `node --test` 116/0, python 29
OK, `tsc --noEmit` 0 на трёх приложениях. Вес 0,74 ГБ, разница 0 %.
Контейнер подтвердил `d782858045fa`, здоров, ноль перезапусков, **1009 МиБ
(56,3 %)**. Три адреса `200`; шесть новых дверей (`PUT /api/user/password`,
`POST /api/user/organizations`, `POST /api/user/language`, `/api/admin/users`,
`unblock`, `GET /api/posts`) без сеанса отвечают `403`, а не `404`;
`/admin/users` без сеанса — `307` на `/auth`. Удержание сразу: образы
`d782858045fa` и `55c5e2362d8e`, `f1cea968184e` удалён, по одной копии
`.env.bak*` и `app.env.bak*` снято, диск 55 ГБ (74 %). **CI открытого
репозитория на `d782858` зелёный, оба задания.** Прогон на боевом сеансом
владельца (черновик из окна, отказ по роли, смена пароля, вторая область,
метка «Заблокирован») — за владельцем.

**Выпуск `55c5e2362d8e` 04.09.2026, цель отката `f1cea968184e`** (digest
`sha256:57b9de1d…4da0a3a`, id образа `e75ee573`; приватный коммит `caa93212`).
Волна находок живого прогона владельца 04.09 (`fn33.5`–`fn33.16`, `4a79`):
пять субагентов Opus в своих worktree, две рецензии чтением, два блокера
рецензии исправлены со стражами. Приглашённый без сеанса больше не уходит на
`http://localhost:4200` (прокси строил `returnUrl` от внутреннего адреса
контейнера; теперь все адреса-значения от `FRONTEND_URL`, а `returnUrl`
принимается только со своего origin); страница приглашения называет адресата
и не предлагает «Принять» чужому аккаунту и участнику; отказ гасит ссылку;
открытая дверь `GET /auth/join-org` для подстановки адреса в регистрацию;
один адрес возврата Telegram для входа и привязки — **у BotFather нужна
ровно одна строка Allowed URLs**, вторую (`/settings`) владелец может убрать;
имя из профиля везде; отказ загрузки виден и по-русски. Разрешение владельца —
«разрешаю» на пять названных действий. Схема не тронута: `migrate diff` из
нового образа `0`, миграция пустая. Квитанция: 291 набор, 3690 тестов,
`node --test` 113/0, python 29 OK. Вес 0,74 ГБ, разница 0 %. Контейнер
подтвердил `55c5e2362d8e`, здоров, ноль перезапусков, **1002 МиБ (55,9 %)**.
Три адреса `200`; `/join-org` без сессии ведёт на `/auth` с `returnUrl` на
публичном домене и cookie на двое суток; `/api/auth/oauth/TELEGRAM` отдаёт
`redirect_uri=…/auth?provider=TELEGRAM`. Удержание сразу: образы
`55c5e2362d8e` и `f1cea968184e`, по одной копии `.env.bak*` и `app.env.bak*`
снято, диск 55 ГБ (74 %). **CI открытого репозитория на `55c5e2362d8e`
красный** в двух заданиях по одной причине: `tests/source-tree-write-guard`
читал файл доказательства воронки, которого в открытом дереве нет по замыслу
(`evidence` не публикуется); продукт не задет, тест исправлен следующим
открытым коммитом `837ad61`, зелёный показан и с файлом, и без него; **CI на
`837ad61` зелёный, все четыре задания.** **Ловушка
предпросмотра схемы:** `docker run --env-file app.env` не снимает кавычки, и
`DATABASE_URL="postgresql://…"` даёт Prisma `P1013 scheme is not recognized`;
снять кавычки во временную копию с режимом 600 и удалить её сразу.

**Выпуск `f1cea968184e` 03.09.2026, цель отката `efafe77fe64e`** (digest
`sha256:d8c0dc61…1ab7bffb`, id образа `adf7fdf8`; приватный коммит `72f7e593`).
Восемь находок живого прогона владельца (эпик `fn33`, построено Codex, принято
Claude): `/settings` не падает на `Reflect.getMetadata`; вкладки настроек по
роли; приглашение принимается явно, одноразово, с привязкой к адресу у
письма; письмо одобренному; отклонение ожидающей регистрации; одно правило
пароля 7–64 с буквой, цифрой и знаком и версионное хеширование длинных
паролей; общий глазок пароля; вход в профиль. Плюс два исправления приёмки
(вкладка-указатель «Знания о контенте» в списке, пин ветки `main`). Разрешение
владельца — «даю тебе все разрешения, делай» на пять названных действий.
Схема не тронута: `migrate diff` из нового образа `0`, `mastra_*` в базе
продукта `0`. Квитанция: 277 наборов, 3557 тестов, `node --test` 113/0,
python 29 OK. Вес 0,74 ГБ, разница 0 %. Контейнер подтвердил `f1cea968184e`,
здоров за 48 секунд, ноль перезапусков, **934,8 МиБ (52,2 %)**. Три адреса
`200`, `/content`, `/join-org` и `/settings` без сессии `307`; в журнале за
три минуты только два `connect() failed` секунды до старта Nest. Удержание
сразу: образы `f1cea968184e` и `efafe77fe64e`, `a4f1863f9010` удалён, диск
56 → 53 ГБ занято (75 % → 71 %); по одной копии `.env.bak*` и `app.env.bak*`
снято. **CI публичного репозитория на `f1cea968184e` зелёный.**
**Эксплуатационное следствие:** все приглашения в команду, выданные до этого
выпуска, недействительны — у них нет новых полей и Redis-маркера; владелец
переприглашает.


Продукт живёт на поддомене `factory.aidevteam.ru`, на том же хосте, где уже
работают другие сайты владельца. Всё, что описано ниже, рассчитано на этот
единственный сервер. Готовый образ доставляется через реестр
[ghcr.io](#реестр-образов), а на случай его недоступности сохранён прежний
перенос файлом — так что недоступность GitHub замедляет выпуск, но не лишает
хост возможности принять новую версию.

**10.09.2026, волна третьего захода `content-factory-next-tu3k.15`: выпущена как `cc513632d93d`.**
Проверенный приватный коммит `1066e49243e627639640cba00d15a79b6c09e69a` отправлен в
`wave/walk-2026-09-10`; публичное дерево подготовлено штатным скриптом, его коммит
`cc513632d93df2bc946828698fa950d8e9173ef3` опубликован в `content-factory-app/main`.
Образ собран из публичного дерева и опубликован в
`ghcr.io/maslennikov-ig/content-factory-next` с digest
`sha256:214b952753e13e2a0c84baeaba4ff7a687a529046241613ee4c329b0553cf26a`.
Откат — `4fdac6f1435a`.

Основание — постоянное разрешение владельца от 07.09 («даю все разрешения,
не останавливайся»), подтверждённое 10.09 для волны и ресерча R1–R5; перед
выпуском показан стенд. Вошли исправления третьего живого прогона: единый Progress,
карточка канала «выбирает модель», порядок вопросов до сути, проверка тремя
корзинами с объяснениями, перегенерация по инструкции, публикация как следующий
шаг, и opt-in ресерч до/после написания. Исследовательская фаза добавила Exa за
общим портом поиска, ограничитель публичного трафика, уровни quick/standard/deep,
квоту 20/10/3 и журнал кэша. Tavily остаётся провайдером по умолчанию, а
единственный резервный маршрут — OpenRouter; ключ Exa не подставлялся.
Модули Wikipedia/Wikidata и constrained fetch покрыты офлайн-тестами, но их
живое подключение к `WebResearchService` отложено в `content-factory-next-m0iy.8`.
R6/R7 отложены до замера пользы.

Локальная приёмка: три `tsc`, build, Jest 417 наборов / 5383 теста, Node 125/0
(4 прежних пропуска по окружению), Python 46; brand, docs, process и diff зелёные.
Из нового образа `prisma migrate diff --exit-code` вернул `0` и
`-- This is an empty migration.` Схема не применялась. В продуктовой базе
`mastra_*`: 0 → 0, в отдельной базе Mastra 29 → 29; отпечатки обеих схем до/после
совпали (`e3b0c442…b855` и `310d75fc…ac8f7`).

На `helixa-prod` `cf-next-app` healthy, `CONTENT_FACTORY_RELEASE=cc513632d93d`,
перезапусков 0, занято 1,016 ГиБ из 1,75 (58,05 %). `/api/`, `/auth/login` и
`/api/public/source` отвечают 200. Архив исходников — 7 926 503 байта,
SHA-256 `5c7efef55f9fe562fa86bfcb6368081b0970469ff364a53261cf769e513cf954`,
совпадает с локальной сборкой; в startup-tail нет ошибок (только ожидаемые WARN).

`retain-host-artifacts.sh` завершён сразу после проверки: сохранены работающий
`cc513632d93d` и откат `4fdac6f1435a`, удалён наш `2fe4032ea3db`, оставлены по три
копии `.env`, `app.env` и `docker-compose.yaml`; свободно 23 ГБ. Чужие образы,
контейнеры и данные не затронуты. Полная квитанция и хостовые логи:
`.codex/stages/content-factory-next-tu3k.15/evidence/release-2026-09-10.json`.

**Эпик «Поиск» (`content-factory-next-75xn`): выпущен как `6fa6c34c6386` 13.09.2026.**
Приватный исходник `67914bc75ae49e3518d48431e233e92425d3ae14` опубликован в публичном
дереве коммитом `6fa6c34c6386`; образ собран из него и отправлен с digest
`sha256:9abae74ea9587e2a7e0c0348496cfd5b67adec35ed8f7c7cec009d0bf98364de`. Откат —
`17088939db40`. Основание: владелец 13.09 — обе волны одной, боевые ключи на хост,
временный включённый предел 50 операций в месяц до решения по тарифам (`or3.9`).

Содержание: поисковый ключ хранится на каждый движок (`AiProviderSetting.searchApiKeys`),
поэтому смена движка больше ничего не стирает — ключ адресуется движком и недостижим из
чужой ветки. Движок выбирается на задачу поиска (`research` / `facts` / `discovery`);
пустая карта не маршрутизирует ничего и всё идёт в движок области, как было. Порт поиска
принял окно по дате: Tavily получает `time_range`, Exa — `startPublishedDate`, а с ним
впервые `category` и `userLocation`. «Откуда идеи» получила подписку на тему с проверкой
поиском за 30 дней и собственным выключателем. Включённый режим впервые работоспособен:
предел берётся из `AI_INCLUDED_MONTHLY_OPERATIONS`, когда строки `Subscription` нет — а
без Stripe её нет ни у одной области.

**Схема менялась — три nullable-колонки, применены ДО переключения.** `migrate diff` из
нового образа вернул ровно два оператора `ALTER TABLE` по двум нашим таблицам
(`AiProviderSetting.searchApiKeys`, `.searchTaskProviders`,
`ContentLeadSubscription.query`), без `mastra_*`, `DROP` и смены типов. Отобранный файл
равен предпросмотру и прошёл `validate-prisma-migration-sql.cjs --mode update
--allow-table AiProviderSetting --allow-table ContentLeadSubscription`; применён
`psql --single-transaction` из `cf-postgres`.

**Отступление от шага 4, сделанное сознательно и по прецеденту 24.08.** Копия снята без
остановки сервисов: `pg_dump --format=custom` базы продукта плюс `pg_dumpall
--globals-only` в
`/var/backups/content-factory-next/postgres/20260913T053556Z-pre-searchkeys-product-only`
с `checksums.sha256`. Проверена тем же `pg_restore`, что её снял: 715 записей в
оглавлении, обе затронутые таблицы на месте. Годится это ровно для добавляющего DDL,
каким здесь всё и было.

Локальная приёмка: три `tsc`, build, Jest 422 набора / 5488 тестов, Node 125/0 (4
прежних пропуска по окружению), Python 46; brand, docs, process и diff зелёные. После
переключения `migrate diff` из работающего образа вернул `0` и `-- This is an empty
migration.` В продуктовой базе `mastra_*` 0 → 0, в отдельной базе Mastra 29 → 29,
отпечаток `310d75fcf3e36475d5524559d1437522685534915f85f45d1e7c3b219acac8f7` прежний.

На `helixa-prod` `cf-next-app` healthy, `CONTENT_FACTORY_RELEASE=6fa6c34c6386`,
перезапусков 0, занято 940,8 МиБ из 1,75 ГиБ (52,5 %). `/api/`, `/auth/login` и
`/api/public/source` отвечают 200. Архив исходников — 7 995 395 байт, SHA-256
`a27405a728bf4af33325b348854911dbb6769fbe73f10e564bd5546fc48d43ea`, совпадает с
локальной сборкой. Шесть совпадений с `/error|exception/` в пятиминутном хвосте — это
четыре пробы nginx до открытия порта бэкенда и два имени маршрута со словом внутри.

**Новое в `app.env` (копия `app.env.bak-*` снята до правки, режим 600):**
`AI_INCLUDED_SEARCH_API_KEY_EXA`, `AI_INCLUDED_SEARCH_PROVIDER=exa`,
`AI_INCLUDED_SEARCH_TASK_PROVIDERS`, `AI_INCLUDED_MONTHLY_OPERATIONS=50`,
`LEAD_FEED_CHECK_ENABLED=true`, `LEAD_TOPIC_CHECK_ENABLED=true`. **Не заданы и остаются
за владельцем:** `AI_INCLUDED_API_KEY` и `AI_INCLUDED_SEARCH_API_KEY_TAVILY`. Без ключа
модели включённый режим по-прежнему отвечает `503 AI_SELECTED_CREDENTIAL_UNAVAILABLE`:
предел сам по себе ничего не открывает. Ключи из боевой базы не расшифровывались.

`retain-host-artifacts.sh` оставил работающий `6fa6c34c6386` и откат `17088939db40`,
удалил три лишние копии конфигурации; свободно 21 ГБ. Полная квитанция:
`.codex/stages/content-factory-next-75xn/evidence/release-2026-09-13.json`.

**Ключи по умолчанию переехали к суперадмину: `cd0c137d0b1c` 13.09.2026**
(приватный `7faeaedf`, digest
`sha256:d46daa28fb10fdb7788ed5928ea6573156fbf58531575f42f06d233f609fe4d5`,
откат `616fe17a2380`). Уточнение владельца: «настройка ключей по умолчанию
доступна только суперадминам, а для других можно выбрать использовать ключ по
умолчанию или использовать свой ключ». Вторая половина уже стояла на экране
области; первой не было — ключ, которым платит весь инстанс, жил только в
переменных окружения.

**Схема менялась — одна таблица, применена ДО переключения.** `migrate diff` из
нового образа вернул ровно один `CREATE TABLE "InstanceAiDefaults"`; отобранный
файл равен предпросмотру и прошёл валидатор с `--allow-table InstanceAiDefaults`;
применён `psql --single-transaction`. Копия
`20260913T081144Z-pre-instance-ai-defaults-product-only` снята без остановки
сервисов (добавляющий DDL, прецедент 24.08) и проверена `pg_restore --list`:
715 записей. После переключения diff пуст, `mastra_*` 0 в базе продукта и 29 в
отдельной.

Строку на боевом **не заводили**: переменные окружения остались полом, и экран
показывает ключи как «заданы на сервере». Это и есть штатное состояние
инстанса, который ещё не открывали на `/admin/ai`.

Приёмка: три `tsc`, build, Jest 426/5548, Node 125/0, Python 46, brand, docs,
process. Хост healthy, перезапусков 0, три двери 200, архив 8 044 453 байта
`0c42c319…148c` совпал. Retention оставил `cd0c137d0b1c` и `616fe17a2380`.
Квитанция: `.codex/stages/content-factory-next-75xn/evidence/release-2026-09-13-superadmin.json`.

**Заодно записан страж, которого не было.** У `/admin` нет политики CASL:
раздел держится тем, что каждый хендлер сам зовёт `assertSuperAdmin`, а каждая
мутация — проверку источника. Порядок, который держался на памяти, теперь
проверяется набором, и он сразу нашёл `POST /admin/telegram/connect` без
проверки источника (`content-factory-next-75xn.17`, внесена поимённо).

**Поправка выпущена как `616fe17a2380` 13.09.2026** (приватный `cd9623f0`, digest
`sha256:2de1b23ee3b337c6e66c19e5cefc442a354e9fe301d828737023998342f27ddd`, откат
`6fa6c34c6386`). Схема не менялась: diff из нового образа до переключения пуст.
Квитанция Jest 424/5518, Node 125/0, Python 46, три `tsc`, build, brand, docs,
process. Хост healthy, перезапусков 0, три двери 200, архив 8 018 098 байт
`b72d9678…6061` совпал; в контейнере видны три включённых ключа; Mastra 0 и 29.
Retention оставил `616fe17a2380` и `6fa6c34c6386`, удалил `17088939db40`.
Квитанция: `.codex/stages/content-factory-next-75xn/evidence/release-2026-09-13-correction.json`.

Экран настроек в той же поправке приведён к одному виду с соседями: карточка
раздела ИИ писалась руками пятью копиями и у самого раздела её не было вовсе —
теперь один `SettingsSection` поверх общего `Panel`; одиннадцать `max-w-[62ch]`
убраны; длинные объяснения переехали в `Hint` (компонент есть в продукте 25 раз
и в настройках не использовался ни разу); всё, кроме полей ключа, сохраняется
само, как в трёх соседних секциях, а кнопка «Сохранить» остаётся единственным
путём, которым уезжает ключ. Шеврон списка и крестик очистки сведены на один
объявленный отступ: было около 12 и 22 пикселей, причём шеврон рисовал браузер
и в коде про него не было сказано ничего.

**Поправка того же дня по живому прогону владельца (`75xn.10`–`.15`).** Владелец
дошёл до стадии C и остановился; три его замечания оказались одним дефектом и
двумя решениями.

Дефект — мой, и он опаснее того, что было видно. Запасной ход для строк,
написанных до колонки `searchApiKeys`, читал `searchApiKey` как ключ того
движка, который в ту минуту назван в `searchProvider`. Колонка изменяемая:
область, сохранившая ключ при Tavily и переключённая на Exa, отдала бы ключ
Tavily на `api.exa.ai` — ровно та утечка, ради невозможности которой делался
эпик, обойдённая через собственную заплатку совместимости. Владелец увидел
мягкую половину: его ключ Tavily стал недостижим, и полоса поиска выключилась
сама при выборе Tavily. Колонка больше не читается.

**Шаг данных при обновлении на этот выпуск.** Строки, написанные до карты,
переносятся один раз, пока `searchProvider` ещё называет движок, для которого
ключ сохраняли:

```sql
UPDATE "AiProviderSetting"
SET "searchApiKeys" = coalesce("searchApiKeys", '{}'::jsonb)
      || jsonb_build_object("searchProvider", "searchApiKey"),
    "searchApiKey" = NULL
WHERE "searchApiKey" IS NOT NULL
  AND NOT (coalesce("searchApiKeys", '{}'::jsonb) ? "searchProvider");
```

На `helixa-prod` перенос сделан 13.09.2026 адресно: единственная строка с ключом
(`AiDevTeam`) уже была переключена на Exa, поэтому движок для неё назвал сам
владелец — Tavily. После переноса `searchApiKey` пуст во всех шести строках.

Решения владельца, отменяющие часть первой волны: движок под задачу выбирается
**сам** (ресерч → Exa, проверка фактов и свежие темы → Tavily, каждое умолчание
действует, пока у движка есть ключ) — «если у нас уже есть решение, что лучше,
так давай так по умолчанию сделаем, без возможности выбора»; селекторы задач и
поискового сервера с экрана убраны. Откат теперь — любой движок, у которого есть
поисковый ключ, а не колонка `searchProvider`: иначе область с одним только
ключом Exa получила бы отказ в поиске, за который ей есть чем платить. OpenRouter
в этот откат не входит — он отвечает ключом генерации, и отсутствие поискового
ключа не повод начать тратить модель.

**Ключи владельца перенесены в системные 13.09.2026** по его прямому разрешению
(«ключ Tavily перенеси сам, я его не помню»): `AI_INCLUDED_API_KEY` и
`AI_INCLUDED_SEARCH_API_KEY_TAVILY` расшифрованы из строки `AiDevTeam` тем же
расписанием ключей, что у приложения, внутри контейнера, и записаны в `app.env`
без вывода значений куда-либо. Туда же `AI_PROVIDER=openrouter`,
`AI_TEXT_MODEL`, `AI_IMAGE_MODEL` — чтобы включённый режим отвечал той же
моделью, что и область владельца.

**Волна «разбор открытого» (`content-factory-next-zhv8`): выпущена как `17088939db40` 11.09.2026.**
Приватный исходник `eb5eb2fdbebf14a2ca3490b44431d421f7691c11` опубликован в
публичном дереве коммитом `17088939db4029298bf0cf05e56cdcaeb355a92f`; образ
собран из него и отправлен в `ghcr.io/maslennikov-ig/content-factory-next` с
digest `sha256:4f639160cf120a8c839658b67de0f6eea466f522ad271d68f2e50e9c675febef`.
Откат — `92f0b95dfe3f`. Основание: владелец 11.09 — «давай это разберём всё и
исправим, что возможно» — поверх постоянного разрешения от 07.09.

Что вошло: бесключевой лан Wikipedia/Wikidata подключён к живому ресерчу при
явном уровне (`m0iy.8`); квота ресерча считается в Redis, а не в памяти
процесса (`m0iy.9`, ключ `research:quota:{org}:{level}:{YYYY-MM}`, 40 дней,
числа 20/10/3 прежние). Клиент Redis приходит в квоту через токен
`RESEARCH_QUOTA_STORE` из модуля базы: импорт `redis.service` прямо в файле
службы открывал сокет при загрузке в каждом наборе тестов. Схема не менялась.

Локальная приёмка: три `tsc`, build, Jest 417 наборов / 5403 теста, Node 125/0
(4 прежних пропуска по окружению), Python OK; docs, process зелёные. Из нового
образа `prisma migrate diff --exit-code` на хосте вернул `0` и `-- This is an
empty migration.`; в отдельной базе Mastra 29 → 29 таблиц, отпечаток
`310d75fcf3e36475d5524559d1437522685534915f85f45d1e7c3b219acac8f7` прежний.
На `helixa-prod` `cf-next-app` healthy, `CONTENT_FACTORY_RELEASE=17088939db40`,
перезапусков 0; `/api/`, `/auth/login` и `/api/public/source` отвечают 200;
архив исходников 7 943 757 байт, SHA-256
`98e786688d88fb60d0ca7ebdbb568d52e5ba3c9f6f117e87817b2f324fd8645e` совпадает с
локальной сборкой. `retain-host-artifacts.sh`: оставлены `17088939db40` и
`92f0b95dfe3f`, удалён наш `aaaf00afe664`; чужое не тронуто. Квитанция и логи:
`.codex/stages/content-factory-next-zhv8/evidence/`.

**Малая волна 11.09 (`content-factory-next-6xi0`): выпущена как `92f0b95dfe3f` 11.09.2026.**
Приватный исходник `3f84df3d0dbe77fb83d54580c0e71cf3e60b8efb` опубликован в
публичном дереве коммитом `92f0b95dfe3f8eaf07129e077276cb997a42d6b8`; образ
собран из него и отправлен в `ghcr.io/maslennikov-ig/content-factory-next` с
digest `sha256:145c989f3c591663df297d98cd8b8fb82043370b6c16e890dfd48cc7bdcb9ffa`.
Откат — `aaaf00afe664`. Основание: владелец 11.09 после независимого ревью
выпуска `aaaf00afe664` — «Тогда исправь все сам» — поверх постоянного разрешения
от 07.09, подтверждённого 10.09 и 11.09.

Что вошло: хвост ревью снял потолок результатов, и deep-ресерч отправлял Tavily
`max_results: 50` при документированном пределе 0–20 (клиент `@langchain/tavily`
1.2.0 не обрезает) — провайдер по умолчанию отвечал отказом, а слот квоты deep
уже был зарезервирован. Теперь Tavily и OpenRouter получают не больше 20 на
запрос, Exa — до 100; 50 источников deep — сумма по 25 запросам. Служба ресерча
импортирует настоящую политику egress вместо рукописной копии. Схема не менялась.

Локальная приёмка: три `tsc`, build, Jest 417 наборов / 5393 теста, Node 125/0
(4 прежних пропуска по окружению), Python OK; docs, process зелёные. Из нового
образа `prisma migrate diff --exit-code` на хосте вернул `0` и `-- This is an
empty migration.`; в отдельной базе Mastra 29 → 29 таблиц, канонический отпечаток
`310d75fcf3e36475d5524559d1437522685534915f85f45d1e7c3b219acac8f7` не изменился.
На `helixa-prod` `cf-next-app` healthy, `CONTENT_FACTORY_RELEASE=92f0b95dfe3f`,
перезапусков 0, занято 1 ГиБ из 1,75; `/api/`, `/auth/login` и
`/api/public/source` отвечают 200; архив исходников 7 934 113 байт, SHA-256
`2d7523d061f1874090816fac922992910f382762de6131b821406458dd5012b4` совпадает с
локальной сборкой. `retain-host-artifacts.sh`: оставлены `92f0b95dfe3f` и
`aaaf00afe664`, удалён наш `cc513632d93d`, по три копии конфигурации, свободно
21 ГБ; чужое не тронуто. Квитанция и логи:
`.codex/stages/content-factory-next-6xi0/evidence/`.

**Хвост ревью 11.09: выпущен как `aaaf00afe664` 11.09.2026.**
Приватный исходник `e4ea8a3cf2724257dd15622593551a0eb996094d` опубликован в
публичном дереве коммитом `aaaf00afe664863244800dd2f37ee0682b2cb718`.
Образ собран из этого дерева и отправлен в
`ghcr.io/maslennikov-ig/content-factory-next` с digest
`sha256:a90c089d6a6c01deceb292c6447d1d16a969910732fc4e7d934f857cef20b9cc`.
Откат — `cc513632d93d`. На `helixa-prod` маркер совпадает, приложение healthy,
перезапусков 0; `/api/`, `/auth/login` и `/api/public/source` отвечают 200.
Архив исходников совпал с локальным: SHA-256
`a6009fbea15ba9d64d7eca63fa5848438116dda9bf0eacadb8fd2e6be409c5fb`.

В исследовании Tavily остаётся провайдером по умолчанию, единственный резервный
маршрут — OpenRouter; Exa подключается только с отдельным ключом владельца.
Keyless-модули Wikipedia/Wikidata и constrained fetch покрыты офлайн-тестами,
а живое подключение к ним отложено в `content-factory-next-m0iy.8`. Долговечная
квота остаётся в `content-factory-next-m0iy.9` и зависит от решения `or3.9`.
Миграция Prisma вернула пустой diff, схема не применялась. В отдельной базе
Mastra после переключения — 29 таблиц; канонический read-only отпечаток
`310d75fcf3e36475d5524559d1437522685534915f85f45d1e7c3b219acac8f7` совпадает с
предыдущим выпуском.

Для повторяемой проверки отдельной схемы Mastra используйте каноническую
выборку определений (только чтение):

```bash
tmp_dir="$(mktemp -d)"
trap 'rm -rf -- "$tmp_dir"' EXIT
fingerprint_sql="$(cat <<'SQL'
SELECT definition
FROM (
  SELECT 'column:'||table_name||':'||column_name||':'||ordinal_position||':'||data_type||':'||udt_name||':'||is_nullable||':'||coalesce(column_default,'') AS definition
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name LIKE 'mastra_%'
  UNION ALL
  SELECT 'index:'||tablename||':'||indexname||':'||indexdef
  FROM pg_indexes
  WHERE schemaname='public' AND tablename LIKE 'mastra_%'
  UNION ALL
  SELECT 'constraint:'||c.relname||':'||con.conname||':'||pg_get_constraintdef(con.oid)
  FROM pg_constraint con
  JOIN pg_class c ON c.oid=con.conrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relname LIKE 'mastra_%'
) AS definitions
ORDER BY definition;
SQL
)"
docker exec cf-next-postgres psql -X -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" -d "$MASTRA_DATABASE_NAME" -tAc "$fingerprint_sql" \
  >"$tmp_dir/mastra.schema"
printf 'mastra tables: '
docker exec cf-next-postgres psql -X -v ON_ERROR_STOP=1 \
  -U "$POSTGRES_USER" -d "$MASTRA_DATABASE_NAME" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'mastra_%';"
sha256sum "$tmp_dir/mastra.schema"
```

До обновления хранилища Mastra ожидаются 29 или 45 таблиц и отпечаток выше. После
шага R3 раздела «Обновление хранилища Mastra: 29 / 45 → 47 таблиц» ожидаются 47
таблиц и отпечаток, записанный в выпуске этого обновления (блок `after:`
скрипта); эталон одноразовой проверки и чистой установки —
`13d611f1bcb547fe3dd331e9c9f4b30e5534e6b3805cc2ab8cd520af63f2e0b5` (исторический эталон 1.27.1 на 45 таблицах — `38dd03cc29b0958c09426a531e72dcfd70d9ddb3aa8186666d6ea1c5aa26322d`). Сырой `pg_dump` для этого сравнения не
подходит: PostgreSQL 17 добавляет в него случайный `\restrict`-токен, поэтому
его SHA меняется между одинаковыми запусками. Ни одна из команд не использует
`prisma db push` и не меняет базу.

**08.09.2026, волна второго захода `content-factory-next-tu3k.14`: выпущена как `2fe4032ea3db`.**
Проверенный приватный коммит `7b07bec6a98924b9975493fee7fb9bb31091b032` отправлен в
`wave/walk-2026-09-08`; публичное дерево подготовлено штатным скриптом,
его коммит `2fe4032ea3db` опубликован в `content-factory-app/main`.
Образ собран именно из этого дерева. Digest реестра и хоста совпал:
`sha256:e257a445e02d7f9a5dc75ca8f1ea36b55e2f2e1346089e473e2f3aa64127d686`.
Локальная приёмка: три приложения `tsc` без ошибок, полный build,
Jest 411 наборов / 5270 тестов, Node 124 прошли / 0 ошибок / 4 прежних
пропуска по окружению, Python 46 прошли; brand, docs, process и diff — зелёные.
Квитанция сохранена для приватного `7b07bec6a989`; последующая запись выпуска
в документах не меняет коммит, который она проверила.

Основание: владелец поручил вести волну до выпуска по
`docs/prompts/astra-second-walk-wave-2026-09-08.md`, включая разрешение
07.09 «даю все разрешения, не останавливайся». SSH-алиас `helixa-prod`
уточнён владельцем 08.09. Страница заготовки, таблица, Каналы и новый календарь
показаны на `localhost:4200`; владелец явно ответил «да» перед выпуском.
Вошли все 30 задач, дополнительные правки владельца и исправление доставки
ответа PDF/DOCX worker; платных вызовов модели в проверках не было.

Из нового образа `prisma migrate diff --exit-code` вернул `0`.
Схема не применялась, `prisma db push` не запускался. В продуктовой базе
`mastra_*`: 0 → 0; в отдельной базе Mastra: 29 → 29 таблиц, структура совпала
(SHA-256 `e3dfb95470c7e4b131d9ab742866f4fcc2c121e21bc249cabd1d080116ca0d9e`).
После `switch-host-image.sh` приложение healthy, перезапусков 0,
`CONTENT_FACTORY_RELEASE=2fe4032ea3db` совпадает с работающим образом,
ошибок запуска 0. `/api/`, `/auth/login`, `/api/public/source` отвечают 200;
скачанный архив соответствует сборочному:
`e2ed38de15da027dd5063595c3f3a635940d3256d2f5a44e9b83a32f7180b1a3`.

`retain-host-artifacts.sh` завершён: сохранены `2fe4032ea3db` и откат
`5f657ccf294e`, удалён наш старый тег `47cd8475c442` и две старые копии
конфигурации; чужие сервисы и данные не затронуты. Свободно 23 ГБ.
Все 30 дочерних задач закрыты одной партией и поимённо перечитаны;
для каждой отправлен штатный триггер GitHub sync.
Копия для стенда снята `pg_dump -Fc` только продуктовой базы без остановки
сервисов, восстановлена локально через `pg_restore` 17; временный дамп удалён.
Это копия данных стенда, не полная резервная копия кластера.
Следующий живой проход по странице готовит Claude.

После выпуска, по запросу владельца08.09, история волны и запись выпуска
объединены в приватный `main`, он синхронизирован с `origin/main`. Согласованные
изменения документации включены отдельно; код приложения и сборки совпадает
с проверенным источником7b07bec6, новый образ не собирался. Локальный стенд
остановлен, его контейнеры удалены с сохранением томов. Основной публичный
клон приведён к2fe4032ea3db, исходный архив и квитанция сохранены.

## Что где находится

| Что | Где |
| --- | --- |
| Публичный адрес | `https://factory.aidevteam.ru` |
| Каталог развёртывания | `/srv/content-factory-next` на сервере |
| Конфигурация с секретами | `/srv/content-factory-next/.env` и `app.env`, режим `600` |
| Общий обратный прокси | контейнер `central-caddy`, конфигурация `/root/caddy/Caddyfile` |
| Исходники развёртывания | [deploy/production](../../deploy/production) в этом репозитории |

Стек состоит из пяти контейнеров после включения Listmonk:

| Контейнер | Роль | Лимит памяти | Измерено на простое | Когда лимит меняют |
| --- | --- | --- | --- | --- |
| `cf-next-app` | nginx на 5000, фронтенд 4200, бэкенд 3000, оркестратор — всё под pm2 | 1792 МиБ, подкачка запрещена | **985 МиБ (55%) на боевом хосте, 22.08.2026** | только после замера в работающем контейнере; локальная дельта основанием не является |
| `cf-next-postgres` | база продукта и базы Temporal | 512 МБ | 140 МиБ | не по замеру на простое: остальное — рабочая память на соединение, а её простой не нагружает |
| `cf-next-redis` | throttling и одноразовое состояние входа | 192 МБ | 5 МиБ | потолок против разгона ключа, а не резерв; вниз — только с замером под нагрузкой |
| `cf-next-temporal` | сервер Temporal, SQL-видимость без Elasticsearch | 768 МБ | 157 МиБ | память следует за объёмом истории, которую он держит; ни один замер её не нагружал |
| `cf-next-listmonk` | собственная double-opt-in рассылка, без host port | 384 МБ | нужен owner-run замер | после первого замера на хосте владельца |

Строка приложения — боевой замер; четыре остальные сделаны 2026-08-17 на
локальной копии стека без подключённых каналов и перезамера на боевом хосте не
получали.

Приложение мерялось на `factory.aidevteam.ru` дважды, одной и той же командой,
на холодном старте и без подключённых каналов: **865 МиБ 18.08.2026** (образ
`2e9b4544`) и **985 МиБ 22.08.2026** (образ `ad7ce9b6`). Прибавка почти целиком
у `next-server` (187 → 223 МиБ) и nginx (20 → 28 МиБ); сам бэкенд за те же дни
уменьшился с 431 до 419 МБ RSS при неизменных 20 потоках. Локальные 1010 МиБ,
стоявшие здесь до этого, боевую картину описывали неверно в обе стороны и
заменены.

Farcaster (`wrapcast`) загружает публичный `@neynar/nodejs-sdk` и создаёт
общий клиент только при первой публикации, комментарии или поиске каналов.
Описание провайдера, авторизация, проверка медиа и пустое обновление токена
оставляют этот SDK незагруженным. Ключ приложения сохраняется при загрузке
модуля провайдера, а signer UUID передаётся отдельно для каждого вызова.
Ошибка загрузки или конструктора отклоняет текущую операцию без повтора;
инициализация возможна снова лишь при следующем независимом вызове. Успешный
клиент используется повторно, последовательность операций сохраняется.
Локальные тесты подтверждают границу загрузки и аргументы; экономию памяти
после прогрева устанавливает только отдельное полное наблюдение приложения.

Задача `content-factory-next-71m.7` остаётся открытой не из-за этих чисел.
Вторая её половина — RSS **после** первого вызова Google — не снимается, пока в
рабочем пространстве нет ни одного подключённого канала Google: вызывать
нечем.

Лимит приложения — это сумма трёх потолков heap из
[ecosystem.config.js](../../var/docker/ecosystem.config.js) (512 + 512 + 256 =
1280 МиБ) плюс около 330 МиБ нативной памяти рядом с ними: Rust-ядро Temporal
SDK, сами бинарники Node, nginx и pm2. Контейнер, добравшийся до лимита, несёт
в себе разгон, и смысл лимита в том, что разгон убивают здесь, а не на хосте с
чужими сервисами.

Разница между 1280 и 1792 — не свободные 512 МиБ. Флаг
`--max-old-space-size` ограничивает только old space: new space, code space и
внешние `Buffer`/`ArrayBuffer` в него не входят, а нативная память не входит
тем более. На простое у оркестратора рядом с heap лежало 219 МиБ (474
резидентных против 255 heap), у фронтенда — 66 МиБ (110 против 44); нативная
память самого бэкенда, nginx и pm2 сверх этого и отдельно не мерялись. Три
процесса, дошедшие до своих потолков, плюс уже измеренный non-heap — это около
1720 МиБ. Худший случай, который эта конфигурация допускает, не дотягивает до
лимита на десятки мегабайт, а не на 512, и не дотягивает только потому, что ни
один процесс к своему потолку никогда не подходил. Читать этот зазор надо как
осознанную переподписку, а не как запас, который можно потратить.

Подкачка приложению запрещена: `memswap_limit` равен `mem_limit`. Без этой
строки Docker ставит потолок подкачки вдвое выше памяти, и разгон, упёршийся в
1792 МиБ, забирает ещё столько же подкачки хоста — вытесняя ровно тех соседей,
ради которых лимит и стоит. У `cf-next-postgres`, `cf-next-redis` и
`cf-next-temporal` подкачка не запрещена намеренно: они держат состояние, и для
них медленный живой контейнер лучше убитого.

`NODE_OPTIONS` в `.env` на сервере не пишут никогда. Compose отдаёт `.env`
контейнеру целиком, поэтому флаг оттуда достаётся всем трём приложениям сразу —
хотя они разного размера — и каждому `docker compose exec` заодно. Потолки heap
задаются по приложению в
[ecosystem.config.js](../../var/docker/ecosystem.config.js). Запрет закреплён
тестом `tests/production-compose-memory-limits.test.cjs`: он смотрит и в блок
сервиса в compose, и в `deploy/production/env.example`.

Диагностический кандидат02.10 добавляет фиксированный Node preload для трёх
основных процессов. Он записывает только числовую статистику V8 и памяти процесса
раз в60 секунд, максимум180 раз за три часа. Inspector, heap dump и принудительный
GC не используются; потолки512/512/256 МиБ и лимит1792 МиБ сохраняются.
Каждая роль создаёт отдельный закрытый каталог700 и один собственный файл600
размером не более32 КиБ в `/tmp`. Запись не задерживает запуск приложения;
ошибка или наложение записи отключают только диагностику. После перезапуска роли
существующий каталог также отключает замер: файлы автоматически не удаляются.
Таймер не удерживает процесс. Эти данные описывают основной isolate и видимые
CJS-модули, а не всю память workers, ESM и нативных библиотек. Накладные расходы
не измерены; подготовка не доказывает снижение памяти и не заменяет полный замер.

Наружу не смотрит ни один порт. В сеть `caddy_network` входит только
приложение, остальное — во внутренней сети проекта.

## Почему у сервисов префикс `cf-`

Имя сервиса в compose становится DNS-именем контейнера **во всех** сетях, куда
он входит. В общей `caddy_network` уже живут чужие проекты, и у одного из них
сервисы называются `postgres` и `redis`. Пока наши назывались так же, наш
контейнер приложения, входящий в обе сети, резолвил `postgres` в чужую базу и
получал `password authentication failed`, а `redis` — в чужой кеш.

Поэтому сервисы называются `cf-app`, `cf-postgres`, `cf-redis`, `cf-temporal`, и
`DATABASE_URL` с `REDIS_URL` ссылаются именно на них. Это правило работает в обе
стороны: наш `app` в общей сети точно так же перекрывал бы чужой.

## Почему образ собирается не на сервере

На хосте около 3 ГБ свободной памяти и на нём же работают чужие production-
сервисы. Сборка Next.js забирает больше и убивает соседей, поэтому образ
собирается на рабочей машине и переносится готовым.

## Реестр образов

Образ переносится через `ghcr.io/maslennikov-ig/content-factory-next`. До
19.08.2026 каждый выпуск ехал целиком: `docker save | zstd | ssh 'docker load'`
отдавал все 4,1 ГБ образа даже тогда, когда изменилась одна строка
документации, и один только перенос занимал около десяти минут. Реестр хранит
слои по отдельности и передаёт только новые: базовый образ и слои
`node_modules` — почти весь вес — после первого выпуска не двигаются вовсе.

Замерено 19.08.2026 на образе `4f173847` (4,1 ГБ распакованным, 695 МБ сжатыми
слоями в реестре):

| Что | Сколько |
| --- | --- |
| Первый `push`, все 15 слоёв | **39 с** |
| `push` после тривиального изменения: 2 слоя новых, 13 переиспользовано | **4 с** |
| `pull` на хосте, когда изменился один слой в 3 МБ | **2 с** |
| Прежний перенос файлом, все 4,1 ГБ | **около 10 минут** |

Сборка образа (около 15 минут) реестром не ускоряется — он убирает только
перенос.

### Имя образа и `CF_IMAGE`

Тег остаётся коммитом: локально собранный `content-factory-next:<sha>`
публикуется как `ghcr.io/maslennikov-ig/content-factory-next:<sha>`. Какая
версия работает, по-прежнему решает единственная строка `CF_IMAGE` в
`/srv/content-factory-next/.env`, и на неё же опирается
[откат](#откат). После перехода на реестр в `CF_IMAGE` пишется полное имя с
`ghcr.io/`; прежние локальные теги на хосте остаются валидными значениями и
работают, пока их не удалили.

Пакет приватный. Отдельная привязка к репозиторию у него отсутствует: GitHub
связывает пакет с репозиторием автоматически только при сборке, помеченной
`org.opencontainers.image.source`, а `docker push` из командной строки такой
пометки не несёт. Практического следствия ровно одно — права наследуются не от
репозитория, а от владельца пакета, и вытянуть образ без токена нельзя.

### Учётные данные: на хосте не хранится ничего

Хост общий: на нём работает около десятка чужих production-контейнеров. Токен
с правом записи в реестр, оставленный там в файле, был бы постоянным ключом ко
всем пакетам владельца на GitHub, и удалить его пришлось бы отдельным
действием, о котором легко забыть. Поэтому на хосте не хранится ничего:

- токен берётся из `gh auth token` на рабочей машине и уходит по ssh прямо в
  `docker login --password-stdin`;
- `docker` кладёт его во временный `DOCKER_CONFIG`, который снимается `trap` на
  выходе, так что `/root/.docker/config.json` не меняется;
- между выпусками на хосте нет никакой учётной записи реестра — нечему утечь и
  нечего ротировать.

Именно так работает [pull-image-on-host.sh](../../scripts/release/pull-image-on-host.sh).
Токен ни разу не попадает ни в аргумент команды, ни в историю shell, ни в
`app.env`, ни в `docker-compose.yaml`.

Отсюда следует, что образ обязан быть на хосте **до** смены `CF_IMAGE`:
у `docker compose` учётных данных нет, и подтянуть приватный образ сам он не
сможет. Это не неудобство, а страховка — шаг переключения не может незаметно
притащить из сети что-то другое, он либо запускает уже проверенный по digest
образ, либо внятно отказывается.

Альтернатива — отдельный токен только на чтение (`read:packages`), созданный
владельцем и положенный на хост в файл с режимом `600`. Она нужна ровно в одном
случае: если хост когда-нибудь начнёт тянуть образ сам, без оператора у
терминала. Пока выпуск запускает человек, эта альтернатива добавляет
долгоживущий секрет на общей машине и обязанность его ротировать, не давая
взамен ничего.

### Расход квоты

Приватные пакеты у GitHub тарифицируются: план Free даёт 500 МБ хранилища и
1 ГБ исходящего трафика в месяц, Pro и Team — 2 ГБ и 10 ГБ (публичные пакеты
бесплатны, входящий трафик бесплатен всегда). Один образ занимает в реестре
695 МБ, то есть на Free он не помещается, а на Pro занимает треть квоты. Новый
выпуск добавляет только изменившиеся слои, но хранилище считает их все. Какой
план у аккаунта — вопрос к владельцу: через `gh` это читается только с областью
`user`, которой у текущего токена нет, и расширять её ради справки не стоит.

Практический вывод: старые версии из реестра нужно удалять, а не копить.
Список и удаление — по идентификатору версии, тег остаётся у образа:

```bash
gh api /user/packages/container/content-factory-next/versions \
  --jq '.[] | {id, tags: .metadata.container.tags}'
gh api -X DELETE /user/packages/container/content-factory-next/versions/<id>
```

Откат опирается на образ, который лежит **на хосте**, а не в реестре, поэтому
удаление старой версии из реестра его не ломает.

### Зелёный набор: почему это квитанция, а не пункт чек-листа

С 25.08.2026 по 30.08.2026 пять выпусков ушли на боевую с красными тестами.
Публичный [Build](../../.github/workflows/build.yml) теперь проверяет полный
обычный и календарный набор Jest, покрытие, Node и Python и сохраняет артефакт
`full-suite-results`.

[Импорт квитанции](../../scripts/release/hosted-suite-receipt.py) через GitHub CLI
проверяет успешный Build от push в публичный `main` и последние результаты
его обязательных заданий. Если повторно запускались только упавшие задания,
квитанция использует уже успешную проверку набора из того же Build. Скрипт
скачивает архив успешного задания, сверяет SHA-256 с GitHub и
проверяет обе группы Jest и сводки Node/Python. Квитанция привязана к публичным
`HEAD` и дереву, а также к трейлеру `Source-Commit`.

[Проверка квитанции](../../scripts/release/check-suite-receipt.sh) повторно
сверяет сохранённый архив и его сводки перед сборкой и публикацией образа.
Квитанция и архив остаются в игнорируемом `var/release/`. Для локальной
диагностики используется отдельная квитанция приватного checkout.

### Вес образа: проверка на то, чего никто не назвал

30.08.2026 выяснилось, что тринадцать опубликованных тегов везли чужие тексты и
Python-окружение с весами моделей. Все именованные стражи прошли: они проверяют
пути, о которых кто-то уже подумал. Единственным, что отличало заражённый тег от
здорового, был вес — 1,79 ГБ сжатых против 0,73. Никто не смотрел, и четыре дня
выпусков ушли такими.

Отсюда проверка, которая не знает, что ищет:
[check-image-weight.sh](../../scripts/release/check-image-weight.sh) сравнивает
вес нового тега с предыдущим и останавливает выпуск при росте больше чем на
четверть. Именованный страж закрывает известные пути, вес закрывает неизвестные.

Она стоит в двух местах порядка выпуска и запускается сама:

- `push-image.sh` до `docker push` — по локальным образам, без сети и
  мгновенно. Если предыдущего образа на машине нет, шаг говорит об этом и
  пропускает: следующая проверка всё равно стоит между образом и хостом.
- `push-image.sh` после публикации и `pull-image-on-host.sh` до `docker pull` —
  по манифестам из реестра, тоже без единого `pull`, пара секунд. Это решающая
  проверка: отказ здесь означает, что образ есть только в реестре, откуда его
  можно удалить, и до хоста он не дошёл.

Режимы никогда не сравниваются между собой: локальное число докера и число
реестра берутся из разных мест и совпадать не обязаны. Каждый режим меряет обе
стороны своим способом, и решает только отношение между ними.

Вручную — тем же скриптом:

```bash
./scripts/release/check-image-weight.sh registry <sha>          # против предыдущего в реестре
./scripts/release/check-image-weight.sh registry <sha> <прежний-sha>
```

Пакет приватный, поэтому чтение манифеста требует учётных данных. Если их нет в
окружении, скрипт берёт токен из `CF_REGISTRY_TOKEN` или `gh auth token` и
входит сам во временный `DOCKER_CONFIG`, который убирает за собой; ваш
`~/.docker/config.json` не трогается. Внутри `push-image.sh` проверка стоит **до**
`docker logout` — после него манифест читается как `unauthorized`, и страж падал
бы на каждом выпуске по причине, не имеющей отношения к тому, что он охраняет.

Допуск задаётся `CF_IMAGE_WEIGHT_MAX_GROWTH` в процентах, по умолчанию 25.
Поднимать его ради прохождения выпуска — значит снимать проверку; если рост
законен (появилась настоящая зависимость), это стоит записать в выпуске, а не в
переменной окружения.

Отказ не говорит, что именно попало в образ, — он говорит, что попало
что-то. Дальше:

```bash
docker history content-factory-next:<sha> --no-trunc --format '{{.Size}}\t{{.CreatedBy}}' \
  | sort -h | tail -20
pnpm jest tests/evidence-material.build-context.test.cjs
```

### Если реестр недоступен

GitHub может лежать, и хост от этого не должен становиться неразвёртываемым.
Прежний перенос файлом сохранён целиком и годится как есть:

```bash
docker save content-factory-next:<sha> | zstd -T0 -3 \
  | ssh root@<хост> 'zstd -d | docker load'
```

После такого переноса образ на хосте называется `content-factory-next:<sha>`
без префикса реестра — это и есть значение для `CF_IMAGE`. Никакой второй
процедуры для этого случая нет: дальше идёт тот же
[порядок обновления](#обновление-версии), начиная с шага смены `CF_IMAGE`.

## Исходники, которые отдаёт сам продукт

Продукт распространяется под AGPL-3.0, а статья 13 этой лицензии обязывает
отдать полные исходники именно той версии, с которой человек работает по сети,
любому такому человеку. Репозиторий на GitHub остаётся приватным по решению
владельца, поэтому канал исходников — сам продукт.

Как это устроено:

1. `scripts/release/make-source-archive.sh` выполняет `git archive` по текущему
   коммиту и кладёт результат в `var/source/`: сам архив
   `content-factory-source.tar.gz` и рядом `source.json` — коммит, размер,
   sha256 и время сборки.
2. `Dockerfile` копирует оба файла в образ явной строкой. Нет архива — нет
   образа: сборка падает, а не выпускает приложение, которому нечего предложить
   на странице исходников.
3. Бэкенд отдаёт их по `https://factory.aidevteam.ru/api/public/source` —
   страница с коммитом и контрольной суммой, и ссылка на архив рядом. Маршрут
   не требует сессии: обязательство относится к любому пользователю сети.
4. В интерфейсе ссылка «Исходный код» стоит в нижней части навигации и на
   странице входа, а ответ FAQ о лицензии ведёт туда же во всех 16 локалях.

Почему архив собирается снаружи, а не внутри `Dockerfile`: `.dockerignore` не
пускает `.git` в контекст сборки, а в slim-образе Node нет git. Это же и
безопаснее — история коммитов, где есть личный адрес владельца, не попадает ни
в один слой образа. В архиве только отслеживаемые файлы, поэтому `.env` туда
не попадает по построению; `.beads`, `.codex` и `.claude` исключены через
`export-ignore` в `.gitattributes`.

Скрипт отказывается работать на изменённом дереве, и это главное в нём. Образ
собирается из рабочего дерева (`COPY . /app`), а архив — из коммита; если они
разошлись, образ и его «исходники» описывают разные версии. Это хуже, чем
отсутствие ссылки, потому что это ложное заявление о соответствии лицензии.

Архив весит 9,0 МБ (1406 файлов) и уже сжат `git archive --format=tar.gz` —
отдаётся как есть, без второго сжатия. На фоне образа это ничто, но 6,9 МБ из
этих девяти — три unused маркетинговых PNG в `.github/assets/`, оставшихся от
апстрима. Убрать их стоит из-за бренда, а не из-за размера.

### Как убедиться, что отданный архив — это работающий образ

`git archive` детерминирован: одинаковый коммит даёт побайтово одинаковый
архив. Значит, соответствие проверяется контрольной суммой, а не доверием.

```bash
# рабочая машина: пересобрать архив того же коммита и взять его sha256
git checkout <sha> && ./scripts/release/make-source-archive.sh
sha256sum var/source/content-factory-source.tar.gz

# что отдаёт сервер
curl -s https://factory.aidevteam.ru/api/public/source | grep -A1 SHA-256
curl -sL https://factory.aidevteam.ru/api/public/source/archive | sha256sum

# что лежит в работающем контейнере
docker compose exec cf-app cat /app/var/source/source.json
```

Все три значения должны совпасть, а `commit` в `source.json` — с тегом образа
в `CF_IMAGE`. Расхождение означает, что образ и архив собраны из разных
деревьев; тогда пересоберите то и другое одной командой из чистого чекаута.

## Проверка ёмкости хоста перед развёртыванием

Делается перед каждым развёртыванием, которое добавляет на хост контейнер или
поднимает чей-то лимит. Хост общий: кроме этого стека на нём работают n8n,
zalogium и ещё примерно десяток контейнеров владельца, а свободной памяти около
3 ГБ. Ни у одного нашего сервиса нет `mem_reservation`, поэтому под давлением
ядру нечем подсказать, кого щадить — порядок выселения окажется случайным.

### Обязательный запас перед вытягиванием образа

[pull-image-on-host.sh](../../scripts/release/pull-image-on-host.sh) проверяет
диск **до любого login и pull**. Он читает фактический Docker Root Dir через
`docker info`, затем доступные байты и inode его файловой системы через
`df -B1 --output=avail,iavail "$docker_root"`, без несовместимого с
`--output` флага `-i`. Размер единицы выделения берётся из
`stat -f -c '%S' "$docker_root"`. Первая SSH-проверка ограничена 30 секундами;
тот же отказ проверяется повторно непосредственно перед login на хосте.
Обе проверки также читают фактический `docker info --format '{{.Driver}}'`;
неизвестный драйвер не получает уточнение расхода места ниже.
Неизвестный каталог, ошибка, таймаут или ненумерический результат останавливают
шаг. Проверка веса образа в реестре остаётся отдельной защитой состава образа.

По умолчанию прежняя команда не меняется:

```bash
CF_DEPLOY_HOST=helixa-new scripts/release/pull-image-on-host.sh <tag> <digest>
```

На машине выпуска должен уже существовать **этот** локальный кандидат под
`ghcr.io/maslennikov-ig/content-factory-next:<tag>` либо
`content-factory-next:<tag>`. Скрипт фиксирует его ID и передаёт
`docker image save` потоком в
[measure-image-unpacked.py](../../scripts/release/measure-image-unpacked.py),
без запуска контейнеров, извлечения файлов или выгрузки полного tar на диск.
Измеритель проверяет единственный manifest, checksum config и все
распакованные diff IDs против `RootFS.Layers` зафиксированного образа.
ID containerd-образа может отличаться от config digest; они не приравниваются.
Для каждого слоя считается полный распакованный tar либо логический размер
его файлов, если тот больше, и число записей с неявными родительскими
каталогами. Изменённые пути разных слоёв считаются повторно. Raw и gzip
поддерживаются; неизвестный формат, неполный экспорт или ненулевой код
`docker save` дают отказ. Каждая половина потока ограничена 600 секундами.
Корневая запись `.` или `./` допустима только как DIR с нулевым размером;
она считается один раз на слой, а её tar-байты входят в размер слоя.
Автоматический путь вызывает `--include-download-bytes`: третье число — сумма
размеров сохранённых записей только проверенных слоёв из manifest, включая raw
либо gzip bytes; JSON и упаковка внешнего tar не входят в эту сумму. Размеры
выдаются после проверки config, diff IDs и gzip trailer. Без этого флага
измеритель сохраняет прежний вывод из двух чисел. Это размеры слоёв локального
экспорта. Совпадение uncompressed diff IDs **не доказывает** одинаковый digest
либо размер сжатого blob в реестре. Перед pull оператор сверяет сохранённое
представление слоёв с layer digest/size manifest опубликованного фиксированного
digest кандидата; одно имя `blobs/sha256/...` такой сверки не заменяет.
Если опубликованные слои больше, передать большее проверенное значение через
`CF_PULL_DOWNLOAD_BYTES` вместе с unpacked bytes и entries. Если соответствие
сжатого представления неизвестно, передать только unpacked-пару, без download
bytes, чтобы использовать консервативный режим. Автоматический путь сам не
запрашивает manifest реестра и **всегда сохраняет консервативный расчёт**:
третье число печатается как `stored_layer_bytes` для сравнения, а
`download_bytes=unknown` не даёт уменьшить запас автоматически.
`docker inspect .Size` и сжатый manifest не заменяют это измерение.

Если локальный образ недоступен, оператор может передать **оба** ранее
проверенных числа именно этого кандидата:

```bash
CF_PULL_UNPACKED_BYTES=<uncompressed-layer-bytes> \
CF_PULL_UNPACKED_ENTRIES=<entries-including-parent-directories> \
CF_DEPLOY_HOST=helixa-new \
  scripts/release/pull-image-on-host.sh <tag> <digest>
```

Оба значения — положительные десятичные целые без ведущих нулей, максимум
1 000 000 000 000 байт и 10 000 000 записей. Одинокое, пустое, дробное или
выходящее за предел число не допускается. Происхождение переданных чисел
подтверждает оператор; сама проверка формата не доказывает их принадлежность
кандидату. Вместо отсутствующего измерения скрипт ничего не угадывает.

Необязательный `CF_PULL_DOWNLOAD_BYTES=<verified-stored-layer-bytes>` можно
добавить к этой паре: положительное десятичное целое без ведущих нулей, максимум
1 000 000 000 000. Пустое, некорректное значение либо download bytes без обоих
unpacked-чисел дают отказ. Одни сжатые байты не заменяют измерение распакованных
слоёв. Прежняя команда с двумя числами остаётся допустимой и использует
консервативный расчёт.

При фактически прочитанном драйвере **`overlay2`** и явно переданных проверенных
`CF_PULL_DOWNLOAD_BYTES` вместе с unpacked-парой
требуемые доступные байты:
`6 000 000 000 + unpacked bytes + entries × max(4096, allocation unit) + 2 × download bytes + 1 000 000 000`.
Расчёт резервирует полный распакованный образ с выделением на записи, две
копии сохранённых слоёв на время скачивания, **6 GB эксплуатационного запаса**
и 1 GB временных данных. Уточнение опирается на
[описание Docker legacy storage](https://docs.docker.com/engine/storage/containerd/#disk-space-usage):
`overlay2` хранит распакованные слои, а containerd также хранит сжатые слои и
может иметь отдельный путь хранения. Формула — политика запаса для этого
шага, а не обещание Docker о пиковом расходе.

Без проверенных download bytes, при другом драйвере или ошибке его чтения
остаётся прежний консервативный расчёт:
`6 000 000 000 + 2 × (unpacked bytes + entries × max(4096, allocation unit)) + 1 000 000 000`.
**6 GB эксплуатационного запаса и 1 GB временных данных сохраняются в обоих
режимах**. Требуемые свободные inode остаются прежними:
`10 000 + 2 × entries`. Повторно используемые слои и будущая очистка в расчёт
не засчитываются. Скрипт печатает измерение, режим, доступные и требуемые значения;
точный порог принимается. Это pre-pull запас, а не гарантия ёмкости под
произвольную будущую нагрузку.

При отказе сохранить работающий и проверенный rollback-образы, живые БД,
конфигурации, volumes и данные других проектов. Общий BuildKit-кэш с
неустановленным владельцем не становится кандидатом по полю «reclaimable».
До принятия нового образа прежняя пара сохраняется. После проверенного
переключения применяется только существующий
[retain-host-artifacts.sh](../../scripts/release/retain-host-artifacts.sh);
автоматической очистки этот preflight не делает.

### Инвентарь памяти и диска

```bash
# Диск. Каждый выпуск кладёт на хост около 2,4 ГБ уникальных слоёв, и
# освобождает их только шаг удержания после переключения.
df -h /
docker system df

# Потолки и потолки подкачки всех запущенных контейнеров хоста.
# 0 в памяти означает «без лимита», -1 в подкачке — «подкачка не ограничена».
docker ps -q | xargs -r docker inspect \
  --format '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.Name}}' \
  | awk '{ printf "%7.0f MiB  swap %7.0f MiB  %s\n", $1/1048576, $2/1048576, $3;
           total += $1 }
         END { printf "%7.0f MiB  сумма потолков\n", total/1048576 }'

# С чем сверять
free -m
```

Известные слагаемые на сегодня:

| Что | Потолки |
| --- | --- |
| Этот стек | 1792 + 512 + 192 + 768 = **3264 МиБ** |
| Контейнер рассылки, если он развёрнут | **384 МиБ** |
| Стек сбора ошибок, если он развёрнут | 512 + 384 = **896 МиБ** |
| Чужие контейнеры владельца | не перечислены здесь — берутся командой выше |

Только эти три слагаемых дают 4544 МиБ потолков против примерно 3 ГБ
свободных, то есть переподписка в полтора раза ещё до чужих контейнеров.
Измеренный простой нашего стека — 985 + 140 + 5 + 157 = 1287 МиБ, и в покое
всё помещается с запасом; переподписка сознательная и держится на том, что
одновременного разгона в нескольких контейнерах не бывает. Цифры двух
последних строк взяты из параллельных веток и на хосте пока не проверены.

Что с этой суммой делать — решает владелец. Лимиты этого стека по результату
проверки **не двигают**: они привязаны к замерам (см. колонку «Когда лимит
меняют»), и уменьшать их, чтобы освободить место новому контейнеру, значит
менять измеренное на желаемое. Если суммы не сходятся, вопрос в том, сколько
контейнеров хост несёт, а не в том, каким сделать потолок `cf-next-app`.

## Первое развёртывание

Выполнено 2026-08-16. Шаги повторяемы, если инстанс придётся поднять заново.

```bash
# 1. Собрать архив исходников и образ (рабочая машина, из корня репозитория).
#    Порядок обязателен: сборка образа копирует архив внутрь и без него падает.
./scripts/release/make-source-archive.sh
docker build --target runtime -t content-factory-next:<sha> -f Dockerfile .

#    Спросить у собранного образа, загружается ли его конфигурация nginx без
#    сети и без соседей. Чтение nginx.conf это не показывает: литеральное имя в
#    proxy_pass резолвится при загрузке, а точка входа идёт под `set -e`, так что
#    отказ nginx уносит бэкенд, фронтенд и оркестратор в цикл перезапусков.
./scripts/release/verify-nginx-config.sh content-factory-next:<sha>

# 2. Опубликовать образ и вытянуть его на сервер. Второй скрипт ничего на
#    хосте не переключает: он только кладёт образ рядом и сверяет digest.
#    Если реестр недоступен — см. «Если реестр недоступен» выше.
./scripts/release/push-image.sh <sha>
./scripts/release/pull-image-on-host.sh <sha> <digest из предыдущей команды>

# 3. Разложить конфигурацию (на сервере)
mkdir -p /srv/content-factory-next
# docker-compose.yaml — копия deploy/production/docker-compose.yaml
# .env — Compose/owner secrets по deploy/production/env.example
# app.env — только runtime приложения по deploy/production/app.env.example;
# cf-app не должен видеть Listmonk DB/Super Admin secrets из .env
# Listmonk требует отдельного owner-run bootstrap до запуска; порядок описан
# в docs/operations/newsletter.md.

# 4. Секреты генерируются на сервере и никуда не копируются
umask 077
PG_OWNER_PASSWORD="$(openssl rand -hex 24)"
PG_PRODUCT_PASSWORD="$(openssl rand -hex 24)"
PG_MASTRA_PASSWORD="$(openssl rand -hex 24)"
JWT_VALUE="$(openssl rand -hex 48)"
# три разных PG_* подставить соответственно в POSTGRES_PASSWORD,
# PRODUCT_RUNTIME_PASSWORD и MASTRA_RUNTIME_PASSWORD в .env; два runtime-
# значения повторить только внутри DATABASE_URL и MASTRA_DATABASE_URL в
# app.env. Owner-пароль в app.env не попадает. JWT_VALUE — в JWT_SECRET.
# затем chmod 600 .env app.env

# 5. Поднять стек без рассылки. `cf-listmonk` намеренно не входит в этот
#    список: до owner-run bootstrap его базы у него нет ни роли, ни базы, и он
#    будет перезапускаться по кругу. Порядок его запуска — шаг 3 в
#    docs/operations/newsletter.md. Приложение от него не зависит: nginx
#    резолвит рассылку на каждом запросе, поэтому её отсутствие даёт 502 только
#    на `/newsletter/*`.
cd /srv/content-factory-next && docker compose up -d \
  cf-postgres cf-redis cf-temporal

# 6. Создать две runtime-роли и отдельную базу Mastra owner-командой, затем
#    запустить приложение. Скрипт не выдаёт CREATE и закрывает перекрёстный
#    CONNECT, включая базу Listmonk.
set -a; . ./.env; set +a
./deploy/production/bootstrap-app-db.sh
docker compose up -d cf-app

# 7. Применить начальную Prisma-схему отдельным осознанным шагом по порядку
#    «Первичная установка: bootstrap Prisma-схемы» ниже, затем owner-командой
#    создать Mastra-схему и проверить границы ролей. `prisma db push` запрещён.
#    Пустая база Mastra получает ту же схему, что обновлённая боевая (45
#    таблиц): базовый SQL 1.8.5 и SQL обновления одной транзакцией.
./deploy/production/upgrade-mastra-storage.sh --from-empty
./scripts/operations/check-postgres-role-isolation.sh

# 8. Добавить блок домена в общий Caddyfile и перезагрузить прокси
#    Образец: deploy/production/Caddyfile.snippet
docker exec central-caddy caddy validate --config /etc/caddy/Caddyfile
docker exec central-caddy caddy reload --config /etc/caddy/Caddyfile
```

Точка входа контейнера намеренно не трогает базу. Апстримовский стартовый
скрипт меняет схему при каждом запуске, то есть обычный перезапуск превращает
в изменение схемы, способное удалить столбцы. Здесь схема применяется руками
и по решению.

## Доставка операционных скриптов

В `/srv/content-factory-next` лежит не чекаут репозитория, а только
`docker-compose.yaml`, `.env` и `app.env`. Скрипты бэкапа туда нужно положить отдельно —
сами они не появятся, а обёртка ищет их именно там. Чекаут репозитория этот
каталог не заменяет: `docker-compose.yaml` здесь должен быть копией
`deploy/production/docker-compose.yaml`. `cf-app` и `cf-temporal` обязательны;
отсутствующий или уже остановленный `cf-listmonk` обёртка пропускает для обратной
совместимости, а работающий — останавливает и возвращает.

```bash
# 1. Перенести операционные файлы (рабочая машина, из корня репозитория)
tar -cf - scripts/operations/postgres-backup.sh \
          scripts/operations/postgres-backup-restore.sh \
          scripts/operations/verify-postgres-backup-restore.sh \
          scripts/operations/check-postgres-role-isolation.sh \
          deploy/production/backup/run-postgres-backup.sh \
          deploy/production/bootstrap-app-db.sh \
          deploy/production/migrate-mastra-storage.sh \
          deploy/production/upgrade-mastra-storage.sh \
          deploy/production/mastra-storage-base-1.8.5.sql \
          deploy/production/mastra-storage-upgrade-1.27.1.sql \
          deploy/production/mastra-storage-upgrade-1.31.2.sql \
          deploy/production/mastra-storage-snapshot-jsonb.sql \
          deploy/production/mastra-storage-upgrade-1.27.1.delta \
          deploy/production/mastra-storage-upgrade-1.31.2.delta \
          deploy/production/bootstrap-listmonk-db.sh \
  | ssh root@<хост> 'rm -rf /tmp/cf-ops && mkdir -p /tmp/cf-ops && tar -xf - -C /tmp/cf-ops'

# 2. Разложить их по местам с правами только root (на сервере)
install -d -m 700 /srv/content-factory-next/scripts/operations \
                  /srv/content-factory-next/deploy/production/backup
install -m 700 /tmp/cf-ops/scripts/operations/postgres-backup.sh \
               /tmp/cf-ops/scripts/operations/postgres-backup-restore.sh \
               /tmp/cf-ops/scripts/operations/verify-postgres-backup-restore.sh \
               /tmp/cf-ops/scripts/operations/check-postgres-role-isolation.sh \
               /srv/content-factory-next/scripts/operations/
install -m 700 /tmp/cf-ops/deploy/production/backup/run-postgres-backup.sh \
               /srv/content-factory-next/deploy/production/backup/
install -m 700 /tmp/cf-ops/deploy/production/bootstrap-app-db.sh \
               /tmp/cf-ops/deploy/production/migrate-mastra-storage.sh \
               /tmp/cf-ops/deploy/production/upgrade-mastra-storage.sh \
               /tmp/cf-ops/deploy/production/bootstrap-listmonk-db.sh \
               /srv/content-factory-next/deploy/production/
install -m 600 /tmp/cf-ops/deploy/production/mastra-storage-base-1.8.5.sql \
               /tmp/cf-ops/deploy/production/mastra-storage-upgrade-1.27.1.sql \
               /tmp/cf-ops/deploy/production/mastra-storage-upgrade-1.31.2.sql \
               /tmp/cf-ops/deploy/production/mastra-storage-snapshot-jsonb.sql \
               /tmp/cf-ops/deploy/production/mastra-storage-upgrade-1.27.1.delta \
               /tmp/cf-ops/deploy/production/mastra-storage-upgrade-1.31.2.delta \
               /srv/content-factory-next/deploy/production/
rm -rf /tmp/cf-ops
```

Обёртка берёт путь к compose из `CF_COMPOSE_FILE`, по умолчанию
`/srv/content-factory-next/docker-compose.yaml`. Если файл лежит иначе — задайте
переменную в unit-файле или в `/root/full_backup.sh`. Если файла нет или нет
доставленного скрипта дампа, обёртка останавливается с внятным сообщением, а не
падает молча посреди ночи.

Скрипты повторно доставляются при каждом обновлении версии, если они менялись.
Ничего из этого само по себе бэкап не запускает: график — отдельное действие
владельца, см. [runbook PostgreSQL backup](postgres-backup.md).

## Sixth walk wave released 14.09.2026: `93aa33b85a79`

Private source `014360d31dc45618e8f5a0a6db44b5e8d96dd2ef`, public tree
`93aa33b85a797ffa3ca6e19e6b45e3db8926f19e`; rollback `447e360f7007`.
Owner explicitly moved manual acceptance to production and authorized deployment.
Registry/host digest: `sha256:1e47c45f4bd0f92ba68442ca1dad89765e56f3241fe0778505ffe7d113563071`.
Three app typechecks and build passed; receipt: Jest 437 suites / 5705 tests,
Node 125 passed / 0 failed / 4 existing skips, Python 46 OK. Schema diff from
new image was empty; no migration applied. Mastra stayed at 29 tables with
canonical fingerprint `310d75fcf3e36475d5524559d1437522685534915f85f45d1e7c3b219acac8f7`.

The shared root disk filled during transfer/rollout: nginx could not buffer the
source archive and PostgreSQL entered recovery. The prescribed retention script
removed only our `cde11f97e77f` image and expired config backups, retaining current
and rollback. PostgreSQL recovered automatically. HTTP checks and the archive
hash then passed; container healthy, zero restarts. Remaining headroom is 2.5 GB
on 79 GB; P1 `content-factory-next-hf97` requires ownership inventory and sufficient
free space before another image pull. No other project data was removed.
Evidence: `.codex/stages/content-factory-next-4zul/evidence/release-2026-09-14.json`.

## Обновление версии

**Разрешение на волну 10.09.2026 и первую фазу ресерча.** Владелец поручил
автономно исполнить `content-factory-next-tu3k.15`, затем `content-factory-next-m0iy.2`–`.5`
до выпуска по этому порядку, подтвердив постоянное разрешение от 07.09
«даю все разрешения, не останавливайся». В текущем поручении 10.09 отдельно
сказано не запрашивать повторное «да»: стенд на `localhost:4200` показывается
до выпуска, пришедшие правки учитываются до переключения. Это основание
для выпуска, не запись о состоявшемся выпуске. Схема волны не меняется,
цель отката — `2fe4032ea3db`. Для ресерча Exa проверяется записанными ответами
до ключа владельца; текущий провайдер по умолчанию — Tavily, единственный
резерв — OpenRouter. Платных вызовов в тестах нет.

Для диагностики заглушек входа `CF_INTAKE_DISCARD_LOG_UNTIL` задаёт явный
срок окончания журнала усечённых ответов (ISO timestamp, 14 дней от выпуска).
После срока остаются только операция и имя поля; перезапуск срок не продлевает.
Сырые ответы в квитанции выпуска и репозиторий не попадают.


Образ собирается из подготовленного публичного дерева. Это связывает архив
исходников с коммитом, который можно открыть, и ограничивает контекст сборки
проверенными файлами. `prepare-public-tree.sh --update` исключает
`.codex/stages/*/evidence/`, сохраняет трейлер `Source-Commit` и очищает прежнюю
квитанцию в выходном клоне.

Успешный Build даёт одну квитанцию для сборки и публикации образа. Перед
переключением также проверьте CodeQL на том же публичном коммите.

```bash
# Подготовить дерево из проверенного приватного коммита.
./scripts/operations/prepare-public-tree.sh --update /home/me/code/content-factory-app
cd /home/me/code/content-factory-app
git status --short
# Просмотреть изменения, явно добавить нужные пути и сохранить Source-Commit.
git commit -F .git/PREPARE_PUBLIC_COMMIT_MSG
git push origin main

# Дождаться Build на этом публичном коммите и импортировать его квитанцию.
gh run watch <Build-run-id> --repo maslennikov-ig/content-factory-app --exit-status
python3 scripts/release/hosted-suite-receipt.py import <Build-run-id>

# клон публичного репозитория: собрать. Дальше все команды выполняются здесь,
# а не в рабочем каталоге, и <новый-sha> — короткий коммит ИМЕННО этого
# репозитория: образ собран из него, и по нему же версию можно открыть.
./scripts/release/make-source-archive.sh
./scripts/release/build-local-image.sh <новый-sha> --min-free-gib <запас-для-сборки>
./scripts/release/verify-nginx-config.sh content-factory-next:<новый-sha>

# build-local-image сначала измеряет место в Docker, отдельно от WSL и хоста;
# запас задаётся явно, пример 12 ГиБ не является измеренным пиком сборки.
# Подробности: docs/operations/local-feedback.md.
# спросить у собранного образа, стартует ли приложение команд. Обязан ответить
# списком команд и выйти с кодом 0; см. «Команды в образе» ниже.
docker run --rm --network host -e DATABASE_URL="<адрес базы стенда>" -e REDIS_URL="<адрес redis стенда>" \
  --entrypoint node content-factory-next:<новый-sha> \
  apps/commands/dist/apps/commands/src/main.js --help

# рабочая машина: опубликовать. Скрипт печатает digest принятого манифеста.
# Он же сам взвешивает образ до публикации и опубликованный тег после неё:
# рост больше чем на четверть против предыдущего выпуска останавливает всё,
# см. «Вес образа».
./scripts/release/push-image.sh <новый-sha>

# Активный прод-сервер для factory.aidevteam.ru — SSH-алиас `helixa-new`
# (`CF_DEPLOY_HOST=helixa-new`). Исторические записи с `helixa-prod` относятся
# к прежнему хосту и не должны использоваться для новых выкладок.
#
# рабочая машина: положить образ на хост и убедиться, что это тот же образ.
# Скрипт не трогает ни CF_IMAGE, ни контейнеры: он только тянет образ и
# сверяет digest, а при расхождении завершается ошибкой. Вес проверяется ещё
# раз, до pull: на хосте лишние гигабайты стоят дороже всего.
CF_DEPLOY_HOST=helixa-new ./scripts/release/pull-image-on-host.sh <новый-sha> <digest>

# рабочая машина: переключить. Скрипт сам делает копии .env и app.env, пишет
# CF_IMAGE и CONTENT_FACTORY_RELEASE из одного значения, ждёт healthy и
# сверяет то, что реально работает в контейнере, с обоими.
CF_DEPLOY_HOST=helixa-new ./scripts/release/switch-host-image.sh <новый-sha>
```

Публикация и перенос отделены от переключения намеренно. Образ можно положить
на хост заранее, в любое удобное время, и он там просто лежит: пока `CF_IMAGE`
не изменился, работает прежняя версия. Само переключение после этого стоит
секунд, а не минут, и окно, в котором выпуск может сорваться на медленной
передаче, исчезает.

### Команды в образе: `--help` обязан выйти с кодом 0

```bash
docker run --rm --network host -e DATABASE_URL="<адрес базы стенда>" -e REDIS_URL="<адрес redis стенда>" \
  --entrypoint node <образ> apps/commands/dist/apps/commands/src/main.js --help
```

Секунда против выпуска, в котором ни одна команда не работает. Приложение
`apps/commands` — это обслуживание: обновление токенов, чистка журнала
продуктовых событий, проверка конфигурации, разовые шаги данных волны. Его
никто не открывает в браузере, healthcheck его не касается, и на
`2542f433e993` (18.09.2026) оказалось, что оно не стартует **ни с одной
командой** — `NotificationService` внутри `DatabaseModule` требовал
`TemporalService`, которого в модуле команд не было
(`content-factory-next-97dq.15`). Дефект был старше волны; нашёл его человек,
которому понадобился шаг данных.

Почему именно `--help`, а не настоящая команда: help строит весь граф
зависимостей приложения — то есть проверяет ровно то, что ломалось, — и при
этом ничего не пишет. Доступная Temporal ему не нужна. **База нужна**: на
выпуске `8cd15fe748c2` (18.09.2026) голый `docker run … --help` упал с Prisma
`P1012` — `PrismaService` подключается в `onModuleInit`, и без `DATABASE_URL`
приложение не доживает до списка команд, хотя граф уже собран. Поэтому проверка
идёт против базы стенда (`cf-dev-postgres`, значения из локального `.env` без
кавычек) через `--network host`: 3 секунды, код 0 и список из четырёх команд.

Читать ответ так: список команд и код `0` — приложение живо. Любой другой
исход, включая «список напечатался, но команда не завершилась», — отказ; на
одной из промежуточных починок процесс печатал help и потом висел, удерживаемый
сокетом Temporal, которого никто не закрывал.

### Схема волны 04.09: колонка `User.blockedAt`

Вторая половина волны 04.09 (`content-factory-next-fn33.66`) разводит
«заблокирован» и «ждёт одобрения»: раньше оба состояния были одним
`activated=false`, и заблокированный показывался как новичок с кнопкой
«Одобрить». Код читает и пишет колонку безусловно — `/admin/users` без неё
падает ошибкой Prisma «column User.blockedAt does not exist». Поэтому
**до переключения образа** этой волны на боевой базе применяется
`docs/operations/user-blocked-at-schema-apply.sql` (один `ALTER TABLE … ADD
COLUMN`, nullable) по разделу «Применение Prisma-схемы»: предпросмотр `migrate
diff`, валидатор, `psql --single-transaction`, число `mastra_*` таблиц до и
после, копия базы до применения. Разрешение владельца — отдельное и записанное
здесь. Аккаунты, заблокированные до колонки, останутся с `blockedAt = NULL` и
покажутся как ожидающие — их разбор за владельцем.

**Выполнено на `factory.aidevteam.ru` 04.09.2026, выпуск `d782858045fa`**:
предпросмотр из нового образа содержал ровно этот оператор, валидатор принял,
применено до переключения, повторный diff пуст. Запись выпуска — в списке
выпусков выше.

### Схема волны «окно поста»: колонки `Post.contentContextReviewed*`

Волна «окно поста» (`content-factory-next-fn33.28.1`) снимает вечный запрет с
поста, собранного из проверенного контекста: такой пост остаётся черновиком,
пока человек не нажмёт «Подтверждения проверены», и после этого его можно
ставить в план. Решение человека хранится в двух новых колонках `Post` —
`contentContextReviewedAt` и `contentContextReviewedById`. Код читает их
безусловно: сохранение поста, у которого уже есть id — то есть почти каждое
сохранение из окна, — делает `SELECT` с `contentContextReviewedAt`, и без
колонок падает не редкий экран, а обычная правка поста, ошибкой Prisma «column
Post.contentContextReviewedAt does not exist».

Поэтому **до переключения образа** этой волны на боевой базе применяется
`docs/operations/post-context-review-schema-apply.sql` (один `ALTER TABLE` с
двумя `ADD COLUMN`, оба nullable, без значения по умолчанию) по разделу
«Применение Prisma-схемы»: предпросмотр `migrate diff`, валидатор
(`--mode update --allow-table Post`), `psql --single-transaction`, число
`mastra_*` таблиц до и после, копия базы до применения. Разрешение владельца —
отдельное, записать здесь же.

Данные не переписываются: все существующие посты получают `NULL`, то есть
«подтверждения никто не проверял». Черновики с контекстом, уже лежащие на
боевой, после выпуска остаются черновиками, пока человек не нажмёт кнопку в
окне поста, — это и есть задуманное поведение, шага данных к этой колонке нет.

Порядок волны: эти колонки → переключение образа. Обратного шага не нужно:
на старом образе лишние nullable-колонки никому не мешают.

**Выполнено на `factory.aidevteam.ru` 05.09.2026, выпуск `fc9fa77148f6`**:
предпросмотр из нового образа содержал ровно этот оператор, валидатор принял
один отобранный оператор, копия базы
`20260905T050233Z-pre-contextreview-product-only`, применено до переключения,
колонок стало 2, повторный diff пуст. Запись выпуска — в списке выпусков
выше.

### Схема волны «решения владельца 05.09»: колонка `ProjectBrandProfile.learnedRules`

**Выполнено на `factory.aidevteam.ru` 05.09.2026, выпуск `da34f1a9e832`**, до
переключения образа, по разрешению владельца «даю все разрешения — делай»
(см. запись выпуска). Решение владельца 05.09.2026
(`content-factory-next-fn33.28.19`): аватар учится на правках человека — смотрит
пары «было/стало» между тем, что предложил продукт, и тем, что человек
сохранил, и раз на пачку выводит из них до трёх коротких правил стиля. Правила
живут в одной новой колонке `ProjectBrandProfile.learnedRules` (Json, nullable,
без значения по умолчанию): до десяти правил, каждое со своим id, датой
прогона и числом пар, на которых выведено.

Текст — `docs/operations/brand-voice-learned-rules-schema-apply.sql` (один
`ALTER TABLE … ADD COLUMN`), применять по разделу «Применение Prisma-схемы»:
предпросмотр `migrate diff`, валидатор (`--mode update --allow-table
ProjectBrandProfile`), `psql --single-transaction`, число `mastra_*` таблиц до
и после, копия базы до применения. Разрешение владельца на этот шаг дано 05.09.2026 той же фразой, что на
весь выпуск, и записано в записи выпуска `da34f1a9e832`.

**До переключения образа этой волны, не после.** Экран аватара читает колонку
при каждом открытии, поэтому без неё падает не редкий экран, а открытие
аватара — ошибкой Prisma «column ProjectBrandProfile.learnedRules does not
exist».

Данные не переписываются: все существующие аватары получают `NULL` — «не учился
ни разу». Пустой список означает другое — «человек отменил всё выученное», и
код различает эти два случая. Шага данных нет, обратного шага не нужно: на
старом образе лишняя nullable-колонка никому не мешает.

### Схема волны «вход одной мыслью»: колонка `Integration.writingProfile`

Решение владельца 06.09.2026 (`content-factory-next-tu3k`, пункт 5): у канала
появляется карточка «Как пишем сюда» — длина, эмодзи, ссылки, хэштеги, вид
призыва, формат и заметка человека, — и правит её редактор или администратор.
Карточка живёт в одной новой колонке `Integration.writingProfile` (Json,
nullable, без значения по умолчанию).

Текст — `docs/operations/integration-writing-profile-schema-apply.sql` (один
`ALTER TABLE … ADD COLUMN`), применять по разделу «Применение Prisma-схемы»:
копия базы, предпросмотр `migrate diff`, валидатор (`--mode update
--allow-table Integration`), `psql --single-transaction`, число `mastra_*`
таблиц до и после. **Применено на боевой базе 06.09.2026 до переключения на
`cd636483ba0a`** (запись выпуска выше).

**До переключения образа этой волны, не после.** Новый код разбирает карточку
при каждом открытии канала на входе одной мыслью и на трёх дверях
`/integrations/:id/writing-profile`, поэтому без колонки падает не редкий
экран, а чтение канала — ошибкой Prisma «column Integration.writingProfile does
not exist».

Шага данных нет: все существующие каналы получают `NULL`, и `NULL` читается как
«карточки нет, действуют умолчания провайдера» — то есть ровно то поведение,
которое продукт имел до волны. Пустая карточка означает другое, «человек
сохранил свои значения», и код различает эти два случая: `DELETE` на той же
двери возвращает именно `NULL`. Обратного шага нет: на старом образе лишняя
nullable-колонка никому не мешает.

### Схема волны «заготовка и адаптации»: шесть колонок и индекс

Решение владельца 06.09.2026 (`content-factory-next-tu3k.9`): заготовка —
нейтральная суть, адаптация — версия под площадку со своим текстом, состояние
публикации читается из поста. Таблицы те же, добавляются только необязательные
колонки и один индекс:

- `ContentPiece.kind` (`text`, nullable) и `ContentPiece.brief` (`jsonb`,
  nullable);
- `ContentDerivation.kind`, `.title`, `.body`, `.mediaId` (`text`, nullable);
- индекс `ContentDerivation (organizationId, postId)`.

Текст — `docs/operations/piece-adaptation-schema-apply.sql`, применять по
разделу «Применение Prisma-схемы»: копия базы, предпросмотр `migrate diff`,
валидатор (`--mode update --allow-table ContentPiece --allow-table
ContentDerivation`), `psql --single-transaction`, число `mastra_*` таблиц до и
после. **Применено на боевой базе 07.09.2026 до переключения на
`a6be7f3fbb92`** по разрешению владельца «Разрешение на деплой даю» (запись
выпуска выше); повторный `migrate diff` пустой.

Колонок шесть, а операторов в файле **три**, и это не расхождение: Prisma
печатает одну `ALTER TABLE` на таблицу со всеми её `ADD COLUMN` сразу, поэтому
diff даёт `ALTER TABLE "ContentPiece"` (две колонки), `ALTER TABLE
"ContentDerivation"` (четыре) и `CREATE INDEX`. Валидатор отвечает
`SQL apply guard passed: 3 explicitly selected statement(s)` — ждать шести
строк здесь значит искать несуществующую ошибку. Порядок таблиц в файле тот же,
что печатает diff (`ContentPiece` первой): каждый выбранный оператор обязан
дословно совпасть с напечатанным.

**До переключения образа этой волны, не после.** Новый код читает `kind` и
`brief` при каждом открытии списка заготовок и при каждом входе одной мыслью, и
пишет `body` производной при каждой адаптации; без колонок падает не редкий
экран, а вход — ошибкой Prisma «column ContentPiece.kind does not exist».

Шага данных нет: все существующие строки получают `NULL`, и `NULL` читается
как «материал до волны» — суть не выделена, текст производной берётся из
поста, то есть ровно то, что продукт показывал до волны. Обратного шага нет: на
старом образе лишние nullable-колонки и индекс никому не мешают.

Одна ловушка не в схеме, а рядом: обучение аватара сравнивает предложение
продукта с отправленным текстом, и до волны предложение бралось из
`ContentPiece.body`. Как только тело становится нейтральной сутью, сравнение
стало бы ложью — аватар выучил бы «резать текст и добавлять эмодзи». Правка
`voice-edit.repository.ts` (сравнивать `ContentDerivation.body`) едет тем же
коммитом, что и схема; образ без неё с этой схемой не выпускать.

### Схема волны «зачистка»: модель на роль

**Выполнено на `factory.aidevteam.ru` 05.09.2026, выпуск `dcb6eae72608`**,
одним файлом вместе с каскадами ниже (см. запись выпуска). Волна «зачистка»
(`content-factory-next-x63z`) добавляет
две колонки, обе nullable и без значения по умолчанию:
`AiProviderSetting.roleModels` (Json) — какая модель у какой роли вызова, и
`AiUsageRecord.role` (String) — что именно просили у модели, рядом с тем, что
делал продукт. Текст —
`docs/operations/ai-role-models-schema-apply.sql`, применять по разделу
«Применение Prisma-схемы»: предпросмотр `migrate diff`, валидатор
(`--mode update --allow-table AiProviderSetting --allow-table AiUsageRecord`),
`psql --single-transaction`, число `mastra_*` таблиц до и после, копия базы до
применения. Разрешение владельца — отдельное, записать здесь же.

**До переключения образа этой волны, не после.** Новый код читает `roleModels`
при каждом разрешении вызова ИИ и пишет `role` при каждом допуске, поэтому без
колонок падает не редкий экран, а любая операция ИИ.

Шага данных нет: обе колонки получают `NULL`, и `NULL` читается как «ничего не
маршрутизировано» и «записано до ролей» — каждая роль падает на `textModel`,
то есть ровно то поведение, которое продукт имел до этой волны. Обратного шага
тоже нет: на старом образе лишние nullable-колонки никому не мешают.

Отдельно от схемы — необязательная переменная оператора `AI_ROLE_MODELS`: одна
строка JSON вида `{"classify":"…","extract":"…"}` по ролям `classify`,
`extract`, `research`, `draft`, `judge`, `image`. Она действует в режиме
`included`, где счёт наш, и это единственный способ срезать его: карту, которую
задал арендатор, режим `included` намеренно игнорирует — ключ там оператора, и
арендатор не должен иметь возможности назвать на нём дорогую модель. Пустая или
нечитаемая переменная читается как «ничего не маршрутизировано», то есть как
поведение до волны. В `.env.example` строка для неё стоит рядом с
`AI_TEXT_MODEL`.

### Схема волны «зачистка»: каскады `Organization`

Волна «зачистка» (`content-factory-next-fn33.32`) доводит до конца удаление
аккаунта: непустая единоличная область больше не тупик, а второе подтверждение
«удалить вместе с областью». Сделать это без каскадов нельзя — у почти всех
связей `Organization` не было правила удаления, и `organization.delete` для
непустой области отвечал ошибкой внешнего ключа. Поэтому 44 внешних ключа
получают `ON DELETE CASCADE`: посты, каналы, медиа, материалы, источники,
снимки контекста, наборы, подписи, вебхуки, комментарии, теги, настройки ИИ и
записи расхода, подписки идей, аватары и голос, участие (`UserOrganization`) —
и связи внутри этих же поддеревьев, без которых каскад упёрся бы в `RESTRICT`.

Без этого шага новая дверь падает: код на втором подтверждении вызывает
`organization.delete` без списка `deleteMany` — содержимое уносит сама база.
На старой схеме это будет ошибка внешнего ключа вместо удаления.

Применяется `docs/operations/organization-cascade-schema-apply.sql` по разделу
«Применение Prisma-схемы»: предпросмотр `migrate diff`, валидатор (`--mode
update` и 33 флага `--allow-table`, полный список — в шапке самого файла),
`psql --single-transaction`, число `mastra_*` таблиц до и после, копия базы до
применения. Разрешение владельца — отдельное, записать здесь же.

Правило удаления в PostgreSQL нельзя изменить на месте, поэтому файл состоит из
пар «`DROP CONSTRAINT` — тот же `ADD CONSTRAINT ... FOREIGN KEY`». Ни таблиц,
ни колонок, ни строк он не удаляет; между операторами пары ключа нет, поэтому
`--single-transaction` обязателен. Валидатор
`scripts/operations/validate-prisma-migration-sql.cjs` научен пропускать
`DROP CONSTRAINT` только тогда, когда тот же файл возвращает то же имя как
внешний ключ; `DROP TABLE` и `DROP COLUMN` он по-прежнему отвергает.

Данные не переписываются: меняется только правило на будущее удаление. Что
намеренно **не** каскадится: цепочка торговой площадки
(`MessagesGroup` → `Orders` → `OrderItems` → `PayoutProblems`) — там деньги и
второй участник, дверь удаления отказывает перед ней прежним кодом
`account_delete_workspace_has_content`; и `Post.submittedForOrganizationId`,
который остаётся `SET NULL`. Побочное следствие: строки `Media` уходят вместе с
областью, а файлы в хранилище остаются — их уборка отдельная задача.

Порядок волны: этот файл → переключение образа. Обратного шага не нужно: на
старом образе каскады никому не мешают, потому что старый код сам ничего
каскадного не удаляет.

**Выполнено на `factory.aidevteam.ru` 05.09.2026, выпуск `dcb6eae72608`**:
предпросмотр из нового образа содержал ровно 88 операторов этого файла и два
`ADD COLUMN` файла ролей, валидатор принял объединённый файл (90 операторов),
копия базы `20260905T075257Z-pre-cleanup-product-only`, применено до
переключения одной транзакцией, каскадных ключей 30 → 74, повторный diff пуст.

### Шаг данных волны 04.09: роль создателя области

С волны исправлений 04.09.2026 (`content-factory-next-fn33.19`) продукт не
выдаёт членству области роль `SUPERADMIN`: создатель области — `ADMIN`, а
«супер» остаётся только флагом инстанса `User.isSuperAdmin`. Строки, созданные
раньше, продолжают открывать те же двери (`organizationRoleLevel` держит старое
значение выше `ADMIN`), но экран команды показывает их как «Супер
администратор», и у одного права появляется два имени. Поэтому вместе с
выпуском этой волны выполняется шаг данных — **с отдельным разрешением
владельца, через `psql`, никогда `prisma db push`**:
`docs/operations/workspace-role-superadmin-to-admin.sql`. Счёт строк с ролью
`SUPERADMIN` записать до и после (после — ноль) в запись выпуска.

**Порядок обязателен: только после переключения образа этой волны, не
раньше.** Здесь стояло «порядок относительно переключения образа безразличен»
— это неправда, и цена ошибки не косметическая. На старом образе единственной
защитой области от потери последнего администратора была сама роль
`SUPERADMIN`: она выдавалась ровно одному членству и снять её было нельзя.
Счёт администраторов приносит эта волна — `deleteTeamMember`
(`content-factory-next-fn33.19`) и удаление аккаунта администратором инстанса
(`content-factory-next-fn33.108`). Выполнить `UPDATE` до образа значит снять
старую защиту раньше, чем встанет новая: в промежутке область можно оставить
без единого администратора, а обратного шага у этого нет — роль назад не
восстановишь, потому что счёт «до» уже потерян.

Схема этим шагом не меняется — схему меняет соседний шаг с колонкой
`blockedAt`, и он идёт первым, до образа. Итоговый порядок волны: колонка
`blockedAt` → переключение образа → этот шаг данных.

**Выполнено на `factory.aidevteam.ru` 04.09.2026 после переключения на
`d782858045fa`**: строк `SUPERADMIN` до — 5, обновлено 5, после — 0.

### Шаг данных волны 18.09: жирное в черновиках адаптаций

Волна `content-factory-next-97dq` (разрешение владельца 18.09.2026: платные вызовы на стенде, push в
приватный репозиторий, выпуск после зелёной приёмки; цель отката `3504f07a8f25`, схема не меняется)
договорилась, что жирное в теле адаптации хранится как `**текст**`, а в пост уходит как `<strong>`.
Черновики, созданные до выпуска, несут в посте буквальные звёздочки: страница после выпуска покажет
их жирным, а публикация отправила бы звёздочки. Шаг выполняется ПОСЛЕ переключения, один раз.

**Состояние на выпуске `2542f433e993` (18.09.2026): шаг НЕ выполнен.** Приложение `apps/commands` в
образе собрано (`/app/apps/commands/dist/apps/commands/src/main.js`), но не стартует ни с одной командой:
`UnknownDependenciesException` — `NotificationService` внутри `DatabaseModule` требует `TemporalService`,
которого в модуле команд нет. Дефект старше волны (`content-factory-next-97dq.15`). На боевом на момент
выпуска под шаг подпадала одна строка — тестовая адаптация владельца из восьмого захода; она лечится
любой принятой правкой или удалением адаптации.

**Дефект исправлен; шаг выполняется из следующего образа, не из `2542f433e993`.** Модуль команд получил
клиентскую половину Temporal (`getTemporalCommandModule`), команда печатает свой отчёт и процесс
завершается сам с кодом 0. На `2542f433e993` шаг по-прежнему не выполнялся и выполнен быть не может —
там команда не стартует вовсе. Перед выпуском образ спрашивается напрямую, см. «Команды в образе»:
`docker run --rm --entrypoint node <образ> apps/commands/dist/apps/commands/src/main.js --help`.

**Выполнен 18.09.2026 на `8cd15fe748c2`.** Сухой прогон назвал одну строку (`Post`
`64d2cd63-2c44-4272-b034-d74e3d41642b`, тестовая адаптация владельца), `--apply` переписал её: звёздочек 0,
`<strong>` 1, состояние DRAFT; повторный сухой прогон — 0 строк. Снимок поста «до» снят не был (запрос
снимка упал на имени колонки, а запись ушла следом в той же команде) — исходник восстановим: тело
адаптации в `ContentDerivation.body` хранит канон `**…**` и шагом не меняется. Урок: снимок и запись —
разными командами, запись только после прочитанного снимка.

Шаг выполняется так (по умолчанию — сухой прогон: счётчики и идентификаторы, ничего не пишет;
пост, правленный руками, и любой пост не в состоянии DRAFT не трогаются; повторный запуск ничего
не меняет):

Исправление исходного кода 09.10.2026 (`dbxe.10`, ещё не выложено): запись сверяет
исходный текст поста, тело и `updatedAt` адаптации в одном запросе. Если они
изменились после чтения, черновик сохраняется и попадает в счётчик пропущенных.
Новых полей схемы и отдельного шага данных для этого исправления нет.

```bash
# хост: сухой прогон, прочитать счётчики
docker compose exec -T cf-app sh -lc 'cd /app && node apps/commands/dist/apps/commands/src/main.js adaptations:rerender-bold'
# хост: записать — только после чтения счётчиков
docker compose exec -T cf-app sh -lc 'cd /app && node apps/commands/dist/apps/commands/src/main.js adaptations:rerender-bold --apply'
```

Заметка к выпуску той же волны: в режиме «Ключи системы» свои ключи поиска области больше не
используются. Инстанс, у которого оператор не задал `AI_INCLUDED_SEARCH_API_KEY_*`, теряет поиск у
областей на ключах системы; на этом боевом оба ключа (Tavily, Exa) заданы, проверено 18.09.2026.

### Схема волны 23.09: цепочка текста и режим плана канала

**Выполнено на `factory.aidevteam.ru` 23.09.2026, выпуск `ae55c65be5ff`**
(откат `6928b1f20c47`), разрешение владельца 23.09.2026 «Выкатывай сам».
Тринадцать nullable-колонок без значений по умолчанию и без индексов, два
файла: `docs/operations/ai-text-chain-usage-schema-apply.sql`
(`InstanceAiDefaults.textFlexEnabled`, `textFallbackModel`; в `AiUsageRecord`
токены, уровень, попытка, `costUsd`) и
`docs/operations/channel-plan-mode-schema-apply.sql` (`Integration.planMode`,
`ContentDerivation.plan`, `planNote`, `plannedAt`). Валидатор в режиме `update`
требует все операторы диффа в одном файле, поэтому оба текста склеены дословно
и применены одним `psql -v ON_ERROR_STOP=1 --single-transaction --file`
(`--allow-table InstanceAiDefaults --allow-table AiUsageRecord --allow-table
Integration --allow-table ContentDerivation`). Дифф после — пустой,
`mastra_*` 0 → 0.

Копия перед применением — по исключению для чисто добавляющего DDL от 24.08:
`pg_dump -Fc` продуктовой базы и `pg_dumpall --globals-only` без остановки
сервисов, `/var/backups/content-factory-next/postgres/20260923T154351Z-pre-textchain-planmode-product-only`,
контрольные суммы сходятся, `pg_restore --list` — 704 записи.

**До переключения образа, не после**: новый код читает колонки инстанса при
каждом разрешении вызова ИИ и колонки плана при каждом чтении календаря.
Шага данных нет: `NULL` в `planMode` читается как «Бронь», в колонках расхода —
как «записано до волны». Откат — только образ.

Вместе с выпуском сменена модель текста: строка `InstanceAiDefaults.textModel`
`openai/gpt-5.6-luna` → `openai/gpt-6-luna` (`UPDATE … WHERE id='instance'`) и
строка `AI_TEXT_MODEL` в `app.env` (копия
`app.env.bak-before-gpt-6-luna-20260923`, режим 600). Новое значение окружения
действует после пересоздания `cf-app`: второй `docker compose up -d cf-app`.
Все процессы (backend, orchestrator, frontend) живут в одном `cf-app`, поэтому
страж публикации в активности orchestrator приехал тем же образом.

### Схема MCP (`kcxz.26`): две новые таблицы OAuth

**Применена на `factory.aidevteam.ru` 29.09.2026 до переключения на `9d2b8ba85a2f`** (выпуск 3 агента, разрешение владельца 28.09 «выкати»): предпросмотр из нового образа дословно равен файлу, копия `backups/pre-9d2b8ba85a2f.dump`, валидатор принял 15 операторов, `psql --single-transaction` — код 0, повторный diff пуст, Mastra 45 → 45. Вместе с этим в `app.env` добавлено `MCP_ENABLED="true"` (копия `app.env.bak-before-mcp-20260929`). Две новые таблицы (15 операторов):
`McpOAuthClient` (ассистенты, зарегистрировавшиеся сами, RFC 7591) и `McpOAuthGrant` (подключение
человека в пространстве; только хэши кода и токенов). Только добавление: ни одна существующая таблица
не меняется. Текст — `deploy/production/mcp-oauth-schema-apply.sql`, применяется по шагам 6–8 раздела
«Применение Prisma-схемы» (`--allow-table McpOAuthClient --allow-table McpOAuthGrant`), **до**
переключения образа: старый образ таблиц не читает, откат — только образ. `prisma db push` — нельзя.

Внутренний nginx образа передаёт `^~ /.well-known/oauth-` бэкенду без изменения пути: так адрес
метаданных сервера авторизации для издателя `https://factory.aidevteam.ru/api` доходит до бэкенда
(спецификация агента, §4.10). Без `MCP_ENABLED` таблицы пустуют, а маршруты MCP отвечают 404.

### Почему переключение — скрипт, а не две строки `sed`

Раньше здесь стояли ровно две команды: одна правила `CF_IMAGE` в `.env`, вторая
— `CONTENT_FACTORY_RELEASE` в `app.env`. Вторую забывали. Записи ниже фиксируют
это **четыре раза**: 26.08, 01.09, 02.09 и 03.09.2026, каждый раз обнаружено уже
после выпуска. Это самый повторяющийся дефект во всём документе.

И он не косметический. Маркер читают `initialize.sentry.ts` и три фронтендовых
конфига Sentry, он уезжает как `release`. Пока он отстаёт, каждое сообщение об
ошибке называет коммит, который не работает, — а трассировка против чужого кода
хуже отсутствующей, потому что ей верят.

Причина у всех четырёх одна и та же по форме: сделать одно из двух — это то, что
люди делают. Поэтому исправление не в том, чтобы написать здесь строку погромче.
`switch-host-image.sh` пишет оба значения **из одной переменной одной командой**,
а потом сверяет четыре величины и отказывается считать выпуск состоявшимся,
если они разошлись: запрошенный тег, тег работающего образа, значение
`CONTENT_FACTORY_RELEASE` **внутри контейнера** и то же значение в `app.env`.
Порядка, в котором можно поставить одно и забыть другое, больше нет.

Маркер читается у контейнера (`docker compose exec -T cf-app printenv
CONTENT_FACTORY_RELEASE`), а не из `app.env`. Разница не формальная: `app.env`
— это то, что только что записали своей же рукой, и перечитать собственную
запись не значит проверить процесс, который отвечает на запросы. Контейнер,
поднятый до правки, держит в окружении старое значение, и именно окружение
уезжает в Sentry как `release`. Файл сверяется тоже, вторым, потому что из него
возьмёт значение следующий перезапуск.

Заодно скрипт (правки 05.09.2026, `content-factory-next-nq7e`):

- **Проверяет сам тег до первого `ssh`.** Тег вклеивается в удалённую оболочку
  — в выражения `sed`, в аргумент `printf`, в имена копий, — поэтому принимается
  только простой тег: буквы, цифры, точка, подчёркивание и дефис, не длиннее 128
  символов и не с дефиса или точки в начале. Обычный тег выпуска — двенадцать
  символов короткого коммита. Пробел, кавычка, `$`, обратная кавычка или слеш до
  хоста не доезжают.
- **Отказывается, если в `.env` нет строки `CF_IMAGE=`.** `sed` по шаблону,
  который ни на что не попал, завершается успешно и молчит: раньше выпуск в
  таком случае докладывал новый тег, а хост продолжал работать на старом
  образе. Строка проверяется до правки и сверяется после неё.
- Отказывается переключаться на тег, которого на хосте нет
  (`pull-image-on-host.sh` доказал его digest — пропускать это доказательство
  нельзя), ждёт `healthy`, а не «Started», и не перезаписывает уже существующую
  копию конфигурации: повторный прогон того же выпуска не должен затирать
  состояние, в которое откатываются.

Рельсы держит `tests/release-marker-agreement.guard.test.cjs`. С 05.09.2026 он
**выполняет** скрипт с подменёнными `ssh` и `docker` в `PATH`
(`tests/helpers/release-host-stub.cjs`) на временном каталоге, играющем роль
`/srv/content-factory-next`, — а не сверяет его текст с регулярными
выражениями, как делал раньше. До сервера этот набор не дотягивается никак.

### После переключения: удержать на хосте только нужное

Обязательная часть выпуска, а не уборка при случае. Без неё каждое обновление
добавляет на общий диск ещё один образ и ничего не снимает: 24.08.2026 семь
наших тегов заняли 14,4 ГБ из 79 ГБ диска, и свободного места осталось 9,6 ГБ —
запас примерно на четыре выпуска.

Перед очисткой обязательно задайте `CF_ROLLBACK_TAG`: точный проверенный
предыдущий выпуск, записанный до переключения. Более новый кандидат на хосте
не становится откатом по времени создания. Без явного существующего тега
скрипт отказывается удалять образы или копии конфигурации.
[Проверка схемы и явный откат](release-preflight-and-rollback.md) описывает
добавленные helpers и их проверенные ограничения.

**Сколько хранить: два тега.** Работающий и проверенный предыдущий, он же единственная цель
раздела «Откат». Уникальных слоёв у каждого около 2,4 ГБ, ещё 307 МБ общие, так
что два тега стоят примерно 5,1 ГБ, а каждый лишний — ещё 2,4 ГБ.

```bash
# рабочая машина, после того как новый образ проверен разделом «Проверки после
# развёртывания». Раньше — нельзя: цель отката должна быть той, на которую
# откат действительно возможен, и скрипт это сам проверяет.
CF_DEPLOY_HOST=helixa-new CF_ROLLBACK_TAG=<verified-previous-tag> scripts/release/retain-host-artifacts.sh --dry-run
CF_DEPLOY_HOST=helixa-new CF_ROLLBACK_TAG=<verified-previous-tag> scripts/release/retain-host-artifacts.sh
```

Скрипт [retain-host-artifacts.sh](../../scripts/release/retain-host-artifacts.sh)
делает шаг механическим, и это его главное свойство. Раздел просил об уборке с
24.08.2026, и её пропускали: это последний шаг длинной процедуры и при этом
решение о том, какие теги трогать безопасно. Решение в конце длинной процедуры —
это шаг, которого не происходит. 03.09.2026 на хосте снова лежало три образа.

Что скрипт отказывается делать, и почему на общем хосте это важнее того, что он
делает:

- `docker system prune` и `docker image prune` не встречаются в нём ни в каком
  виде, включая «безопасный» `-f` без `-a`. Они действуют на весь демон по
  своей природе.
- Кандидатом может стать только тег репозитория
  `ghcr.io/maslennikov-ig/content-factory-next`. Всё остальное на хосте для
  скрипта не существует: рядом живут n8n, trend-pars, psk-dom-bot, cortex,
  glitchtip и ещё десяток контейнеров владельца.
- Работающий образ читается **из контейнера**, а не из `.env`.
  `CONTENT_FACTORY_RELEASE` отставал три выпуска подряд; контейнер соврать не
  может.
- Этот образ должен быть **из нашего репозитория**. Если контейнер работает на
  чём-то другом — сборке из соседнего репозитория, запущенном руками образе,
  образе без тега — скрипт отказывается и ничего не удаляет (правка 05.09.2026,
  `content-factory-next-nq7e`). Весь расчёт строится вокруг работающего тега: он
  возглавляет список удержания, а цель отката — следующий тег за ним. Если
  работающий тег не из нашего ряда, то удерживался бы не тот ряд, а работающий
  образ оказался бы кандидатом на удаление.
- Цель отката — следующий тег после работающего — не кандидат никогда.
- `cf-next-app` должен быть `healthy`. Иначе скрипт отказывается: удалять
  предыдущий образ, пока новый не доказан, — значит убирать дорогу назад.
- Удаляет одной командой `docker rmi` с полными именами, перечисленными
  поимённо, и печатает их до удаления. `--dry-run` показывает то же самое, не
  трогая ничего.

Рельсы держит `tests/host-artifact-retention.guard.test.cjs`. С 05.09.2026 он,
кроме сверки текста, **выполняет** скрипт на том же фальшивом хосте, что и
набор переключения: четыре наших тега, работающий — новейший; проверяется, что
удаляются ровно два лишних полными именами, что чужой репозиторий и нездоровый
контейнер останавливают шаг до удаления, и что `--dry-run` не трогает ни образ,
ни копию конфигурации.

**Разрешение владельца на этот шаг — постоянное, дано 03.09.2026 словами
«давай сделаем, чтобы покрывало на будущее, чтобы тебе постоянно меня не
спрашивать».** Оно покрывает ровно то, что делает этот скрипт: удаление наших
собственных тегов сверх двух удерживаемых, на этом хосте, после успешных
проверок выпуска. Оно **не** покрывает ничего другого на общем хосте — ни чужие
образы, ни тома, ни контейнеры, ни массовые команды; для всего этого по-прежнему
нужно отдельное слово. Ручной `docker rmi` в обход скрипта тоже не покрыт: смысл
разрешения в том, что рельсы проверяет программа, а не память исполнителя.

**Копии конфигурации — вторая половина того же шага.** Каждое переключение
оставляет `.env.bak-before-<тег>` и `app.env.bak-before-<тег>`, и не удалял их
никто: к 03.09.2026 в каталоге лежало **78** копий, начиная с 16.08. Это не
утечка — все копии `.env` были `600`, а копии `docker-compose.yaml` несут ссылки
`${VAR}`, а не значения; проверено в тот же день. Но 78 копий файлов, в которых
секреты всё-таки есть, — это 78 возможностей однажды выставить не те права, и
каталог, который нельзя прочитать глазами, никто и не читает.

Скрипт держит по три копии каждого вида плюс любую, называющую работающий образ
или цель отката: именно её восстанавливают при откате, и правило «по счёту» её
однажды бы съело. Живые `.env`, `app.env` и `docker-compose.yaml` не подходят ни
под один его образец. Удаляет он поимённо — список уходит на ту сторону через
стандартный ввод, `xargs -r` отказывается работать с пустым, — а тому, что
осталось, доводит права до `600`.

Выполнено на `factory.aidevteam.ru` 03.09.2026 по этому разрешению. Образы:
удалён `f2452df947e8`, остались `6f98b58b0765` (работает) и `5d9b745ea0d8` (цель
отката, наличие подтверждено `docker image inspect` уже после удаления). Диск:
56 → 53 ГБ занято, свободно 20 → 23 ГБ (75 % → 71 %). Копии конфигурации: было
78, осталось 9, удалено 72; живые файлы на месте, копий с правами не `600` —
ноль. Стек цел — пять контейнеров, `cf-next-app` здоров, ноль перезапусков,
публичные адреса отвечают `200`. Чужого не тронуто: 39 образов на хосте, чужих
контейнеров работает 35, все 40 в статусе `Up`.

Выполнено на `factory.aidevteam.ru` 24.08.2026 с разрешения владельца: пять
тегов (`5935909250f4`, `110d2d11`, `1e5e64ab`, `0eec171a`, `4fabf455`) удалены
одной командой `docker rmi`, остались `ac2c7119a887` и `6b283a565b94`. Диск:
66 ГБ занято → 51 ГБ, свободно 9,6 → 25 ГБ (88% → 68%). Список репозиториев до
и после совпал, кроме этих пяти строк.

Если реестр недоступен, замените два скрипта на
[перенос файлом](#если-реестр-недоступен); значение `CF_IMAGE` тогда остаётся
без префикса `ghcr.io/`, всё остальное совпадает.

### Разовый шаг: разделить `.env` на инстансе, поднятом до `app.env`

Compose этой версии читает конфигурацию приложения из `app.env` и монтирует
именно его. Инстанс, поднятый раньше, держит всё в одном `.env`, и `up -d`
на нём упадёт на отсутствующем файле. Разделение делается один раз, до
подмены `docker-compose.yaml`, и не печатает ни одного значения:

```bash
cd /srv/content-factory-next
umask 077
cp -p .env .env.bak-before-appenv
# Compose подставляет owner/runtime DB и Listmonk-ключи; всё остальное —
# конфигурация приложения. Отсутствующие новые ключи будут добавлены отдельно
# по следующему разделу, но никогда не попадут в app.env целиком.
compose_keys='^(CF_IMAGE|POSTGRES_USER|POSTGRES_PASSWORD|POSTGRES_DB|PRODUCT_RUNTIME_(USER|PASSWORD)|MASTRA_(DATABASE_NAME|RUNTIME_USER|RUNTIME_PASSWORD)|LISTMONK_)='
grep -E  "$compose_keys" .env > .env.new
grep -vE "$compose_keys" .env | grep -E '^[A-Z_][A-Z0-9_]*=' > app.env
chmod 600 .env.new app.env .env.bak-before-appenv

# Сверить, что ничего не потерялось: сумма должна сойтись
grep -cE '^[A-Z_][A-Z0-9_]*=' .env .env.new app.env

mv .env.new .env
```

Ключи `LISTMONK_*` в `.env` не появляются, пока владелец не поднимает рассылку:
`docker compose config` предупредит о них пустой строкой и продолжит, потому
что `cf-listmonk` в этот момент никто не запускает.

Выполнено на `factory.aidevteam.ru` 2026-08-18: 24 ключа разошлись на 4 и 20.

### Разовый переход на runtime-роли и отдельную базу Mastra

Этот порядок применён к `factory.aidevteam.ru` 21.08.2026; что именно он там
изменил, записано в [runtime-roles-mastra-split-plan.md](runtime-roles-mastra-split-plan.md).
Он нужен инстансу, где приложение ещё подключается владельцем, а `mastra_*`
находятся в базе продукта. Ни один шаг не удаляет исходные таблицы Mastra.

1. Доставить новый Compose, три owner-скрипта выше и новый образ, но пока не
   перезапускать `cf-app`. Добавить в `.env` отдельные случайные пароли и имена
   из `env.example`; в `app.env` пока оставить прежний `DATABASE_URL`.
2. Остановить writer-ы и снять проверенный backup по
   [postgres-backup.md](postgres-backup.md). Новый backup уже требует
   `MASTRA_DATABASE_NAME`, поэтому сначала выполните bootstrap ниже либо для
   этого единственного pre-split backup используйте предыдущую доставленную
   версию backup-скрипта.
3. Пересоздать `cf-postgres` под новым Compose. Пропустить этот шаг нельзя:
   `bootstrap-app-db.sh` читает пять переменных перехода **внутри** контейнера
   базы, поэтому загрузки `.env` в owner-оболочку недостаточно, а прежний
   Compose их в окружение `cf-postgres` не передавал. Без пересоздания
   bootstrap выходит с кодом 2 и сообщением `PRODUCT_RUNTIME_USER: parameter
   not set`, не изменив ничего.

   ```bash
   cd /srv/content-factory-next
   docker compose config --quiet   # прежний файл сохранить рядом до замены
   docker compose up -d cf-postgres
   ```

   Данные базы лежат в именованном томе, поэтому пересоздание стоит одного
   короткого переподключения: 21.08.2026 приложение ответило на него одной
   ошибкой Prisma `P1017` и вернулось само.
4. Загрузить `.env` только в текущую owner-оболочку и выполнить bootstrap:

   ```bash
   cd /srv/content-factory-next
   set -a; . ./.env; set +a
   ./deploy/production/bootstrap-app-db.sh
   ./deploy/production/bootstrap-listmonk-db.sh  # только если Listmonk уже есть
   ```

   Bootstrap работает fail-closed: до первой смены пароля, создания базы или
   `GRANT` он только читает каталоги обеих баз. Если существующая runtime-роль
   владеет любым пользовательским объектом в product/Mastra DB (включая
   enum/domain, extended statistics и типы объектов вне `pg_class`), участвует
   в role membership с любой стороны либо имеет `TRUNCATE`, `REFERENCES`,
   `TRIGGER`, `EXECUTE`, перекрёстный DML или права в непубличной схеме, скрипт
   завершится с `role isolation guard failed` и ничего не исправит
   автоматически. В owner-сессии сначала получить список owner-зависимостей из
   `pg_shdepend` (`deptype = 'o'`, `dbid` нужной базы), membership-рёбер из
   `pg_auth_members` (`member` и `roleid`) и лишних прав через
   `has_*_privilege`. Затем для каждого объекта явно вернуть owner в
   `POSTGRES_USER` через `ALTER ... OWNER`, удалить membership через точный
   `REVOKE <role> FROM <member>` и отозвать лишнее object-право.
   Безопасные table/sequence ACL через `PUBLIC` bootstrap снимает для текущих
   объектов, global defaults без `IN SCHEMA` и defaults для `public`; для
   будущих functions он так же глобально снимает `PUBLIC EXECUTE`. Destructive
   grant через `PUBLIC` остаётся fail-closed и требует точного
   `REVOKE ... FROM PUBLIC` до повтора bootstrap.
   `REASSIGN OWNED` здесь не использовать: он затронет все объекты роли в базе.
   После точечной очистки повторить bootstrap; переключение URL разрешено только
   после успешного `check-postgres-role-isolation.sh` из шага 6.

   На `factory.aidevteam.ru` 21.08.2026 guard не остановился: runtime-ролей в
   кластере не было вовсе, а три ребра `pg_auth_members` оказались встроенными
   (`pg_monitor`). Ветка с ручной чисткой остаётся запасной.

5. Создать схему отдельной Mastra-базы и скопировать существующие данные:

   ```bash
   ./deploy/production/migrate-mastra-storage.sh --copy-existing
   ```

   Схема снимается `pg_dump --schema-only` из реальной исходной product DB;
   `exportSchemas('public')` из pinned `@mastra/pg@1.8.5` здесь намеренно не
   используется, потому что он описывает только 17 из 29 deployment-таблиц.
   До любого DDL в целевой базе скрипт сравнивает source-набор и набор таблиц в
   дампе с точным контрактом из 29 имён. При недостающем или лишнем имени он
   печатает diff и останавливается до target mutation и data copy. Функции,
   вызываемые триггерами этих таблиц, также снимаются из source DB, поскольку
   table-filter `pg_dump` сам зависимости не добавляет. Затем source DDL
   применяется владельцем одной транзакцией. До любого DDL скрипт требует, чтобы
   в целевой базе не было ни одной таблицы `mastra_*`: существующая таблица —
   это вторая история, независимо от того, есть ли в ней строки.
   `pg_dump --data-only` не удаляет и не меняет источник, поэтому старые
   `mastra_*` остаются точкой отката.

   Совпадения 29 имён недостаточно. PostgreSQL 17 прямо пишет про `pg_dump -t`:
   «makes no attempt to dump any other database objects that the selected
   table(s) might depend upon», поэтому «there is no guarantee that the results
   of a specific-table dump can be successfully restored by themselves into a
   clean database»
   ([app-pgdump](https://www.postgresql.org/docs/17/app-pgdump.html)). Enum,
   расширение за умолчанием столбца или обычная функция в дамп не попадают, а
   имена таблиц при этом сходятся. Поэтому до любого изменения целевой базы
   скрипт обходит `pg_depend` от выбранных таблиц и всего, чем они владеют
   (индексы, умолчания, ограничения, триггеры), к `pg_type`, `pg_proc` и
   `pg_extension`. Триггерные функции он выгружает сам; всё остальное —
   отказ с перечислением недостающих объектов и без единого изменения цели.
   Такой отказ означает: создать эти объекты в целевой базе владельцем
   осознанно, затем повторить миграцию.

   **Скрипт не идемпотентен.** Если первый прогон создал схему, но упал до или
   во время копирования данных, в целевой базе остаются 29 пустых таблиц.
   Повтор в этом состоянии не «дозальёт» данные: скрипт откажется и скажет, что
   миграция не идемпотентна. Порядок восстановления — не чинить цель по частям,
   а пересоздать её целиком; целевая база одноразовая, точка отката это
   сохранённые исходные `mastra_*` в базе продукта:

   ```bash
   # владелец, на сервере, .env уже загружен в текущую оболочку
   docker exec cf-next-postgres sh -ceu \
     'exec dropdb --username "$POSTGRES_USER" --no-password "$MASTRA_DATABASE_NAME"'
   ./deploy/production/bootstrap-app-db.sh
   ./deploy/production/migrate-mastra-storage.sh --copy-existing
   ```

   `bootstrap-app-db.sh` пересоздаёт базу с нужным владельцем и возвращает ей
   границу CONNECT; сам по себе `createdb` отдал бы `CONNECT` всем. Исходные
   `mastra_*` в базе продукта при этом не трогаются, поэтому откат остаётся на
   месте всё время.

   Прогонять этот порядок на production вслепую не нужно: тот же скрипт целиком
   проверяется локально на одноразовых контейнерах
   [verify-mastra-storage-migration.sh](../../scripts/operations/verify-mastra-storage-migration.sh)
   — успешный перенос с данными и триггером, отказ при недостающей и при лишней
   таблице, отказ при зависимости, которую дамп не несёт, и отказ повторного
   прогона. Запускать его на **рабочей машине** с локальным Docker; на сервер он
   не доставляется и к production не подключается.

6. Выполнить `check-postgres-role-isolation.sh`. Успех означает: runtime-роли
   не являются owner/superuser, не имеют schema CREATE, видят только свою базу,
   не имеют CONNECT к Listmonk и обладают DML на существующих таблицах. Затем
   заменить оба URL в `app.env` значениями из `app.env.example`, выполнить
   `docker compose up -d cf-app` и повторить preflight.

7. Снять послемиграционную копию и **отрепетировать восстановление**, а не
   счесть его исправным. Порядок в [postgres-backup.md](postgres-backup.md):
   `run-postgres-backup.sh` останавливает writer-ы и снимает артефакт с
   `mastra.dump`, затем артефакт восстанавливается в **одноразовый** контейнер
   с меткой `com.contentfactory.postgres-restore-target=disposable`, а не в
   `cf-next-postgres`. Проверять там надо не только число таблиц: восстановленная
   runtime-роль должна аутентифицироваться своим боевым паролем (SCRAM-верификатор
   приезжает в `globals.sql`), выполнять `INSERT`/`DELETE` и получать отказ на
   `CREATE TABLE`. Одноразовый контейнер и его том удалить сразу после проверки.
   Ни базу, ни роли, ни исходные `mastra_*` до этого доказательства не удалять.

Откат переключения не меняет схему: вернуть старый образ и указать
`MASTRA_DATABASE_URL` на **product runtime URL**, а не удалять переменную. Тогда
`disableInit=true` сохраняется и старые product-side `mastra_*` используются
без runtime DDL. Отдельную базу, роли и исходные таблицы до принятого
послемиграционного backup/recovery proof не удалять. Если копирование или
preflight упали, `app.env` не менять и приложение не переключать.

Этот откат работает, только пока исходные `mastra_*` лежат в базе продукта. На
`factory.aidevteam.ru` они удалены 21.08.2026, и там откат теперь начинается с
восстановления product-side таблиц из копии `20260821T140402Z` — либо, что
проще, с возврата `MASTRA_DATABASE_URL` на отдельную базу, которая никуда не
делась.

### Обновление хранилища Mastra: 29 → 45 → 47 таблиц (`@mastra/pg` 1.27.1 / 1.31.2)

Разовый шаг владельца для выпуска, который поднимает Mastra до 1.7x
(`@mastra/core` 1.71 / 1.78.0, `@mastra/memory` 1.32 / 1.38.0, `@mastra/pg` 1.27.1 / 1.31.2; задачи
`content-factory-next-kcxz.5` и `content-factory-next-on0i.1`, премортем
`.codex/stages/content-factory-next-kcxz/evidence/premortem-w1.md`). Версия
1.27.1 добавила 16 новых таблиц и 44 новых столбца (29 → 45); версия 1.31.2
добавляет ещё 2 таблицы (`mastra_memory_run_fences`, `mastra_workflow_run_owners`)
и 7 столбцов (45 → 47; все столбцы на существующих таблицах допускают `NULL`).
Приложение работает с `disableInit`, поэтому само схему не
меняет, а новый образ проверен на старой схеме — порядок «сначала код» или
«сначала схема» не важен.

**Никогда не `prisma db push` и никогда не `disableInit=false` (собственный
init Mastra) в production.** `db push` сносит таблицы Mastra, а init требует
owner-пароля внутри контейнера приложения. Схему меняет только
`upgrade-mastra-storage.sh`, владельцем, внутри `cf-next-postgres`.

Скрипт применяет рядом лежащий проверенный SQL
`deploy/production/mastra-storage-upgrade-1.31.2.sql` (не меняя исторический
`deploy/production/mastra-storage-upgrade-1.27.1.sql`) одной транзакцией
(`psql --single-transaction`, под `POSTGRES_USER`). В нём нет
`CREATE INDEX CONCURRENTLY`, и каждый `ADD COLUMN`/`CREATE INDEX` защищён
`IF NOT EXISTS`, поэтому прерванный прогон откатывается целиком, а повторный
безопасен. Перед `COMMIT` скрипт сам проверяет: ровно 47 имён, ни одного
`INVALID`-индекса и изменение схемы строка в строку совпадает с
`mastra-storage-upgrade-1.31.2.delta` (при переходе с 29 таблиц) или с разницей
между `mastra-storage-upgrade-1.31.2.delta` и `mastra-storage-upgrade-1.27.1.delta`
(при переходе с 45 таблиц). Любое расхождение — `ROLLBACK`, база
остаётся без изменений. Ровно 47 таблиц — ничего не делает и выходит с `0`. Любой
другой набор — отказ до изменений. Изменённый после ревью SQL — отказ.

**У боевой базы колонка `mastra_workflow_snapshot.snapshot` типа `text`, а не
`jsonb`** (восстановленная копия R1 от 27.09.2026, отпечаток `310d75fc…acac8f7`).
Её создала старая версия `@mastra/pg`; 1.8.5 и 1.27.1 объявляют `jsonb`, а
1.27.1 строит на ней два индекса по выражениям `jsonb`. Собственный init 1.27.1
колонку не переводит: на `text` он молча пропускает оба индекса и на каждом
запросе заново разбирает снимок через `regexp_replace(snapshot::text, …)::jsonb`.
Поэтому в той же транзакции, до SQL обновления, скрипт применяет проверенный
`deploy/production/mastra-storage-snapshot-jsonb.sql`: блокирует таблицу
(в пределах того же `lock_timeout`), проверяет каждую строку
`pg_input_is_valid(snapshot, 'jsonb')` (ловит и `\u0000`, и одиночные
суррогаты, которые `jsonb` не принимает) и только затем делает
`ALTER COLUMN snapshot TYPE jsonb USING snapshot::jsonb`. Хоть одна
невалидная строка — отказ всего прогона с числом строк и ключами
`(workflow_name, run_id)`, без содержимого; база не меняется. Та же проверка
идёт раньше, только чтением, в предпроверке. Перед `COMMIT` скрипт доказывает,
что этот шаг изменил ровно одну строку схемы — тип колонки; `.delta` считается
уже после него и одинакова для эталона и для боевой формы. Если колонка уже
`jsonb` (эталон, чистая установка), шаг ничего не делает.

Прочие отличия боевой схемы от эталона скрипт оставляет как есть, потому что
1.27.1 и 1.31.2 с ними работают (разбор `node_modules/@mastra/pg` 1.27.1, полный список —
`.codex/stages/content-factory-next-kcxz/evidence/w1-mastra-upgrade/schema-diff-reference-vs-production.txt`):
`mastra_threads.metadata` типа `text` (фильтруется через
`metadata::jsonb` и разбирает строки при чтении); лишняя колонка
`mastra_scorers."runtimeContext"` (не трогается); семь старых
индексов-дублей с префиксом `public_`; умолчания `CURRENT_TIMESTAMP` вместо
`now()` в `mastra_evals`/`mastra_traces`; другой порядок колонок
`mastra_ai_spans` и `mastra_scorers`.

Доставить на сервер вместе с остальными owner-скриптами (раздел «Доставка
операционных скриптов»): `upgrade-mastra-storage.sh`,
`mastra-storage-base-1.8.5.sql`, `mastra-storage-upgrade-1.27.1.sql`,
`mastra-storage-upgrade-1.31.2.sql`, `mastra-storage-snapshot-jsonb.sql`,
`mastra-storage-upgrade-1.27.1.delta`, `mastra-storage-upgrade-1.31.2.delta` —
в `deploy/production/`, рядом друг с другом. Файл
`mastra-storage-production-shape.sql` только для проверки, на сервер не
доставляется.

- **R1.** Снять и проверить резервную копию по [postgres-backup.md](postgres-backup.md)
  (`run-postgres-backup.sh`, артефакт с `mastra.dump` и контрольной суммой).
  Это точка отката.
- **R2.** Предпроверка, только чтение: в `MASTRA_DATABASE_NAME` ровно 29 или 45 таблиц
  `mastra_*`;
  `INVALID`-индексов 0; записать канонический отпечаток (раздел с
  `fingerprint_sql` выше) и число строк `mastra_experiments`,
  `mastra_experiment_results`, `mastra_datasets`, `mastra_dataset_items`.
  Ожидаемый отпечаток боевой — `310d75fc…acac8f7` (29 таблиц) или `a8cdfd91…b007d47d97` (45 таблиц); иной означает, что схему
  меняли иначе, и тогда сначала прогнать
  `verify-mastra-storage-upgrade.sh --from-dump` на свежем `mastra.dump` из R1.
  Тип `mastra_workflow_snapshot.snapshot` на старой боевой — `text`: скрипт печатает
  `snapshot column: text, N rows, all valid jsonb; converted to jsonb inside
  the upgrade transaction.` или отказывает, если хоть одна строка не `jsonb`.
  Скрипт печатает всё это в блоке `before:` перед изменением.
- **R3.** Применить:

  ```bash
  cd /srv/content-factory-next
  set -a; . ./.env; set +a
  ./deploy/production/upgrade-mastra-storage.sh
  ```

  Ожидаемый конец вывода: `Mastra storage upgrade applied: 29 -> 47 tables.`
  (или `45 -> 47 tables.`) и блок `after:`; колонка `snapshot` в той же транзакции стала `jsonb`.
  Отказ `rows whose snapshot is not valid jsonb` называет ключи
  `(workflow_name, run_id)`: эти прогоны разобрать по копии R1, исправить или
  удалить владельцем и повторить. Ошибка выводит строки `ERROR`/`DETAIL` и
  `the transaction was rolled back`: база не изменилась, причину устранить и
  повторить. Ошибка по `lock_timeout` означает, что таблицу держал долгий
  запрос приложения, — просто повторить.
- **R4.** Проверить: ровно 47 таблиц, `INVALID`-индексов 0, канонический
  отпечаток из блока `after:` записать в запись выпуска как новый эталон.
  Абсолютный отпечаток боевой базы не равен эталонному
  `13d611f1bcb547fe3dd331e9c9f4b30e5534e6b3805cc2ab8cd520af63f2e0b5` (на 45 таблицах — `38dd03cc29b0958c09426a531e72dcfd70d9ddb3aa8186666d6ea1c5aa26322d`): боевая
  схема несёт историю, которой нет в эталоне (до обновления у неё
  `310d75fc…acac8f7`, у эталона `541482bd…dcb0c53`). Доказательство на
  боевой — совпадение изменения с `.delta`, которое скрипт проверил до
  `COMMIT`. При неизменённой боевой схеме ожидаемый отпечаток
  после — `a71e1b3535b5a871c523624edbb84318e5b295f2b7971292d9cc45dae4fe8cf0` (на 45 таблицах — `a8cdfd9101f62ed7316e5744611007ba055adc50be740cba23fe71b007d47d97`):
  к нему пришли и копия R1, и её схемная копия в проверке.
- **R5.** `./scripts/operations/check-postgres-role-isolation.sh` — зелёный.
  Новые таблицы получают DML runtime-роли через default privileges владельца
  и явный `GRANT` в той же транзакции; `CREATE` у runtime-роли по-прежнему нет.
- **R6.** Выкатить образ с Mastra 1.7x (порядок свободный), в записи выпуска
  написать `Mastra 29 → 45` или `Mastra 45 → 47`. Режим бюджета токенов истории сообщений
  (`messageHistory`) включать только после R4.

Откат:

- кода — прежний `CF_IMAGE` в `.env` и `docker compose up -d cf-app`; схема
  остаётся, она только добавляет (прежняя версия на 45/47 таблицах должна быть
  подтверждена на копии боевой базы до выпуска — проверка P5 премортема);
- неудачного применения — ничего делать не нужно, транзакция откатилась;
- проблемы с данными после R4 — остановить `cf-app`, пересоздать пустую
  `contentfactory_mastra` владельцем, восстановить `mastra.dump` из R1,
  повторить `bootstrap-app-db.sh` и `check-postgres-role-isolation.sh`,
  вернуть прежний образ (около 10 минут, теряются только сообщения чата после
  копии).

Чистая установка идёт тем же путём: `upgrade-mastra-storage.sh --from-empty`
на пустой базе Mastra применяет `mastra-storage-base-1.8.5.sql` и тот же SQL
обновления одной транзакцией и приходит ровно к эталонному отпечатку
`13d611f1…2e0b5`. Без флага пустая база — отказ, чтобы не создать схему в
случайно указанной базе.

Стенд без `MASTRA_DATABASE_URL` по-прежнему включает init Mastra и
выращивает таблицы `mastra_*` прямо в базе продукта; это ожидаемо, на
production не переносится, и у стенда своя база Mastra.

Прогонять обновление на production вслепую не нужно: скрипт целиком
проверяется на одноразовом контейнере
[verify-mastra-storage-upgrade.sh](../../scripts/operations/verify-mastra-storage-upgrade.sh)
— 29 таблиц с данными → 47, эталонный отпечаток, 0 `INVALID`-индексов,
неизменённые строки, DML runtime-роли на новой таблице и отказ ей в
`CREATE TABLE`, зелёная проверка изоляции ролей, повторный прогон без
изменений, прерванный прогон остаётся на 29, расхождение с `.delta`
откатывается, лишняя таблица отклоняется до изменений, чистая установка
приходит к тому же отпечатку. Отдельный случай — боевая форма
(`mastra-storage-production-shape.sql`, схемная копия боевой без строк,
отпечаток `310d75fc…acac8f7`) с синтетическими строками: `snapshot` из `text`
становится `jsonb`, строки равны по значению, отпечаток после
`a8cdfd91…d47d97`, изоляция зелёная, повторный прогон без изменений; строка,
не являющаяся `jsonb`, останавливает прогон и в предпроверке, и внутри
транзакции. Ключ `--from-dump <mastra.dump>` прогоняет то же на настоящей
копии R1 (архив только читается и умирает вместе с контейнером). Запускать на
**рабочей машине** с локальным Docker; к production он не подключается.

### Применение Prisma-схемы

Для выпуска без изменения схемы сначала используйте
[проверку из нового образа](release-preflight-and-rollback.md):
`schema-preflight.sh <candidate-tag>` с проверенным `CF_SCHEMA_ENGINE_PATH`.
Она безопасно разбирает quoted `app.env`, закрепляет версию движка и требует
exit 0 и действительно пустой diff. Ошибка не является доказательством
отсутствия изменений. Непустой diff останавливает обычную выкладку;
применение изменений требует отдельного нижеследующего порядка и полномочия.


В историческом примере ниже сохранена команда `npx`. В текущем рабочем образе
используйте `node /app/node_modules/prisma/build/index.js` вместо `npx prisma`:
менеджеры пакетов удалены на этапе34, установленная Prisma6.5 сохранена.

> **02.09.2026: схему приложили ДО переключения образа, и это оказалось
> правильнее.** Порядок ниже написан из верного наблюдения — `migrate diff`
> внутри старого контейнера читает старую `schema.prisma`. Но diff можно
> получить в одноразовом контейнере из **нового** образа, ничего не переключая:
>
> ```bash
> docker run --rm --network content-factory-next_internal \
>   --env-file <файл с DATABASE_URL, режим 600> -v /tmp/cf-schema:/out \
>   --entrypoint sh <новый образ> -c 'cd /app && npx prisma migrate diff \
>     --from-url "$DATABASE_URL" \
>     --to-schema-datamodel libraries/nestjs-libraries/src/database/prisma/schema.prisma \
>     --script > /out/diff.sql'
> ```
>
> Почему это важнее, чем кажется. В тот день боевая база отставала на несколько
> изменений сразу — `User.language`, обе таблицы `ContentLead*`,
> `Post.editorialStage` и три Telegram колонки `User.telegramChatId`,
> `User.telegramBindingCode`, `User.telegramBindingCodeExpiresAt` — и новый код
> выбирает их все. По порядку «сначала переключить» сломался бы не календарь, а
> **вход**: `User.language` читается на пути входа. Окно было бы не косметическим.
>
> Применять раньше безопасно ровно потому, что режим `update` пропускает только
> добавляющие операторы, а их старый код не выбирает. По той же причине откат
> образа после этого остаётся однострочным: оговорка «откат схемы требует
> отдельного плана» к добавляющему изменению не относится.
>
> Копию базы снимать до применения:
> `docker exec cf-next-postgres pg_dump -U <user> -d <db> -Fc > /srv/content-factory-next/backups/pre-<тег>.dump`.
> На 02.09 база весила 17 МБ, копия — 1,3 МБ.

> **Разрешение владельца на выпуск `a63227c58446` дано 03.09.2026 в той же
> сессии и покрывало четыре действия поимённо: `push` в `origin/main`,
> публикацию дерева и образа, применение схемы к боевой базе и переключение
> хоста.** Записано здесь по тому же правилу, ради которого стоит запись о
> 02.09: разрешение, которого нет в runbook, следующий читатель считает
> несуществующим, и он прав.
>
> **03.09.2026, выпуск `a63227c58446`: первое применение раздела, где diff
> содержал `ALTER TYPE ... ADD VALUE`.** Порядок сработал ровно так, как описан
> в «Добавление значения в существующее перечисление»: часть А отдельной
> командой, повторный diff, затем три оставшихся оператора обычным путём.
> Валидатор принял их с `--allow-table AiUsageRecord`, `psql` применил одной
> транзакцией, повторный `migrate diff` вернул `0`. Таблиц `mastra_*` на этом
> инстансе ноль, поэтому предпросмотр состоял только из своих операторов и шаг
> 6 свёлся к сверке, что отобранный файл дословно равен diff.
>
> Копия снята тем же отступлением от шага 4, что и 24.08 (additive-DDL, без
> остановки сервисов):
> `/var/backups/content-factory-next/postgres/20260903T095548Z-pre-saas21-product-only`,
> 1,3 МБ, 712 записей в оглавлении, обе затронутые таблицы на месте, читается
> тем же `pg_restore` 17.9, что её снял.
>
> Две ловушки этого выпуска, обе стоили по прогону:
>
> - **`--env-file /srv/content-factory-next/.env` в шаге 3 был устаревшим**:
>   `DATABASE_URL` уехал в `app.env` при разделении 21.08.2026. Пустой
>   `--from-url` не падает громко — Prisma печатает справку, а предпросмотр,
>   перенаправленный в файл, остаётся пустым и читается как «изменений нет».
>   Команда в шаге 3 исправлена.
> - **`docker compose exec -T` читает стандартный ввод.** Скрипт, поданный на
>   вход удалённой оболочке (`ssh host 'bash -s' <<'EOF'`), обрывается на первом
>   же таком вызове: контейнер съедает остаток. Лечится `< /dev/null` у каждого
>   `exec`, которому ввод не нужен. Обрыв выглядит как молчание, а не как
>   ошибка, — половина шагов просто не выполняется.
>
> `cf-next-app` здоров за 31 секунду, ноль перезапусков, **993 МиБ (55,4 %)**.
> Схема применена до переключения; порядок «применить, потом переключить»
> исполнен на боевой базе во второй раз за всё время.

Схему применяют **до** `up -d`, в одноразовом контейнере нового образа,
прежде чем переключить сокращение Compose (см. выше). Схема живёт внутри
образа: пока работает старый контейнер, `prisma migrate diff` в нём читает
старую `schema.prisma` и новой таблицы не покажет. С новым образом `migrate diff`
можно запустить один раз в отдельной команде, без переключения живого сервиса. Каталога `migrations`
в репозитории нет, и это не случайность: Prisma здесь никогда не вела историю
миграций, поэтому `prisma migrate deploy` счёл бы боевую базу
неинициализированной. Единственный путь изменения схемы — тот, что описан ниже:
`migrate diff`, отбор своих операторов, валидатор, точечный `psql`.
`tests/prisma-single-apply-path.test.cjs` падает, если каталог появится снова
или если где-нибудь возникнет вызов `prisma migrate deploy`.

> **`prisma db push` на production-базе запускать нельзя.** До выполнения
> разового перехода в той же базе и схеме `public` живут 29 таблиц `mastra_*`.
> На `factory.aidevteam.ru` исходные таблицы удалены 21.08.2026 после перехода
> и свежей копии; на инстансе, который перехода ещё не проходил, они на месте.
> Это своё хранилище Mastra, которым она управляет сама, и `schema.prisma` его
> больше не описывает. Восемь моделей `mastra_*` там были — `mastra_ai_spans`,
> `mastra_evals`, `mastra_messages`, `mastra_resources`, `mastra_scorers`,
> `mastra_threads`, `mastra_traces`, `mastra_workflow_snapshot`, — они попали
> туда апстримовым `db pull` в коммите `c982e30e` и удалены 21.08.2026 задачей
> `content-factory-next-ik3`. Ни одной таблицы Mastra в схеме теперь нет,
> поэтому автоматическое приведение схемы считает дрейфом их все и сносит.
> Именно это и показал предпросмотр на развёртывании 17.08.2026: команда
> удалила бы 21 таблицу `mastra_*`, пять индексов `mastra_ai_spans`, около 25
> столбцов и первичный ключ — вместе с одним нужным `CREATE TABLE`. Барьер
> `--accept-data-loss` тут не спасает: он срабатывает там, где Prisma видит
> данные, а пустую таблицу команда снесёт молча. Задача
> `content-factory-next-3tx`.
>
> Валидатор отбрасывает любой оператор, чья структурная цель начинается с
> `mastra_`, независимо от того, есть модель в схеме или нет. В отобранный файл
> они не попадают никогда. Эта защита осталась и после удаления моделей — она
> нужна на инстансе, где хранилище Mastra всё ещё лежит в базе продукта, и
> проверяется тестом с синтезированным оператором.

Поэтому порядок всегда такой: сначала `migrate diff` только читает два
источника схемы и печатает SQL; затем вы вручную отбираете только собственные
операторы; валидатор проверяет этот отбор; и лишь отдельной командой `psql`
применяет проверенный файл. `migrate diff --exit-code` возвращает `0` для
пустого diff, `2` для непустого и `1` при ошибке. При `0` развёртывание схемы
завершено: сообщите «изменений нет» и не переходите к выбору или применению.

Для удаления данных YouTube используйте [отобранную миграцию](youtube-removal-schema-apply.sql)
с таблицами `YouTubeRemoval`, `YouTubeAuthorization` и `YouTubeGrantBarrier`.
До запуска новой версии проверьте доступ рабочего приложения ко всем трём таблицам.
Перед восстановлением из старой копии примените [проверку истории удаления](youtube-removal-recovery.md).

Видео V1 и личные подписки используют тот же единственный путь применения.
Справочный SQL: [API](video-generation-v1-schema-apply.sql),
[соединения](video-subscription-connections-schema-apply.sql),
[исполнение](video-subscription-execution-schema-apply.sql),
[срок восстановления](video-subscription-recovery-deadline-schema-apply.sql).
При первом выпуске отбирать фактический diff для `InstanceAiDefaults`,
`AiProviderSetting`, `VideoPromptDraft`, `VideoGenerationJob`,
`VideoSubscriptionConnection`, `VideoSubscriptionGrant`,
`VideoSubscriptionWorkspacePolicy`, `VideoSubscriptionOAuthAttempt`,
`VideoSubscriptionRegistration`, `VideoAccessPreflight`, `VideoRouteIntent`,
`VideoSubscriptionJob`, `VideoManualAttachment`; новых enum нет.
Сначала резервная копия, SQL guard и транзакционное применение owner-ролью,
затем пустой diff и проверка runtime-прав на 11 новых таблицах. Справочные
файлы не следует последовательно накладывать поверх полного live diff:
новая таблица уже содержит `statusDeadlineAt` из актуальной схемы.

При выпуске без разрешения на расходы проверить пустые таблицы видеозаданий
и отсутствие видеоключей/включённых политик до переключения. Восстановление
сохранённых заданий запускается автоматически; выключенный registry сам по себе
не запрещает опрос ранее принятых заданий. Для проверки интерфейса не нажимать
подготовку с ИИ, подключение OAuth или запуск генерации. Подробности:
[локальный runbook и граница реальных провайдеров](video-subscription-local-acceptance.md).

Готовые точечные миграции, если требуются, лежат в `docs/operations/`:

- [`content-leads-schema-apply.sql`](./content-leads-schema-apply.sql) — две таблицы для отслеживания источников идей, включая nullable `sourceRefsJson` для чистой установки
- [`lead-story-provenance-schema-apply.sql`](./lead-story-provenance-schema-apply.sql) — только nullable JSONB-колонка `ContentLead.sourceRefsJson` для существующей схемы; применять до переключения образа с сюжетами
- [`avatars-schema-apply.sql`](./avatars-schema-apply.sql) — хранилище аватаров и их метаданные
- [`editorial-stage-schema-apply.sql`](./editorial-stage-schema-apply.sql) — редакционный этап поста enum и индекс
- [`telegram-admin-binding-schema-apply.sql`](./telegram-admin-binding-schema-apply.sql) — колонки Telegram для входа и привязки администратора
- [`roles-ai-usage-schema-apply.sql`](./roles-ai-usage-schema-apply.sql) — значение перечисления `Role` и колонка расхода по участнику; **две части с обязательным порядком между ними**
- [`user-language-schema-apply.sql`](./user-language-schema-apply.sql) — колонка `User.language`
- [`user-blocked-at-schema-apply.sql`](./user-blocked-at-schema-apply.sql) — колонка `User.blockedAt`; шаг схемы волны 04.09, идёт до переключения образа
- [`post-context-review-schema-apply.sql`](./post-context-review-schema-apply.sql) — колонки `Post.contentContextReviewedAt` и `Post.contentContextReviewedById`; шаг схемы волны «окно поста», идёт до переключения образа
- [`voice-edits-schema-apply.sql`](./voice-edits-schema-apply.sql) — правки голоса бренда
- [`integration-writing-profile-schema-apply.sql`](./integration-writing-profile-schema-apply.sql) — колонка `Integration.writingProfile`; шаг схемы волны «вход одной мыслью», применён до переключения образа 06.09.2026 (`cd636483ba0a`)
- [`brand-voice-learned-rules-schema-apply.sql`](./brand-voice-learned-rules-schema-apply.sql) — колонка `ProjectBrandProfile.learnedRules`; шаг схемы волны «решения владельца 05.09», применён до переключения образа 05.09.2026 (`da34f1a9e832`)
- [`ai-role-models-schema-apply.sql`](./ai-role-models-schema-apply.sql) — две nullable-колонки модели на роль (`AiProviderSetting.roleModels`, `AiUsageRecord.role`); шаг схемы волны «зачистка», применён до переключения образа 05.09.2026 (`dcb6eae72608`)
- [`organization-cascade-schema-apply.sql`](./organization-cascade-schema-apply.sql) — 44 внешних ключа получают `ON DELETE CASCADE`; шаг схемы волны «зачистка», идёт до переключения образа
- [`ai-text-chain-usage-schema-apply.sql`](./ai-text-chain-usage-schema-apply.sql) — девять nullable-колонок цепочки текста и расхода (`InstanceAiDefaults`, `AiUsageRecord`); применён до переключения образа 23.09.2026 (`ae55c65be5ff`)
- [`channel-plan-mode-schema-apply.sql`](./channel-plan-mode-schema-apply.sql) — `Integration.planMode`; применён вместе с предыдущим 23.09.2026 (`ae55c65be5ff`)
- [`ai-usage-possibly-billed-schema-apply.sql`](./ai-usage-possibly-billed-schema-apply.sql) — колонка `AiUsageRecord.possiblyBilled`; шаг схемы волны 15-го прохода (`tcxv`), идёт до переключения образа
- [`piece-adaptation-schema-apply.sql`](./piece-adaptation-schema-apply.sql) — `ContentPiece.kind`, `ContentPiece.brief`, `ContentDerivation.kind/title/body/mediaId` и индекс `ContentDerivation (organizationId, postId)`; шаг схемы волны «заготовка и адаптации», применён до переключения образа 07.09.2026 (`a6be7f3fbb92`)

Для сюжетов поводов выбрать из фактического `prisma migrate diff` только
`ALTER TABLE "ContentLead" ADD COLUMN "sourceRefsJson" JSONB`, сверить с
`lead-story-provenance-schema-apply.sql` и пропустить selected SQL через обычный
`validate-prisma-migration-sql.cjs --mode update --allow-table ContentLead`.
Применить одной транзакцией по процедуре ниже; повторный diff должен быть пустым
для этой колонки. Таблицы Mastra и любые другие изменения не выбирать. Старая
версия приложения игнорирует nullable поле: откат кода сохраняет колонку и её
данные. Для первого создания двух таблиц используется актуальный
`content-leads-schema-apply.sql`, отдельный `ADD COLUMN` поверх него не нужен.
Локальная подготовка SQL не доказывает его применение к production.

Список выше — это ровно то, что лежит в каталоге; сверять его командой `ls
docs/operations/*-schema-apply.sql`. Здесь значился `telegram-binding-schema-apply.sql`,
файла с таким именем нет ни одного дня, а четыре существующих не значились
вовсе — по такому списку шаг схемы либо ищут не там, либо пропускают.
Шаг данных `workspace-role-superadmin-to-admin.sql` в этот список не входит
намеренно: он не `*-schema-apply.sql`, схему не трогает и живёт со своим
порядком выше.

В образе уже есть
`scripts/operations/validate-prisma-migration-sql.cjs`. Он не подключается к
базе. Перед применением он проверяет весь diff. В режиме `update` (по умолчанию)
любой оператор не для `mastra_*` должен относиться к явно названному
собственному объекту, быть только добавляющим (`CREATE TABLE`, `CREATE INDEX`,
`ALTER TABLE ... ADD` или `CREATE TYPE ... AS ENUM`) и попасть в выбранный
файл. Таблицы называются флагом `--allow-table`, перечисления — `--allow-enum`;
оба флага повторяемы, и хотя бы одно имя — всё равно, таблицы или типа — в
режиме `update` обязательно. Одно исключение из «только добавляющий» появилось
05.09.2026 (`content-factory-next-fn33.32`): `ALTER TABLE ... DROP CONSTRAINT`
проходит, если тот же файл возвращает то же имя как
`ADD CONSTRAINT ... FOREIGN KEY`. Это единственная форма, которой в PostgreSQL
меняется правило удаления внешнего ключа; одинокий `DROP CONSTRAINT`,
`DROP CONSTRAINT ... CASCADE`, `DROP TABLE` и `DROP COLUMN` отвергаются как
раньше. Режим `bootstrap` существует только для первой
установки: в нём выбранный файл обязан содержать все non-Mastra операторы diff.
Каждый выбранный оператор должен в точности быть напечатан текущим diff.

Неназванное перечисление — отказ:

```
Prisma SQL apply guard: current migrate diff creates the enum type AiUsageMode, which is absent from --allow-enum
```

Названное впустую — тоже отказ:

```
Prisma SQL apply guard: --allow-enum Provider names a type the current migrate diff does not create
```

Асимметрия здесь намеренная: лишний `--allow-table` валидатор терпит, лишний
`--allow-enum` — нет. `--allow-table` только сопровождает оператор, у которого
и так есть таблица для сверки, а `--allow-enum` — единственный флаг, который
впускает оператор, сверять который больше не с чем. Поэтому он обязан
указывать ровно на то, что печатает текущий diff, и не может пережить свою
причину.

`bootstrap` не принимает ни `--allow-table`, ни `--allow-enum` — вместо списка
он требует от diff доказательства, что тот снят с пустой схемы: каждая
затронутая собственная таблица должна создаваться этим же diff. Поэтому блок
первичной установки, вставленный при обновлении, останавливается на первой же
таблице, которой diff не создаёт, и отправляет вас в следующий раздел, а не
работает без явного списка.

Mastra-drift игнорируется только когда структурно распознанная целевая таблица
(или для `DROP INDEX` сам индекс) начинается с `mastra_`; совпадение этого
текста в имени constraint или индекса не отключает проверку. Валидатор
отклоняет `mastra_*` в выбранном файле, `DROP`, изменения данных, неизвестные
операции и `CREATE INDEX CONCURRENTLY`: применение идёт в одной транзакции.
Переименование, изменение типа или удаление — это отдельный план миграции, не
обход этого барьера. Разрешённое перечисление ничего из этого не ослабляет:
`mastra_*` в выбранном файле отклоняется и при названном `--allow-enum`, а
`DROP TYPE` не проходит как неизвестная операция.

`ALTER TYPE ... ADD VALUE` отклоняется в обоих режимах, и никакой флаг его не
впускает:

```
Prisma SQL apply guard: current migrate diff contains ALTER TYPE ... ADD VALUE, which cannot be used in the transaction that adds it
```

Причина не в осторожности, а в PostgreSQL: значение, добавленное транзакцией,
в этой же транзакции использовать нельзя, а до версии 12 такой оператор внутри
транзакции не принимается вовсе — применение же идёт одной транзакцией.
Добавление значения в существующее перечисление — отдельный план, а не шаг
этого порядка. Вот этот план.

##### Добавление значения в существующее перечисление

Важно понимать, чем это отличается от простого «валидатор не пропускает один
оператор». Пока значения нет в базе, `migrate diff` печатает его, а валидатор,
увидев `ALTER TYPE ... ADD VALUE` **где угодно в diff**, отказывает всему diff
целиком. То есть остальные изменения этого выпуска через проверенный порядок не
пройдут, пока перечисление не приведено в порядок отдельно. Значение идёт
первым не из вежливости, а потому что иначе не идёт ничего.

Порядок — три шага, и он проверен на стенде 03.09.2026 перед боевой:

1. Снять копию базы, как того требует шаг 4 обычного порядка.
2. Применить **один** оператор `ALTER TYPE "<тип>" ADD VALUE '<значение>';`
   отдельной командой `psql` без `--single-transaction`. Валидатор здесь не
   участвует: ему нечего проверять, оператор один и он назван в этом документе.
3. Повторить `migrate diff`. Значения в нём больше нет, и дальше идёт обычный
   порядок раздела «Если изменилась Prisma-схема» для оставшихся операторов.

Применять раньше переключения образа безопасно по той же причине, что и
добавляющую колонку, и по одной дополнительной: пока значение не присвоено ни
одной строке, старый клиент Prisma его не встретит, а присвоить умеет только
новый код. Откат образа после этого остаётся однострочным — лишнее значение
перечисления ничему не мешает.

Готовый пример с обеими частями и их порядком:
[`roles-ai-usage-schema-apply.sql`](./roles-ai-usage-schema-apply.sql)
(`content-factory-next-saas.2.1`: роль `EDITOR` плюс `AiUsageRecord.userId`).

Ссылочные действия исключение не составляют: `ON DELETE CASCADE` и
`ON UPDATE RESTRICT` в описании внешнего ключа — часть определения ограничения,
а не операция над данными, и валидатор снимает их с копии текста прежде, чем
искать `DROP`, `DELETE` и `UPDATE`. Настоящий `DROP COLUMN` в том же операторе
это не прячет. До 18.08.2026 валидатор отклонял из-за этого любой внешний ключ,
то есть весь порядок ниже был неисполним; теперь на схеме этого репозитория он
принимает все 243 собственных оператора начальной установки.

#### Первичная установка: bootstrap Prisma-схемы

Этот порядок применяется только один раз — для начальной установки, когда
таблиц продукта Prisma ещё нет. Он не читает production-базу для построения
SQL: `--from-empty` сравнивает пустую схему с `schema.prisma`. Если это не
первая установка, используйте следующий раздел для обновления.

Блоки ниже пронумерованы и рассчитаны на вставку в интерактивную оболочку на
сервере. Ни один из них не завершает сессию сам: там, где надо остановиться,
команда печатает вердикт, а решение принимает оператор. Вставляйте по одному
блоку и читайте вывод перед следующим.

**Выполнить: шаги 1–3.**

```bash
# 1. Новый cf-app уже запущен на шаге 5 начальной установки.
docker compose ps cf-app

# 2. Прочитать локальную конфигурацию только в текущую оболочку и зафиксировать
#    число таблиц Mastra до изменения: то же число должно остаться на шаге 9.
set -a; . ./.env; set +a
mastra_table_count="$(docker compose exec -T cf-postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT count(*) FROM information_schema.tables
   WHERE table_schema='public' AND table_name LIKE 'mastra_%';")"
echo "mastra_* до применения: $mastra_table_count"

# 3. Напечатать read-only SQL начальной схемы внутри нового образа. Статус 2
#    означает непустой diff; 0 означает, что применять нечего.
docker compose exec -T cf-app sh -c 'node /app/node_modules/prisma/build/index.js migrate diff \
  --from-empty \
  --to-schema-datamodel libraries/nestjs-libraries/src/database/prisma/schema.prisma \
  --script --exit-code > /tmp/cf-prisma-bootstrap-diff.sql' \
  && diff_status=0 || diff_status=$?
case "$diff_status" in
  0) echo "изменений нет: применять нечего, остановиться здесь" ;;
  2) echo "diff непустой: перейти к шагу 4" ;;
  *) echo "migrate diff failed with status $diff_status: остановиться здесь" >&2 ;;
esac
```

Дальше идти только при «diff непустой». При «изменений нет» развёртывание схемы
завершено. При ошибке — разбираться с ней, а не переходить к отбору.

**Выполнить: шаги 4–5.**

```bash
# 4. Снять резервную копию базы до любого изменения схемы и убедиться, что
#    артефакт появился. Если скрипта нет — сначала раздел «Доставка
#    операционных скриптов», порядок и восстановление — в runbook
#    postgres-backup.md. Без копии дальше не идти.
/srv/content-factory-next/scripts/operations/postgres-backup.sh
ls -1 /var/backups/content-factory-next/postgres | tail -3

# 5. Скопировать diff на хост для ручного отбора.
docker cp cf-next-app:/tmp/cf-prisma-bootstrap-diff.sql /tmp/cf-prisma-bootstrap-diff.sql
```

**Сделать руками: шаг 6.** Открыть `/tmp/cf-prisma-bootstrap-diff.sql`, создать
рядом `/tmp/cf-prisma-bootstrap-selected.sql` и перенести в него в точности ВСЕ
операторы, кроме `mastra_*`. Ничего не редактировать по пути: валидатор сверяет
каждый выбранный оператор с текстом diff посимвольно.

**Выполнить: шаги 7–8.**

```bash
# 7. Вернуть отобранный файл в контейнер и проверить его. Проверка не
#    подключается к базе и ничего не применяет.
docker cp /tmp/cf-prisma-bootstrap-selected.sql \
  cf-next-app:/tmp/cf-prisma-bootstrap-selected.sql
docker compose exec -T cf-app node scripts/operations/validate-prisma-migration-sql.cjs \
  --mode bootstrap \
  --diff /tmp/cf-prisma-bootstrap-diff.sql \
  --selected /tmp/cf-prisma-bootstrap-selected.sql

# 8. Только после успешного шага 7 скопировать именно проверенный файл из
#    cf-app на хост, затем в cf-postgres и применить его одной транзакцией.
docker cp cf-next-app:/tmp/cf-prisma-bootstrap-selected.sql \
  /tmp/cf-prisma-bootstrap-selected.checked.sql \
  && docker cp /tmp/cf-prisma-bootstrap-selected.checked.sql \
       cf-next-postgres:/tmp/cf-prisma-bootstrap-selected.checked.sql \
  && docker compose exec -T cf-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
       -v ON_ERROR_STOP=1 --single-transaction \
       --file /tmp/cf-prisma-bootstrap-selected.checked.sql
```

**Выполнить: шаг 9 — проверка после применения.**

```bash
# 9. Чужое на месте, своё появилось. Первая команда обязана напечатать то же
#    число, что и шаг 2; вторая — не NULL.
docker compose exec -T cf-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT count(*) FROM information_schema.tables
   WHERE table_schema='public' AND table_name LIKE 'mastra_%';"
echo "было: $mastra_table_count"
docker compose exec -T cf-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  'SELECT to_regclass('"'"'public."User"'"'"');'
```

Если число `mastra_*` изменилось — применён не тот файл; поднимайте резервную
копию шага 4 и разбирайтесь до того, как пускать в инстанс пользователей.

Порядок проверен офлайн на схеме этого репозитория: `migrate diff --from-empty`
печатает 261 оператор, из них 18 относятся к `mastra_*`; валидатор принимает
оставшиеся 243 в режиме `bootstrap` и отвергает любой отбор, где `mastra_*`
остался.

#### Если изменилась Prisma-схема

Порядок один: схема применяется **до** `up -d`, а `migrate diff` и валидатор
запускаются в **одноразовом контейнере из нового образа** — той самой командой,
что в ремарке от 02.09.2026 выше. Порядок «сначала переключить, потом
применить» **не безопасен**: Prisma выбирает все скалярные поля модели, поэтому
новый код падает на первом же чтении `User`, если добавленной колонки ещё нет —
02.09 это сломало бы вход. Обратный порядок безопасен, потому что режим `update`
пропускает только добавляющие операторы, а старый код их не выбирает.

Ниже `<новый образ>` — тег, который собирается переключить `up -d`;
`/tmp/cf-schema` — каталог на хосте для diff и отобранного файла. Как и в
bootstrap, блоки вставляются по одному и ни один не завершает сессию.

> Этот порядок впервые исполнен на боевой базе 24.08.2026 выпуском
> `ac2c7119a887` — тремя операторами по `ProjectBrandProfileVersion`, а не
> примером ниже. Что он показал: при нуле таблиц `mastra_*` diff состоит
> только из собственных операторов, поэтому шаг 6 сводится к сверке, что
> отобранный файл дословно равен diff, а не к вычёркиванию чужого. Шаг 4
> выполнен не скриптом артефакта; причина и точный способ — в абзаце про этот
> выпуск в начале документа.

**Выполнить: шаги 1–3.**

Пример ниже описывает newsletter-выпуск и оставлен как образец разбора diff.
Та версия добавляет в `User` **четыре nullable-столбца** durable-доставки и
**два индекса**. Поля согласия `newsletterConsentAt` и
`newsletterConsentSource` уже существовали раньше и в этот diff не входят.
Точный новый набор:

- `newsletterDeliveryPendingAt TIMESTAMP(3) NULL`;
- `newsletterDeliveredAt TIMESTAMP(3) NULL`;
- `newsletterDeliveryLeaseId TEXT NULL`;
- `newsletterDeliveryLeaseExpiresAt TIMESTAMP(3) NULL`;
- индекс `User_newsletterDeliveryPendingAt_idx` по
  `newsletterDeliveryPendingAt`;
- индекс `User_newsletterDeliveryLeaseExpiresAt_newsletterDeliveryPen_idx` по
  `(newsletterDeliveryLeaseExpiresAt, newsletterDeliveryPendingAt)`.

Все изменения additive: столбцы nullable, существующие данные не
переписываются. До их применения новый backend не включать: регистрация с
согласием уже пишет pending-поле.

```bash
# 1. Новый образ должен быть уже загружен на хост (docker load), но НЕ поднят.
#    Проверить, что тег на месте, и завести каталог для diff.
docker image inspect --format '{{.Id}}' <новый образ>
mkdir -p /tmp/cf-schema && chmod 700 /tmp/cf-schema

# 2. Прочитать локальную конфигурацию только в текущую оболочку, затем
#    зафиксировать число таблиц Mastra до изменения.
set -a; . ./.env; set +a
mastra_table_count="$(docker compose exec -T cf-postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT count(*) FROM information_schema.tables
   WHERE table_schema='public' AND table_name LIKE 'mastra_%';")"
echo "mastra_* до применения: $mastra_table_count"

# 3. Сохранить предпросмотр из одноразового контейнера НОВОГО образа. Команда
#    ничего не меняет, только читает боевую базу и печатает SQL. Статус 2
#    означает непустой diff, а не ошибку.
#
#    DATABASE_URL живёт в app.env, а не в .env — с разделения 21.08.2026. И
#    `--env-file` у docker сохраняет кавычки, поэтому файл готовится из уже
#    разобранного окружения, режим 600. Прочитать .env здесь — получить пустой
#    --from-url: Prisma печатает справку, статус 1, а перенаправленный в файл
#    предпросмотр остаётся пустым и читается как «изменений нет».
set -a; . ./app.env; set +a
umask 077
printf 'DATABASE_URL=%s\n' "$DATABASE_URL" > /tmp/cf-schema/db.env
docker run --rm --network content-factory-next_internal \
  --env-file /tmp/cf-schema/db.env -v /tmp/cf-schema:/out \
  --entrypoint sh <новый образ> -c 'cd /app && node /app/node_modules/prisma/build/index.js migrate diff \
    --from-url "$DATABASE_URL" \
    --to-schema-datamodel libraries/nestjs-libraries/src/database/prisma/schema.prisma \
    --script --exit-code > /out/cf-prisma-diff.sql' \
  && diff_status=0 || diff_status=$?
case "$diff_status" in
  0) echo "изменений нет: применять нечего, остановиться здесь" ;;
  2) echo "diff непустой: перейти к шагу 4" ;;
  *) echo "migrate diff failed with status $diff_status: остановиться здесь" >&2 ;;
esac
```

Дальше идти только при «diff непустой».

**Выполнить: шаги 4–5.**

```bash
# 4. Снять резервную копию до изменения схемы и убедиться, что артефакт
#    появился. Без копии дальше не идти.
/srv/content-factory-next/scripts/operations/postgres-backup.sh
ls -1 /var/backups/content-factory-next/postgres | tail -3

# 5. Предпросмотр уже на хосте: /tmp/cf-schema/cf-prisma-diff.sql.
ls -l /tmp/cf-schema/cf-prisma-diff.sql
```

**Сделать руками: шаг 6.** Открыть `/tmp/cf-schema/cf-prisma-diff.sql`, создать
рядом `/tmp/cf-schema/cf-prisma-selected.sql` и перенести в него ТОЛЬКО точные операторы своих
таблиц. Не вставлять `mastra_*`, `DROP`, изменение типа или изменение данных.
Выписать имена всех затронутых собственных таблиц и рядом — имена всех
перечислений, которые diff создаёт (`CREATE TYPE ... AS ENUM`). На шаге 7
каждое имя таблицы идёт отдельным `--allow-table`, каждое имя типа — отдельным
`--allow-enum`. Перечисления проходят той же проверкой и тем же применением,
отдельного шага для них нет.

**Выполнить: шаги 7–8.**

```bash
# 7. Проверить отобранный файл валидатором из того же нового образа. Для
#    описанного выше newsletter diff точный и единственный allowlist-путь — User.
docker run --rm -v /tmp/cf-schema:/out --entrypoint sh <новый образ> -c \
  'cd /app && node scripts/operations/validate-prisma-migration-sql.cjs \
     --mode update \
     --diff /out/cf-prisma-diff.sql \
     --selected /out/cf-prisma-selected.sql \
     --allow-table User'

# 8. Только после успешного шага 7 скопировать именно проверенный файл в
#    cf-postgres и применить его одной транзакцией. Цепочка остановится при
#    первой ошибке копирования или psql. Работающий сервис всё это время —
#    старый образ, и он новых колонок не читает.
docker cp /tmp/cf-schema/cf-prisma-selected.sql \
       cf-next-postgres:/tmp/cf-prisma-selected.checked.sql \
  && docker compose exec -T cf-postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
       -v ON_ERROR_STOP=1 --single-transaction \
       --file /tmp/cf-prisma-selected.checked.sql
```

**Выполнить: шаг 9 — проверка после применения.**

```bash
# 9. Убедиться, что чужое на месте: число обязано совпасть с числом шага 2.
#    Команда печатает ok или mismatch и ничем не завершает сессию.
if [ "$(docker compose exec -T cf-postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT count(*) FROM information_schema.tables
   WHERE table_schema='public' AND table_name LIKE 'mastra_%';")" = "$mastra_table_count" ]
then echo "mastra_* ok: $mastra_table_count"
else echo "mastra_* mismatch: поднимать резервную копию шага 4" >&2
fi

# 10. Только теперь переключать образ: `up -d` из раздела выше. Повторный
#     migrate diff (шаг 3) после переключения обязан вернуть пустой diff.
```

Что нормально увидеть на шаге 3: `CREATE TABLE` и `CREATE INDEX` для того, что
добавила новая версия, `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` для
каждой связи, плюс постоянный шум из `mastra_*`, который не попадает в
отобранный файл. Что ненормально: `DROP` или `ALTER ... DROP COLUMN` по
**нашей** таблице, изменение типа существующего столбца. Валидатор остановит
такой файл; не редактируйте его, чтобы пройти проверку. Это значит, что база
разошлась со схемой и нужен отдельный план миграции.

Предпросмотр 17.08.2026 показал среди прочего около 25 `DROP COLUMN` и
первичный ключ, и на чьих они таблицах — не проверено: `--from-schema-datasource`
читает боевую базу, а этот порядок офлайн не воспроизводится. Если хотя бы один
из них попадёт на нашу таблицу, шаг 7 остановит всю процедуру, и это правильное
поведение. Первый прогон шагов 1–3 на сервере — read-only; сохраните его вывод
и посмотрите, что там на самом деле, до того как планировать применение.

#### Пример: две таблицы задач `rmp` и `omx`

Задачи `content-factory-next-rmp` (`UserIdentity`) и `content-factory-next-omx`
(`ProductEvent`) добавляют по таблице со связью и `onDelete: Cascade`. Если
обе приезжают одной версией, шаг 3 напечатает девять собственных операторов:

```sql
CREATE TABLE "UserIdentity" (...);
CREATE TABLE "ProductEvent" (...);
CREATE INDEX "UserIdentity_userId_idx" ON "UserIdentity"("userId");
CREATE UNIQUE INDEX "UserIdentity_providerName_providerId_key" ON "UserIdentity"("providerName", "providerId");
CREATE INDEX "ProductEvent_organizationId_createdAt_idx" ON "ProductEvent"("organizationId", "createdAt");
CREATE INDEX "ProductEvent_userId_idx" ON "ProductEvent"("userId");
ALTER TABLE "UserIdentity" ADD CONSTRAINT "UserIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductEvent" ADD CONSTRAINT "ProductEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductEvent" ADD CONSTRAINT "ProductEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

Свои здесь все девять — включая три `ALTER TABLE`, хотя они называют и `User`,
и `Organization`. Ссылочное действие `ON DELETE CASCADE` описывает поведение
нового внешнего ключа, а не удаление; валидатор это различает. Разрешение
даётся по таблице, которую оператор изменяет, поэтому `--allow-table` нужен на
`UserIdentity` и `ProductEvent`, а на `User` и `Organization` — нет:

```bash
docker compose exec -T cf-app node scripts/operations/validate-prisma-migration-sql.cjs \
  --diff /tmp/cf-prisma-diff.sql \
  --selected /tmp/cf-prisma-selected.sql \
  --allow-table UserIdentity \
  --allow-table ProductEvent
```

Пропущенное имя — это отказ, а не тихий пропуск: с одним только
`--allow-table UserIdentity` проверка останавливается на `ProductEvent`. Если
задачи приезжают разными версиями, применяйте их отдельно, каждый раз с одним
своим именем. Эти девять операторов и обе команды получены офлайн
(`migrate diff --from-schema-datamodel`) и закреплены в
`tests/prisma-schema-apply-guard.migrate-diff.test.cjs`.

Заполнение `UserIdentity` данными из `User.providerName` и `User.providerId` —
не часть этого порядка. Это запись данных, отдельный шаг владельца и отдельный
скрипт; валидатор такой SQL не пропустит и пропускать не должен.

#### Пример: Cloud-first SaaS-срез

Ветка `codex/cloud-saas-growth` добавляет три таблицы, два перечисления и две
колонки. Между схемой `main` и текущей схемой офлайновый
`prisma migrate diff --from-schema-datamodel` печатает пятнадцать собственных
операторов:

```sql
CREATE TYPE "AiUsageMode" AS ENUM ('included', 'workspace_key');
CREATE TYPE "AiUsageStatus" AS ENUM ('admitted', 'succeeded', 'failed');
ALTER TABLE "Subscription" ADD COLUMN     "includedAiMonthlyOperations" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiProviderSetting" ADD COLUMN     "usageMode" "AiUsageMode" NOT NULL DEFAULT 'workspace_key';
CREATE TABLE "PublicGrowthDaily" (...);
CREATE TABLE "PublicGrowthTrustedEvent" (...);
CREATE TABLE "AiUsageRecord" (...);
CREATE INDEX "PublicGrowthDaily_name_day_idx" ON "PublicGrowthDaily"("name", "day");
CREATE UNIQUE INDEX "PublicGrowthDaily_day_name_locale_widthRange_uiVersion_demo_key" ON "PublicGrowthDaily"("day", "name", "locale", "widthRange", "uiVersion", "demoStep");
CREATE INDEX "PublicGrowthTrustedEvent_createdAt_idx" ON "PublicGrowthTrustedEvent"("createdAt");
CREATE UNIQUE INDEX "PublicGrowthTrustedEvent_name_deduplicationKey_key" ON "PublicGrowthTrustedEvent"("name", "deduplicationKey");
CREATE INDEX "AiUsageRecord_organizationId_usageMode_createdAt_idx" ON "AiUsageRecord"("organizationId", "usageMode", "createdAt");
CREATE INDEX "AiUsageRecord_organizationId_status_createdAt_idx" ON "AiUsageRecord"("organizationId", "status", "createdAt");
CREATE INDEX "AiUsageRecord_createdAt_idx" ON "AiUsageRecord"("createdAt");
ALTER TABLE "AiUsageRecord" ADD CONSTRAINT "AiUsageRecord_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
```

Тела трёх `CREATE TABLE` сокращены здесь до `(...)`; в отбор переносится
напечатанный diff целиком, а не этот пересказ.

Все пятнадцать операторов идут в один выбранный файл, проходят одну проверку и
применяются одной транзакцией. Два `CREATE TYPE` разрешаются флагом
`--allow-enum` — по одному имени на тип, ровно так же, как `--allow-table` на
таблицу. Отдельного применения перечислений ручным `psql` больше нет, и
следить за порядком не требуется: Prisma сама печатает оба `CREATE TYPE` до
`ALTER TABLE "AiProviderSetting" ADD COLUMN ... "AiUsageMode"`, который без
типа не выполнится, а в отбор diff переносится как напечатан.

```bash
docker compose exec -T cf-app node scripts/operations/validate-prisma-migration-sql.cjs \
  --diff /tmp/cf-prisma-diff.sql \
  --selected /tmp/cf-prisma-selected.sql \
  --allow-table Subscription \
  --allow-table AiProviderSetting \
  --allow-table PublicGrowthDaily \
  --allow-table PublicGrowthTrustedEvent \
  --allow-table AiUsageRecord \
  --allow-enum AiUsageMode \
  --allow-enum AiUsageStatus
```

Успех выглядит так:

```
SQL apply guard passed: 15 explicitly selected statement(s).
```

Пропущенное имя типа — такой же отказ, как пропущенное имя таблицы: без
`--allow-enum AiUsageStatus` проверка останавливается на втором `CREATE TYPE`.
Лишнее имя типа тоже отказ, в отличие от лишнего имени таблицы; почему так —
в [начале раздела](#применение-prisma-схемы).

Если срез уже применён, а обновляется только последний ремонт (`1ii`), diff
печатает ровно один оператор — и он добавляющий:

```sql
CREATE INDEX "AiUsageRecord_createdAt_idx" ON "AiUsageRecord"("createdAt");
```

Индекс нужен удалению по retention: оно фильтрует `createdAt < cutoff` по всем
организациям сразу, а оба существующих составных индекса начинаются с
`organizationId` и такой запрос не обслуживают. Разрешение — одно:
`--allow-table AiUsageRecord`.

Правило для обоих случаев одно и то же и исключений не имеет: SQL применяется
точечным `psql` из проверенного валидатором файла и никогда `prisma db push`.

Ни один из этих операторов не применялся к боевой базе; SQL получен офлайн из
двух источников схемы. `prisma db push` на базе с данными запрещён здесь так
же, как и в начале раздела [Применение Prisma-схемы](#применение-prisma-схемы):
он снёс бы соседние таблицы `mastra_*`. Новый backend не запускается раньше
применённой схемы: коду, которому нужна отсутствующая таблица, Prisma отвечает
`P2021`.

Между запуском нового образа на шаге 1 и применением SQL на шаге 8 продукт
продолжает обслуживать пользователей. Код,
которому нужна новая таблица, до шага 8 получает от Prisma `P2021`; потребитель
обновлений Telegram в этом состоянии просто повторяет опрос каждые две секунды
и сам возвращается к работе, как только таблица появится. Не оставляйте этот
промежуток на потом.

## Откат

Сначала повторно подтвердите совместимость сохранённых данных и приостановленных
состояний по разделу текущего выпуска. Для social-factory V2 наличие старого тега
не разрешает откат после новой работы V2 или выбора нового источника API-ключа.
Неизвестное состояние не считается отсутствием новых данных; работу владельца
нельзя удалять или откатывать ради совместимости.

Только после этой проверки используйте штатный
`scripts/release/switch-host-image.sh <совместимый-тег>` с настроенным
`CF_DEPLOY_HOST` и обычной процедурой выпуска. Скрипт согласованно задаёт `CF_IMAGE`
и `CONTENT_FACTORY_RELEASE`, ждёт здоровье и сверяет реально запущенный образ и
маркер. Отдельная правка `.env` и самостоятельный `docker compose up` не заменяют
эту процедуру. Текущий образ и кандидат для отката указаны в разделе текущего
выпуска в начале этого документа.

Штатное [удержание](#после-переключения-удержать-на-хосте-только-нужное) оставляет
текущий и предыдущий образ. Если совместимого образа на хосте нет, его доставка
через `pull-image-on-host.sh` не заменяет проверку совместимости.
Локальные имена могут быть `content-factory-next:<sha>` либо
`ghcr.io/maslennikov-ig/content-factory-next:<sha>`. Следующий список служит
диагностикой наличия; переключение образа и маркера выполняет штатный скрипт:

```bash
# Два фильтра, потому что `*` в reference не переходит через `/`:
# первый ловит локальное имя, второй — имя с префиксом реестра.
docker images \
  --filter reference='content-factory-next' \
  --filter reference='*/*/content-factory-next' \
  --format '{{.Repository}}:{{.Tag}}  {{.CreatedSince}}'
```

Откат схемы базы так не работает — он требует отдельного плана.

## Проверки после развёртывания

```bash
curl -o /dev/null -w '%{http_code}\n' https://factory.aidevteam.ru/api/   # 200
curl -o /dev/null -w '%{http_code}\n' https://factory.aidevteam.ru/auth/login  # 200
# исходники под AGPL: страница и архив отвечают без всякой сессии
curl -o /dev/null -w '%{http_code}\n' https://factory.aidevteam.ru/api/public/source  # 200
docker compose ps          # пять контейнеров, приложение и Listmonk работают
docker compose logs --tail=50 cf-app
```

Значение `TELEGRAM` перечисления `Provider` появляется в базе вместе со
схемой; проверить можно так:

```bash
docker compose exec -T cf-postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c 'SELECT unnest(enum_range(NULL::"Provider"));'
```

### Пересчитать мерку похожести, не платя за модель

Дверь оператора, а не кнопка в кабинете. Кнопка была — и убрана 28.08.2026 по
решению владельца: обычный человек не обязан знать, что такое калибровка, а
голос, разобранный сегодня, снимает границы сам, в тот же разбор.

Маршрут остался, потому что положение повторится: мерку меняли уже дважды
(`character-ngrams/1.1.0` 27.08, `1.2.0` 28.08), и в день следующей смены у
работающих голосов останется калибровка, снятая прежней линейкой.

```
POST /api/content-intelligence/voice/analysis/refresh?avatar=<id>
```

Требует сессии администратора пространства (`assertCanManage` — та же проверка,
что у разбора). Делает два шага: разбор **без** обращения к модели и
перестановку штампа разбора на действующей версии. Второй шаг обязателен —
`textCheck` читает проштампованный разбор, а не свежий. Слова голоса не
меняются: тот же digest содержимого, новой версии не заводится. Меняются числа
паспорта и коридоры шкал — они пересчитываются по нынешнему корпусу.

Проверить результат:

```sql
SELECT p."name", m.metrics ? 'calibration' AS calib, m.metrics ? 'lineup' AS lineup
  FROM "ProjectBrandProfile" p
  JOIN "ProjectBrandProfileVersion" v ON v."id" = p."activeVersionId"
  JOIN "BrandVoiceMeasurement" m ON m."id" = v."measurementId";
```

Выполнено 28.08.2026 для трёх боевых голосов — `owner` (границы 0…0,25),
`avetov` (0…0,4), `britva` (0…0,75), — у всех шесть подставных в шеренге.
Голоса названы кодами: имена авторов живут только в локальном
`scripts/evidence/voice-eval/corpora.json`, который в учёт не входит.

**И повторилось в тот же день.** Выпуск `0a41c0059a4f` двинул арифметику до
`voice-calibration/1.2.0`: отрицательных популяций стало две, а допуск ложного
приёма поднят с 5% до 15% решением владельца. Проверено сразу после выката —
все три голоса несут `voice-calibration/1.0.0` и прежние границы:

| Голос | Версия калибровки | «Похоже» от |
| --- | --- | --- |
| `owner` | `1.0.0` | 0,25 |
| `avetov` | `1.0.0` | 0,4 |
| `britva` | `1.0.0` | 0,75 |

Ничего не сломано: это работающие границы, снятые прежним правилом. Но решение
владельца о мягкости до людей не дойдёт, пока каждый из трёх не пройдёт этой
дверью. Сессии администратора у выпускающего нет и заводить её ради выката
нельзя — шаг остаётся владельцу.

### Голос, собранный до 24.08.2026, надо пересобрать

Выпуск с эпиком `content-factory-next-e3y` добавляет к разбору **слепок
голоса** — мерку, которая отвечает, похож ли текст на автора. Слепок лежит в уже
существующей колонке `metrics`, схема не менялась, но у старого разбора его нет.
Пока голос не пересобран, проверка текста честно отвечает «сравнить не с чем», и
это выглядит как дефект, хотя дефектом не является.

Пересборка — обычный путь продукта, ничего особенного делать не нужно: раздел
«Контент» → голос → «Разобрать заново», принять поля, активировать. Разбор с
моделью на корпусе в полторы сотни постов занимает около семи минут и стоит 29
вызовов (28 образцов плюс сведение) — до этого выпуска было 13.

Проверить, что слепок на месте:

```bash
docker compose exec -T cf-postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  'SELECT "organizationId", metrics ? '"'"'voicePrint'"'"' AS print,
          metrics ? '"'"'postHabits'"'"' AS habits
     FROM "BrandVoiceMeasurement" ORDER BY "createdAt" DESC LIMIT 5;'
```

`localePackVersion` у нового разбора — `ru-2026-08-24`; старые строки остаются
читаемыми под своей версией, это и есть смысл пары версий на измерении.

## Bootstrap администратора инстанса

Обязательный шаг нового инстанса, и выполняется он **до** открытия публичного
трафика.

Права инстанса не выдаёт никакая регистрация.
[`resolveNewUserAccess`](../../libraries/helpers/src/auth/registration.approval.ts)
возвращает `isSuperAdmin: false` на каждой ветке, в том числе для первой
организации пустой базы: раньше первый зарегистрировавшийся становился
администратором, и это поведение убрано намеренно — на публичном инстансе
первым зарегистрируется не владелец. Отдельной bootstrap-двери в продукте
тоже нет: единственный путь — обычная форма регистрации плюс точечная правка в
базе, поэтому порядок ниже и держится на том, что адрес ещё не открыт.

`POSTGRES_USER` и `POSTGRES_DB` берутся из owner-`.env` и должны быть
загружены в текущую оболочку, как и в остальных шагах этого руководства.

1. **Убедиться, что публичный трафик закрыт.** Ingress ещё не пускает
   посторонних, либо инстанс доступен только владельцу. Пока это не так, шаг 2
   выполняет не тот человек.
2. **Зарегистрировать операторский аккаунт** обычной формой на
   `https://<хост>/auth`; `DISABLE_REGISTRATION` на это время должен быть
   выключен. При включённом `CONTENT_FACTORY_REQUIRE_APPROVAL` аккаунт
   создастся неактивным — это ожидаемо, шаг 3 включает его сам.
3. **Выдать права инстанса.** Подставьте адрес из шага 2:

   ```bash
   docker compose exec -T cf-postgres \
     psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
     -c "UPDATE \"User\" SET \"isSuperAdmin\" = true, activated = true WHERE email = 'owner@example.com';"
   ```

   Ответ `UPDATE 1` — то, что нужно. `UPDATE 0` означает опечатку в адресе:
   аккаунт с таким email не найден, и повторять команду с тем же значением
   бессмысленно.

4. **Readback.** Ровно одна строка и ровно тот адрес:

   ```bash
   docker compose exec -T cf-postgres \
     psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
     'SELECT email FROM "User" WHERE "isSuperAdmin" = true;'
   ```

   Пусто или больше одной строки — публичный трафик не открывается, пока это
   не разобрано.

5. **Открыть публичный трафик.** Только после шага 4 и остальных пунктов
   [SaaS readiness](saas-readiness.md).

Тот же шаг 3 остаётся и единственным восстановлением, если администраторов не
осталось совсем — например, единственный аккаунт удалён.

Роль `Role.SUPERADMIN`, которую самостоятельная регистрация выдаёт человеку в
его собственной организации, — это не то же самое право и никаких операторских
возможностей не даёт; разница разобрана в
[SaaS readiness](saas-readiness.md#два-разных-права-с-именем-superadmin).

## Кто попадает внутрь

Инстанс работает с открытой формой регистрации и включённым
`CONTENT_FACTORY_REQUIRE_APPROVAL="true"`: зарегистрироваться может кто угодно,
но созданный аккаунт ничего не может, пока его не одобрит администратор на
`/admin/users`. Правила режима и то, что именно он запрещает, описаны в
[Конфигурации](configuration.md#одобрение-аккаунтов).

Владелец этого инстанса получил права администратора ещё по прежнему
поведению — как первый аккаунт пустой базы. Того поведения больше нет, поэтому
на любом новом инстансе администратор появляется только шагом
[Bootstrap администратора инстанса](#bootstrap-администратора-инстанса) выше.

## Что остаётся за владельцем

1. **Вход через Telegram.** Нужен клиент Login Widget у BotFather; порядок и
   точный Allowed URL — в [Подготовке входа через Telegram](telegram-login-setup.md).
2. **Резервные копии.** Репозиторий содержит проверенный локально механизм и
   owner-only инструкцию в [runbook PostgreSQL backup](postgres-backup.md).
   Установка в `/root/full_backup.sh` либо активация systemd timer на хосте
   `<боевой хост>` ещё не выполнялась.

## Известные ограничения

- **Память.** Хост живёт на грани: свободно около 3 ГБ, и лимиты в
  `docker-compose.yaml` расставлены так, чтобы наш стек падал первым, а не
  ронял соседние сайты. Рост нагрузки потребует либо большего хоста, либо
  выноса Temporal.
- **Видимость Temporal.** Elasticsearch не запускается ради экономии памяти,
  поэтому Temporal использует SQL-видимость. Она даёт три текстовых атрибута
  поиска, два из которых заняты встроенными. Именно поэтому `organizationId` и
  `postId` объявлены как `KEYWORD`, а не `TEXT`
  ([temporal.search.attribute.ts](../../libraries/nestjs-libraries/src/temporal/temporal.search.attribute.ts)).
  Инстанс Temporal, где эти атрибуты уже зарегистрированы как `TEXT`, бэкенд
  теперь останавливает с внятной ошибкой вместо сбоя при запуске рабочего
  процесса.
- **Соседство по домену.** Продукт делит `aidevteam.ru` с другими сайтами
  владельца. Cookie сессии выдаётся на точный хост `factory.aidevteam.ru`, иначе
  её получал бы каждый из них; подробности — в
  [Конфигурации](configuration.md#регистрация-и-вход).
- **Контекст сборки.** `.dockerignore` исключает `.env`, `.env.*` и рабочее
  состояние инструментов. До 2026-08-16 этого правила не было, и `COPY . /app`
  запекал в образ `.env` рабочей копии — образ с чужими секретами уезжал на
  общий хост. Если соберёте образ из копии, где правило отсутствует, проверьте:
  `docker run --rm --entrypoint sh <образ> -c 'ls /app/.env'` должен ответить
  «No such file».
- **Почта.** `RESEND_API_KEY` **задан** — проверено на боевом 02.09.2026
  (`printenv` внутри `cf-next-app`, длина 36; значение не выводилось). Прежняя
  редакция этого пункта утверждала обратное и противоречила
  `outbound-connections.md`, где ключ записан как настроенный 19.08.2026;
  теперь оба места говорят одно.

  Писем инстанс всё равно не отправляет, но по другой причине, и её надо
  называть точно: при `CONTENT_FACTORY_REQUIRE_APPROVAL="true"` регистрация
  выходит из `routeAuth` до отправки (`auth.service.ts:125`), потому что
  выдать ссылку активации значило бы обойти одобрение. Взамен не отправляется
  ничего — `content-factory-next-vjoy`. Подтверждено 02.09.2026: две
  регистрации создали учётки в 06:58 и 07:01, а история процесса `send_email`
  обрывается 16.08.2026 — сигналов в тот день не было.

  **История.** Раньше уведомления администратору о новой заявке не было и
  ожидающие аккаунты видны только на `/admin/users`. С 02.09.2026
  `TelegramUpdatesService.notifyAdminsOfPendingApproval` существует и
  вызывается из `auth.service.ts` при создании каждой заявки на одобрение.

  **История.** Раньше почтовый путь не умел сообщать о сбое: `resend.provider.ts`
  ловил исключение в `console.log` и возвращал `{ sent: false }`, цикл повторов
  не срабатывал, а activity завершалась успешно. Отозванный или просроченный
  ключ выглядел ровно как удачная отправка. Клиент создавался на импорте модуля
  с подстановкой `re_132`, если ключа нет. С 02.09.2026 клиент строится лениво
  на первом использовании и выбрасывает `EmailSendError` при отсутствии ключа
  или при ошибке Resend; цикл повторов срабатывает на retryable ошибках.
- **Модель.** Ключи языковой модели не заданы: генерация текста и картинок
  выключена до решения владельца.
