# Content Factory handoff — 4 December 2026

## Stage 1 multiplatform MCP publishing rollout (4 December 2026)

Production serves public `b70ad1b96af8` from private `d98d682046a8`
(`honey-wzcaya`: `honey-qmduil`, `honey-qekobj`, `honey-fww0s0`, `honey-rbgcva`,
`honey-i1qjj5`; PRs `#1302`–`#1305`). Registry digest is
`sha256:868002f19915ad2ee798c5dbf9a02778bbe34eefb501556aca1a8d4ee6a0712f`.
Hosted [Build](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47350051087)
and [CodeQL](https://github.com/maslennikov-ig/content-factory-app/actions/runs/47350051116)
passed cleanly.

`cf-next-app` and all three PM2 processes are healthy with zero restarts, worker
`/health/status` returned `ok`, `prisma migrate diff` was empty before and after
switching, `/api/public/source/archive` matched SHA-256 `d7e95b20...` (`16,709,033`
bytes), `HEAD /api/mcp-media/pull/invalid-token/test.mp4` returned `404` without
redirect, and `POST /api/mcp-media/upload` returned `403`. `retain-host-artifacts.sh`
kept `84de6e1039f0` as rollback. Owner still needs to wire live OAuth credentials
in `/srv/content-factory-next/app.env` and verify Cloudflare WAF / domain rules
for Meta/TikTok pull URLs before live social publishing.
[Release record](../docs/operations/production-deploy.md#current-release-b70ad1b96af8).

## Telegram confirmation in Codex (19 November 2026)

Production serves public `84de6e1039f0` from private `cca17f80d`
(`content-factory-next-9iy7`, release `content-factory-next-frcq`).
The ready-post MCP preview returned its 24-hour one-use approval window
on the production server. Existing ten-minute approvals retain their
original expiry. Local workspace photos use `media_prepare_photo`.

The running container and three PM2 processes are healthy with zero
restarts. The worker returned `ok`, the served source archive matched
the release hash and the database preflight returned zero SQL lines.
The rollback tag is `cd2f0b72d654`.
[Release record](../docs/operations/production-deploy.md#current-release-84de6e1039f0).

## Telegram Rich Message layout (18 November 2026)

Production serves public `cd2f0b72d654` from private `72efe2739d6e`
(merged PR #1297). The release adds native Rich HTML and positioned
workspace media via the MCP tool's 1-based `media_N` slots. Approval binds
the exact HTML and ordered attachments. The canonical Telegram guide and
its managed copy merged in Articles PR #2 and AiDevTeam PR #348.

Build and CodeQL passed on the exact public commit. Production is healthy
with zero restarts and reports worker status `ok`. The running image
contains the updated MCP capability and an authenticated read through the
connector succeeded. The tool description already loaded by the current
chat still showed the earlier schema. No Telegram publication or client
rendering was exercised. The verified rollback is `85b4b5501112`.
[Release record](../docs/operations/production-deploy.md#current-release-cd2f0b72d654).

## Windows cutover (16 November 2026)

The primary Windows checkout is `C:\Users\masle\code\content-factory-next`
on private `main` at `996cab32bab9`. Begin with [START-WINDOWS.md](../START-WINDOWS.md)
and load the project's Windows Node 22.23.2 and pnpm 10.6.1. The checkout
comes from a fresh GitHub mirror. Git Credential Manager sign-in is needed
for direct access from Windows. Frozen pnpm install, Prisma Client
generation, 13 repository-address checks and native bcrypt passed. The full local application and native
Beads connection still need a Windows smoke when they are needed.

Production serves public `85b4b5501112` from private `b67ee51bf620`. The
private tip differs from that source in two documentation files. The
running container was healthy with zero restarts. Its API, login, worker
and source archive checks passed. Build and CodeQL passed for the exact
public commit. GitHub issues #1290 and #1292 are closed.

The encrypted Content Factory package in
`%USERPROFILE%\ContentFactory-Migration-20261115\MC2-ContentFactory-Windows-20261116`
preserves the local history, working copies and both stashes. A native
Windows restoration of Social Factory worktree `w001` recovered its SHA,
45 commits outside main, the local patch, both stashes and 40 matching
files. The additional encrypted WSL delta preserves newer orchestration
files. The same transfer folder has the archive checksums and instructions.
Windows age and tar opened the encrypted project package.

Keep the full snapshots and the Windows-side `WSL-Retirement-2026-11-15`
folder for historical artifacts and local database recovery. The Content
Factory check does not decide whether the whole Ubuntu distribution can
be retired. Other projects still have active WSL work.

## Telegram rich posts and local photo transfer

`content-factory-next-bqc9` is implemented on `codex/telegram-rich-mcp`.
`telegram_publish_ready` accepts an ordered list of up to ten owned photos
and supports a classic album caption or one Telegram rich message with
headings, lists and a photo collage. Existing one-photo calls remain supported.
The confirmation binds the destination, format, text and ordered photos.
`media_upload` can reserve a two-minute multipart upload using a local proof
and photo digest. The existing picker remains available.

Verified 192 focused tests, the backend and worker builds, the stored HTML
path and real multipart transmission to a loopback Telegram endpoint.
The MCP SDK tests cover direct upload, authorization, checksums and replay.
Production serves public `85b4b5501112` from private `b67ee51bf620`.
The exact Build and CodeQL passed. API, worker, source archive, image identity
and zero-diff Prisma checks passed after switching. The connected OAuth MCP
advertises rich publishing and direct photo upload. Both authorized photos
were uploaded and checked by SHA-256. The owner confirmed the exact post.
The same MCP request returned `PUBLISHED` for
[Telegram message 317](https://t.me/maslennikovigor/317). The public Telegram
widget confirms the message and directs readers to the app for rich rendering.
[Release record](../docs/operations/production-deploy.md#current-release-13-november-2026-85b4b5501112).
[Operator instructions](../docs/operations/mcp-connect.md#опубликовать-готовый-пост-в-telegram).

Current stage id: heygen-release-20261111

## Release verification

Task `content-factory-next-2vi4` runs the optional local complete suite with four
concurrent Jest shards, each with its own disposable PostgreSQL and Redis.
It verifies native discovery, coverage, JUnit and cleanup before the single
Node and Python runs.

Production builds and image publication use the verified Build artifact for the
exact public checkout. Calendar CI and the pre-switch CodeQL check still apply.
The importer was exercised against public Build `43238459016` for the existing
production source. [Release procedure](../docs/operations/production-deploy.md#обновление-версии).

The complete local run at `846869c222ab` passed 16,857 Jest tests in 958
suites, 351 Node tests and 51 Python tests. The four Jest processes started
within 6 ms, used eight distinct loopback ports, and removed their containers
before Node and Python ran. Jest took 16m 18s versus 59m 42s for the previous
sequential release on this machine. The complete local receipt took 16m 54s.
The first parallel attempt hit the added 4 GiB heap limit. The passing run
inherited the existing Jest heap configuration. The changes entered private `main` at `44af89093fc9` and shipped as public `f7eca4e83263`.

Production Build `43260294023` and CodeQL `43260293548` passed for the
deployed public commit. The hosted artifact supplied the receipt for both
image gates. Four ordinary Jest shards, two calendar shards and one aggregate
suite ran on GitHub, with zero new local complete-suite runs during rollout.
The serving digest, API, login, worker, schema and source archive were verified.
The previous image `2c59cd8ab84a` is available for rollback.
[Production release](../docs/operations/production-deploy.md#current-release-12-november-2026-f7eca4e83263).

## Ready Telegram post through MCP

`content-factory-next-u76d` was delivered at public `2c59cd8ab84a` from private
`b4c57fa52b30`. The exact release suite, public Build and CodeQL passed.
The running digest, API, login, worker and source archive matched the release.
The schema comparison was empty on both sides of the switch.
[Production release](../docs/operations/production-deploy.md#previous-release-12-november-2026-2c59cd8ab84a).

The authorized Fable and Carbon post with its approved cover and formatting
was published through the live OAuth MCP tools. The provider reported
`PUBLISHED` with a Telegram message URL. The private delivery record holds the
channel and receipt. That rollout retained `688ea5901796` as its rollback image.

## Production history

Production stage id: heygen-release-20261111

The scoped reader cache hashes the exact query. This preserves leading
whitespace and date qualifiers after a common 5,000-character prefix.
Release task `content-factory-next-u7zd` / HONEY-6459.
[GitHub mirror](https://github.com/maslennikov-ig/content-factory-next/issues/1292).

The previous HeyGen release remains part of the release history.
[HeyGen release](../docs/operations/production-deploy.md#previous-release-11-november-2026-71d44fed1588).

Release task `content-factory-next-ekqe.22.5` / HONEY-6420.
[HeyGen delivery record](stages/heygen-release-20261111/summary.md).
The owner confirmed acceptance of the HeyGen epic after delivery.
[HeyGen epic](https://github.com/maslennikov-ig/content-factory-next/issues/1280).
The preceding Postiz release and its guarded schema backup and apply are recorded
under `content-factory-next-2fcd` / HONEY-6368.
[Postiz delivery record](stages/release-preparation-20261108/summary.md#production-delivery-and-cleanup--11-november-2026).

The release-owned diagnostics, build clone and test fixtures were removed.
The original owner preview and other dirty worktrees hold independent work or
private material. Both canonical checkouts retain their local hook overrides.
The historical reader branch remains available. Its task was delivered through
the accepted alternative on `main`.
[Reader task](https://github.com/maslennikov-ig/content-factory-next/issues/1015).

## Explicit defers

New paid provider calls, account changes and live social publication require
separate scope. The deferred HeyGen speech-markup task stays outside the
accepted epic. [Deferred task](https://github.com/maslennikov-ig/content-factory-next/issues/1282).

## Next recommended

Next stage id: none

Recommended action: Select the next scoped task in Hoba.

## Starter prompt for next orchestrator

Use $orchestrator-stage for the next selected Hoba task. Start from the
production release record and preserve the owner preview and rollback image.
