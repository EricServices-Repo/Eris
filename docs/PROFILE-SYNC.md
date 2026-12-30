# Account sync

Signing in under Settings → Account enables account usage reporting and Eris Cloud. Automatic profile sync starts disabled for new users. Enable it separately to sync at login and once per minute. A manual sync can transfer data even when automatic sync is off. Local-model conversations may contain code and saved thinking text. Review the included projects and chats before uploading.

## Profile sync, version 2

The authenticated `GET` / `PUT /api/eris/v1/settings.php` API stores one profile per EricServic.es username. Tokens determine the owner; clients cannot supply a different owner. `me.php` reports sync capabilities and project, chat, skill, MCP, and Ollama counts. The Control Hub Eris page shows saved projects.

Apply `sql/migrations/20261104_eris_profile_workspace.sql` before deploying these endpoints. The existing `eris_profile_settings` row is retained, with LONGTEXT storage and microsecond server versions. The nginx location for settings uploads must permit 13 MB; the application rejects payloads exceeding 12,000,000 bytes without changing the existing profile.

### Request and restore contract

Send `{settings, bundle: {version: 2, userSkills, projects, chats}, clientUpdatedAt}`. Each project contains `id`, `name`, `repositoryUrl`, `createdAt`, `lastOpenedAt`, `skills`, and `chats`. `chats` at the bundle root contains conversations outside projects. Each chat contains `id`, `title`, `model`, millisecond `createdAt` / `updatedAt`, and the **complete** `messages` array. Messages retain `id`, `role`, `content`, `thinking`, `createdAt`, `agentId`, `agentName`, and `model` when supplied. Model reasoning (`reasoning`) is display-only and is not synced. Uploaded partial pages are rejected. Local image files and runtime tool state are not uploaded.

Project IDs remain stable across computers. Absolute folder paths are not stored. Repository URLs accept HTTPS and `git@host:path` metadata, without embedded HTTPS credentials or query tokens. They are never fetched by the server. Project files and Ollama model weights are not uploaded. Model connections, including Ollama endpoints and model names, and MCP server definitions remain in `settings.models` and `settings.mcp`. API key references and MCP environment values stay local; environment variable names are synced as empty placeholders.

On a new computer, Eris creates private project metadata folders, restores chats and skills, and lists the projects. Opening a restored project asks the user to select a local checkout or empty folder. Eris copies the restored chats and skills into that folder and preserves the cloud project identity. Cloning repository contents remains a user action.

### Concurrency and older clients

Pull first. Echo the exact `updatedAt` string from the response as `clientUpdatedAt` on the next push. Initial creation may omit the version. Existing rows require an exact version; missing or stale versions return HTTP 409 with the current settings, bundle, and version. Compare the full opaque string rather than converting it to milliseconds. Updates lock the owner's row inside a transaction, including simultaneous initial writes.

Older settings / skills clients remain supported. A missing bundle collection preserves its saved value; an explicitly supplied empty collection clears it on the server. Desktop restoration merges projects and chats without deleting local-only records, and preserves a more recently edited local conversation. Diverged message histories are saved as separate chats labeled “other device”. Skills are restored by ID.

### Device exclusions and deletion

Account settings let you exclude projects and individual chats on this device. Excluded records stay out of local export and import. The upload preserves previously saved server copies, including disconnected projects. Re-enable and pull before pushing changes to a previously excluded record. New records are included by default. Exclusion does not erase previously uploaded content.

For linked profiles, deleting here records a local marker. Deleting everywhere adds a versioned marker in the optional `bundle.deletedChats` array. Each contains a project identity, chat ID, digest of the reviewed conversation, deletion time and device acknowledgements. Only a matching version is removed during reconciliation. Independent edits are retained. Other devices must support these markers and the server must round-trip them. Older clients or servers may restore a conversation. Project metadata and skills have no deletion markers.

The client checks chat revisions against previously exported content fingerprints and skips unchanged uploads. Version 2 still reads a full server bundle and sends an entire envelope on change. Large uploads report the largest section. An interrupted transfer retries the envelope.

### Usage retries

Usage events are queued by account and day on disk. A stable `eventId` is retained on retry. The [reference endpoint](../cloud-agent/website-stubs/api/eris/v1/usage.php) checks event IDs while holding the store lock. Deploy compatible deduplication on the service before relying on exactly-once accounting after ambiguous network failures.

The Eris desktop changes require a new desktop build. Deploying the PHP API alone does not add project uploads to older Eris binaries.

## Usage sync

`api/eris/v1/usage.php` stores daily usage per account, authenticated with the same Bearer device token (`eseris_…`) as `me.php`. A reference stub is in [`cloud-agent/website-stubs/api/eris/v1/usage.php`](../cloud-agent/website-stubs/api/eris/v1/usage.php).

| Method | Body / query | Result |
|--------|--------------|--------|
| `GET` | `?day=YYYY-MM-DD&days=30` | `{ usage, days }` for the profile (`days` up to 90) |
| `POST` | `{ day, delta, source }` or `{ day, set }` | Merged totals for that day |

A delta carries `requests`, `inputTokens`, `outputTokens` and `cloudJobs`. The server **adds** deltas, so several devices can report the same day. `cloudJobs` counted Cloud Agent jobs, which are retired (#608); the field stays for compatibility.

The desktop queues a delta after each recorded model call and posts it debounced, keyed by the local day it was recorded, so a late retry lands on the right day. It pulls profile totals on sign-in and when Settings → Usage refreshes. If the endpoint isn't deployed, sync reports that and local usage keeps working.
