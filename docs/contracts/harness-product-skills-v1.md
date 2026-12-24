# Harness product skills v1

The knowledge platform is the control plane for product skills. Harness never opens the platform database or storage. It calls the versioned `/v1/skills/*` HTTP surface with the existing signed DeepSeek account assertion and `X-Workspace-Id` team context.

## Scope and states

Market releases are immutable catalog records. Installations and personal skills belong to one active account in one team. A personal skill is visible only to that account in that team.

A market skill moves through uninstalled, installed-and-disabled, and installed-and-enabled. Enabling an uninstalled skill installs it. Uninstall is accepted only while disabled and leaves the market release intact. Validated uploads and generated personal skills are persisted enabled atomically; delete is accepted only while disabled and removes their stored files while retaining an identifier tombstone that denies old Session bindings.

All mutations carry the observed integer version. A stale version returns `SKILL_VERSION_CONFLICT`. A delete or uninstall of an enabled skill returns `SKILL_ENABLED`; clients may gray out the action, but the server remains authoritative.

## Package validation

One request contains one personal skill. Accepted input is a flat Markdown skill or a directory with a root `SKILL.md`. The directory may contain regular text references, assets, or scripts. Paths are relative, unique, and cannot escape the package root. Limits are 100 files, 1 MiB per file, and 5 MiB decoded total. `SKILL.md` requires valid YAML frontmatter with a kebab-case `name` and a description of 3 to 2000 characters.

Skill scripts never carry permissions in metadata. Harness materializes files as read-only resources; execution, network access, and writes remain governed by the current Session sandbox and approvals.

## Session resolution

Harness stores immutable references containing skill id, source kind, content version, and display name in its Session log. Before each model step it posts those references to `/v1/skills/resolve`. The response contains only currently enabled and accessible versions plus a list of revoked ids. Disabling, deleting, uninstalling, losing team membership, or exceeding a pinned version revokes future model input.

The browser exposes only the skill id to the platform UI. A typed parent-frame action requests a fresh Session and passes the immutable reference; Harness validates it with the same resolve endpoint before committing the Session binding. Cross-origin messages are accepted only from the configured platform origin.

## Creation

Harness exposes `product_skill_submit` to the model. The tool converts UTF-8 file content to the upload representation and calls `POST /v1/skills/personal` with `source: generated`. No record appears until platform validation and persistence both succeed. A successful generated skill is returned enabled and becomes available to the Session catalog.

## Managed native skills

`POST /v1/skills/market/sync` accepts service-authenticated immutable definitions from Harness. Each entry carries a stable origin key, delivery mode, default-install policy, display metadata, category, complete resource files, and a content digest. Synchronization is idempotent for an unchanged digest and increments the source version only when the content changes.

Default-installed entries receive one account-and-team installation record when first observed. Turning an entry off updates that record; uninstalling it leaves an installation tombstone, so catalog refresh never reapplies the default. `POST /v1/skills/market/access` returns whether each native name may enter a Session catalog. Unmanaged native names remain allowed; a managed name is allowed only while its relation is installed and enabled.

The original Harness provider remains responsible for loading bundled skills and their side effects. `office` therefore continues to activate its document tools, while bundled resources and version eligibility are governed by the platform relation.

## Market management

`POST /v1/skills/market/install` atomically installs and enables a market skill. Closing an installation uses the ordinary toggle action; uninstall remains valid only while disabled. `GET /v1/skills/detail` returns the current card plus sanitized public instructions extracted from the root `SKILL.md`. `GET /v1/skills/selectable` merges installed-and-enabled market skills with enabled personal skills for the composer picker.

Personal upload accepts complete JSON-normalized folders or a Base64 ZIP under `archiveBase64`. ZIP extraction occurs on the server, supports one optional common root directory, and applies the same file-count, decoded-size, path, symlink, YAML, and single-root validation as directory upload.
