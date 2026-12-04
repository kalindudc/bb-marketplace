# Worker loop on a scratch BB server

Run `npm run test:live -- workers` with the scratch launcher’s environment. The lab uses a scripted Pi provider, a temporary Git repository and a fake `kubectl`. It does not use a real model or the main BB server.

- The Keeper hired a Smith, Warden, Ranger and Wanderer as child threads. The Smith and Warden started in new worktrees; the other two reused the Keeper’s environment. Tavern held each worker’s first fake production call. The fake executable never ran.
- The Smith created a Git commit and reported it as evidence. A Warden at that exact SHA recorded a verified verdict tied to the Smith’s thread. The two reports folded into one pending Keeper delivery.
- Tavern refused the same verdict with an untracked file in the Warden’s checkout. It also refused a verdict on the Warden’s own commit. The verdict count stayed at one.
- One scripted final failure woke the Keeper and carried the quiet Ranger in the same wake.
