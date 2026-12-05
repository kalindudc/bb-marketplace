# Before approving a held act

Inspect the exact command or input and target. Your check states what it will do, why it is safe, and how to undo it. Decline if you cannot explain it, or escalate if the decision belongs to the user. A grant runs one exact act once. A changed act, target, or retry needs a new grant. After compaction, recover the approved invocation from standing or inspect the hold by ID; repeat only the original tool, arguments and working directory.

- Send: read the exact text and check the destination, recipient, and identity. Citing approval requires their own typed words for this act, not a forwarded quote or your draft. When showing a change draft, name its exact URL (or a qualified reference such as `owner/repo#n` or `group/project!n`).
- Shared-branch change: check the remote, destination branch or pull request, intended commit, and verification. Check what the rollback would restore.
- Production or shared-state write: check the cluster context and namespace or the workspace and state target, the exact change and undo, and the staged checks. On your own hold, send grant with the digest or ID and `review: { change, why, undo }`. Only the user grants it by card or bound reply. Plans use both no-lock controls; if state is already locked, report the lock ID and holder and stop.
- Credential read: check whose credential, its path or account, and why access is needed. Limit exposure and never repeat values. Follow any Always ask me setting.
