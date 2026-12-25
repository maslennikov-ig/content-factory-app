# Disposable Docker volume acceptance

## honey-27yfxm

Extend honey-3351 to remaining temporary PostgreSQL and Redis checks. Scope limited to private tests, local verification and agent instructions.

- Centralize per-run ownership, verify the full ID, labels, image and mounts, handle partial startup and remove only owned disposable containers with their anonymous volumes.
- Give the parent of a timed-out native probe a unique recovery token. Use an explicit test URL or an isolated PostgreSQL instance. Remove implicit borrowing of the default development database.
- Cover the PostgreSQL 18 RAM-backed check, role fixture and local Jest startup. Add negative and concurrent ownership tests.

## Verification

- 16 Jest ownership checks passed including 12 tests also run with node:test. Five additional focused native-process and image contract tests passed. Python InputGuards passed 5/5. Syntax passed for 15 CJS files.
- Real isolated local Docker checks verified PostgreSQL and Redis collisions, borrowed test URLs, cleanup after a child timeout and continued availability of a concurrent sibling. All pre-existing volumes survived.
- Hard-killing the parent too or losing daemon access can still prevent teardown. No global sweeps, full suite, public export, build or deployment.

docs-reviewed: updated project instructions and test lifecycle guidance.
graph-reviewed: no-change-needed for the isolated test lifecycle.
cleanup_status: verified. Temporary Docker resources were removed. The linked source checkout is retained until integration. No pre-existing databases, preview containers or unrelated worktrees were cleaned.
