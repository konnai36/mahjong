# OTSUKI development instructions

- Runtime: Node.js 22.13+ built-in HTTP and SQLite. No dependencies.
- Maintain the four menus: 成績参照, 成績登録, STATS, 設定. Mobile-first entry.
- Clubs inherit defaults only when a session is created. Session rule snapshots must never change after any round exists.
- A club has at most one open session. Table round numbers auto-increment and are never reused. Closing the last table closes the session. Closed rounds cannot be changed until reopening the session/table through settings.
- Chips are per participating person and session, independent of table and round. Store cumulative net chips; never double-count round chips.
- No login per original requirement; all exposed write APIs are accessible. Use input validation, non-destructive correction history, same-origin JSON, and do not store secrets or personal data in Git.
- Preview branch -> mahjong-preview; main -> mahjong-production. Separate Compose projects, ports and SQLite volumes. Never delete volumes or modify unrelated OMV services.
- Run npm test, node --check public/app.js and bash -n ops/omv-deploy.sh. Test preview before merging main. No migrations without backup and explicit review.

- Public product name: OTSUKI. Production URL: https://otsuki.okayu-llc.jp/. Keep existing mahjong repository name, deployment project names, database filenames and volume names to preserve compatibility; no migration or volume rename for branding.
- Historical Excel import is a post-MVP task. Do not import or commit actual records before MVP acceptance. Review source workbook rules and dry-run reconciliation before touching production.
