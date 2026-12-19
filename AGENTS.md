# OTSUKI development instructions

- Runtime: Node.js 22.13+ built-in HTTP and SQLite. No dependencies.
- Maintain the four menus: 成績参照, 成績登録, STATS, 設定. Mobile-first entry.
- Clubs inherit defaults only when a session is created. Session rule snapshots must never change after any round exists.
- A club has at most one open session. Internal table round sequence numbers auto-increment and are never reused; displayed round numbers are contiguous per table after deletion. Closing the last table closes the session. Closed rounds cannot be changed until reopening the session/table through settings.
- Chips are per participating person and session, independent of table and round. Store cumulative net chips; never double-count round chips.
- No login per original requirement; all exposed write APIs are accessible. Use input validation, non-destructive correction history, same-origin JSON, and do not store secrets or personal data in Git.
- Production only: main -> mahjong-production. The former mahjong-preview project, branch and data volume are legacy migration sources only; do not deploy preview or reopen its public route. Never delete volumes or modify unrelated OMV services.
- Run npm test, node --check public/app.js and bash -n ops/omv-deploy.sh. MVP testing: user authorized direct main deployment after local tests and successful CI; preview deployments are discontinued. Back up before schema migration. The v1->v2 startup migration creates an online SQLite snapshot and preserves internal IDs.

- Public product name: OTSUKI. Production URL: https://otsuki.okayu-llc.jp/. Keep existing mahjong repository name, deployment project names, database filenames and volume names to preserve compatibility; no migration or volume rename for branding.
- Historical Excel import is explicitly authorized by the user now. Do not commit actual records to Git. Review source workbook rules and dry-run reconciliation before touching production.

- Member numbers are global unique four-digit strings; reserve 0001–0032 for the historical roster. Keep internal member IDs stable; any remapping must be an explicit same-group roster import. No real workbook or prepared JSON in Git.
- Group rules: apply the supplied 2025/6/28 house rules to the group 麻雀2026 (including full-width digits), and permit editing. Table score rate and east/east-south type may be set before recording; chip rate is fixed for the session by user decision.
- Delete only after explicit server-side confirmation text 「削除」. Preserve archive snapshot and numbering counters. Never modify other users/groups outside the selected deletion scope.

- 成績参照: 選択中の会の開催中会期が最優先、なければ最新1会期、未開催なら成績パネルなし。過去全開催回・半荘明細はSTATSから参照する。成績参照の会期選択リストは表示しない。
- 公開URLは必ずproduction側へ接続し、preview公開・開発デプロイは廃止する（2026-12-19）。両環境への入力実績があるため、docs/production-cutover.md に従い、両DBをバックアップ・照合して統合し、競合は原本確認する。今の公開URLの接続先だけを変えたり、既存DBを上書き・消去したり、PREVIEW表示だけを隠したりしない。

- 会期は開催中 → 全卓スコア締め → 全参加者精算済み → 精算締め完了。精算締め済みはAPIで編集、再開、削除（親の一括削除を含む）を拒否。精算メモは任意、残額は卓ごとの換算額と会期チップに基づく。スコア締め解除時は精算記録を操作履歴へ退避し再チェックを求める。既存の閉鎖済み会期・過去成績は精算済みと推定しない。
- 成績参照では最新のスコア締め済み会期の精算が可能。過去の精算はSTATSから参照し、未精算の過去会期のみ設定から精算可能（次の開催回を始めても取り残さない）。新規半荘は有効会員のみ選択可。既存半荘訂正では元の無効会員を保持できる。無効化しても成績・精算は保持する。
- v4 DB migration: additive columns + settlements table, online pre-v4 backup; no historical payment inference. Keep the production-cutover safety procedure.
- 移行原本の各人累計が利用者確認済みで、対象の累計PT・換算額がともにゼロの場合のみ「原本確定」可。半荘順位の推測はしない。原本確定分は累計PTと換算額だけに加算し、平均PT・個人半荘数・順位統計は確実な半荘のみ。原本の数値・識別子は保存する。精算締め済み会期は原本確定も不可。

- 卓名は表示時に内部の卓番号を付けず、設定した名前のみ（未設定は英字＋卓）。卓名変更は開いている卓のみ、卓のID・採番・成績・レートを保持する。成績登録は卓選択と半荘入力を最上部へ、入力中は点数合計のみ、続いて選択中の卓の半荘別PT履歴（昇順・換算額や全卓合計なし）。卓追加・操作・チップ・締め・ルールは折り畳む。

- v6: 新規・訂正半荘の最終PTは整数。素点は五捨六入、トップで端数調整し合計0。既存半荘と原本取込は従来の計算方式を保持。DB起動時にpre-v6バックアップを作成。

- 成績登録の新規入力方式は最終PTを初期値とし、以後は端末ごとの最後に選択した方式を記憶。最後に使用した卓は会期別に端末内で記憶。四麻は先頭3人の点数が入力済みで4人目の点数欄が空白の場合だけ4人目を合計から補完する。手入力済みの第4点数は上書きしない。三麻は補完しない。

- 成績登録の半荘履歴は1半荘につきコンパクトな1行（狭い画面では各参加者の名前とPTを上下に配置）。行タップで訂正・変更履歴・取消・削除などを展開する。

- スマホでマイナス記号を入力できない場合に備え、半荘点数と会期チップの各欄に±の符号反転ボタンを設ける。空欄は空欄のまま、点数合計は即時更新。

- 成績参照のランキングではチップあり会期にチップ枚数を符号付きで表示する。合計額は卓レートによる点数換算＋会期チップ×会期のチップレート（麻雀2026の標準は200円/枚）。チップを二重計上せず、過去会期のレートは変更しない。
