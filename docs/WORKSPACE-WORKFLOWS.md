# Workspace workflows

## Review changes before applying them

Choose **Preview edits in worktree** in chat for a Git workspace with a checked-out branch and an existing commit. The job has a separate checkout. A worktree shares the repository and may share dependencies. It does not sandbox commands. Review command permissions before running a job.

After the job finishes, choose **Review individual edits** in the agent inbox. The comparison uses the common ancestor, the destination on disk and the job checkout, including pending edits. Choose files or individual regions. Unselected regions keep the destination contents. You can edit the merged text before applying it. Cancel leaves the destination files alone. The worktree and branch stay available after a selective apply. Commit the selected changes in the destination through the normal Git workflow.

Renames appear as a deletion and creation. Select both to move a file. The preview lists skipped files. Binary data, symlinks, executable changes, paths outside the workspace, excluded files and files above 1.5 MB may require manual integration. Large comparisons collapse to a single region. An editor save conflict uses the same view with the opened text as its base. If the destination changes during review, refresh the comparison.

For a complete committed branch, refresh the diff and choose **Merge and verify**. Eris asks before running project checks in a trusted workspace. It records the destination commit separately from the job's original evidence. A skipped, failed or stale check retains the checkout. Check the recorded revision before relying on a previous result. A failing check leaves the merge in place. Use the repair draft to start a follow-up task.

## Search and test

- In **Search**, text and file matches appear in batches. Extend the initial 400-result scan up to 4,000. **Replace literal text across files** uses a separate scan with include and exclude globs. It refuses an incomplete file list at 8,000 files. Narrow large previews to 250 files and four million characters. Accepted replacements share one undo checkpoint.
- Open chat search and expand **Search all saved chats**. Filter local conversations by project, thread, date or author. Project hits load the matching page. Chats outside projects open as read-only messages. Deleted and excluded chats and forgotten messages are omitted. Searches send no text to models.
- Open **Debug** and expand **Test explorer** to discover Vitest files and statically named cases. Run the root suite, a file, a case by line, or failed cases. Dynamic cases may require a file run. The nearest package provides the working directory. Eris uses an installed Vitest and prompts before executing code. Results are marked stale when source changes or the revision cannot be established.
- In a paused debug session, use F10 to step over, F11 to step into, and Shift+F11 to step out. The debugger displays the adapter's source filename and line.
- In **Git**, refresh the GitHub panel to see issues, branch pull requests, local HEAD checks and repository alerts. Open findings or draft a repair for review. The first ten failed Actions jobs can show step names when accessible. GitHub permissions determine which categories can be read. Data is limited to 1,000 records per category. Secret values and job logs are excluded.

## Offline operation

In **Settings → General**, save offline mode and restart Eris. This device preference applies to every workspace. Installed GGUF models and providers on localhost, 127.0.0.1 or IPv6 loopback remain available. External requests, downloads, updates, Git, unrestricted host commands, test launches and external tool processes are disabled. Local text search uses the built-in scanner. Independently running loopback services have their own network policies.

## Incremental profile sync

The desktop advertises `X-Eris-Accept-Profile-Delta: 1` on the settings GET. A service can opt in by returning a version 2 bundle, `profileDeltaVersion` equal to 1 and a nonempty `profileRevision`. Older endpoints retain full PUT uploads and the 12,000,000-byte limit. The service is maintained separately.

A negotiated PATCH carries `profileDelta` with version 1, the base revision and an ordered list of changed records. Each key is a JSON array encoded as a string. Project IDs scope chats and skills. The empty project ID identifies user-level records. The previous digest uses the earlier record's UTF-8 JSON representation. A null previous digest indicates creation. A null value indicates removal. The service must compare the base revision and previous digests and apply the entire change atomically. A conflict must return the newer profile for reconciliation.

Transfers above 1 MiB use zero-based `profileDeltaPart` envelopes. The service must stage all parts by account, base revision and transfer digest, deduplicate idempotency keys, verify the assembled bytes and publish only the complete transfer. Each part carries base64 data, index, total, version and transfer digest. The client retries transport failures and HTTP 502, 503 or 504 once with the same key. It never downgrades a failed PATCH to a PUT. The last response has the normal settings response shape.

## Local validation

Run `node scripts/benchmark-code-vectors.mjs` for the disk-backed 96-document warm cache comparison. It checks identical output and zero warm misses before reporting timings. It excludes model inference. The existing agents profile includes `tests/workspace-workflows.test.ts`. Renderer acceptance lives in `checks/ux-renderer.tsx` and debugger coverage in `tests/ide-capabilities.test.ts`.
