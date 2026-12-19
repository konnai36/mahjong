# OTSUKI development instructions

- Runtime: Node.js 22.13+ built-in HTTP and SQLite. No dependencies.
- Maintain the four menus: 成績参照, 成績登録, STATS, 設定. Mobile-first entry.
- Clubs inherit defaults only when a session is created. Session rule snapshots must never change after any round exists.
- A club has at most one open session. Table round numbers auto-increment and are never reused. Closing the last table closes the session. Closed rounds cannot be changed until reopening the session/table through settings.
- Chips are per participating person and session, independent of table and round. Store cumulative net chips; never double-count round chips.
- No login per original requirement; all exposed write APIs are accessible. Use input validation, non-destructive correction history, same-origin JSON, and do not store secrets or personal data in Git.
- Preview branch -> mahjong-preview; main -> mahjong-production. Separate Compose projects, ports and SQLite volumes. Never delete volumes or modify unrelated OMV services.
- Run npm test, node --check public/app.js and bash -n ops/omv-deploy.sh. MVP testing: user authorized direct main deployment after local tests and successful CI; preview remains optional. Back up before schema migration. The v1->v2 startup migration creates an online SQLite snapshot and preserves internal IDs.

- Public product name: OTSUKI. Production URL: https://otsuki.okayu-llc.jp/. Keep existing mahjong repository name, deployment project names, database filenames and volume names to preserve compatibility; no migration or volume rename for branding.
- Historical Excel import is explicitly authorized by the user now. Do not commit actual records to Git. Review source workbook rules and dry-run reconciliation before touching production.

- Member numbers are global unique four-digit strings; reserve 0001–0032 for the historical roster. Keep internal member IDs stable; any remapping must be an explicit same-group roster import. No real workbook or prepared JSON in Git.
- Group rules: apply the supplied 2025/6/28 house rules to the group 麻雀2026 (including full-width digits), and permit editing. Table score rate and east/east-south type may be set before recording; chip rate is fixed for the session by user decision.
- Delete only after explicit server-side confirmation text 「削除」. Preserve archive snapshot and numbering counters. Never modify other users/groups outside the selected deletion scope.
