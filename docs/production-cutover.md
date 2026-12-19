# 公開環境の本番切替（OMV）

公開URL `https://otsuki.okayu-llc.jp/` は本番 (main、APP_ENV=production) に固定する。プレビューは別URL `https://otsuki-preview.okayu-llc.jp/` (preview、APP_ENV=preview) に割り当てる。現在、既存の公開URLがpreviewコンテナを参照しており、そこには実データが登録済み。単純にDNS/Tunnelだけ変更すると実データが見えなくなるため、下記を実施する。

## 方針

- 既存の本番・プレビューのコンテナ、ポート、ボリューム、DBパス、Cloudflare Tunnel ingressを現地で確認する。既定値はpreview=8897、production=8898。ただし実設定を優先。
- 既存公開環境に登録した会員32名、過去14開催回231半荘（要確認5）、現在の会期を維持する。以降に利用者が登録したデータも含めるため、過去に作ったJSONを再取込して置き換えてはならない。
- バックアップを取り、既存の本番DBに業務データがある場合は上書きせず停止。手動照合・統合を行う。どのデータボリュームも削除しない。
- 受付停止が必要な短い作業時間を調整し、切替中の新規入力を止める。Cloudflareの切替後に本番への登録を再開する。
- バックアップ/SQLiteデータ本体をGitHubへ登録しない。
- `PREVIEW` の文字を隠すだけでは本番切替とみなさない。アプリの /health に含まれる environment と version で確認する。

## 1. デプロイと調査（読み取り・非破壊）

OMVで実行。ポートは実際の `/etc/mahjong/*.env` とTunnel設定を確認する。

```sh
sudo systemctl list-timers 'mahjong-deploy@*'
sudo docker ps -a --filter label=com.docker.compose.project=mahjong-preview
sudo docker ps -a --filter label=com.docker.compose.project=mahjong-production
sudo systemctl start mahjong-deploy@production.service
curl -fsS http://127.0.0.1:8897/health
curl -fsS http://127.0.0.1:8898/health
```

両方でバージョン0.2.2以上、production側の `environment=production` を確認。
各アプリコンテナの実マウントを `docker inspect` で検証し、DBファイルの位置とボリュームが別々であることを確認。

## 2. 受付を停止して最終バックアップ

- 作業中は両環境の自動タイマーを停止し、デプロイサービスが動作中でないことを確認。
- 両方のSQLiteデータを安全な別領域へバックアップする（deployment.md §4）。稼働中の単純なファイルコピーは行わない。最終の本番移行用スナップショットは、公開側への全ての書込みを停止した後に取得する。
- 元の両DBは `PRAGMA quick_check` と `PRAGMA foreign_key_check` を検証。件数を取得（user_groups, members, clubs, sessions, game_tables, rounds, results, chip_adjustments, historical_round_sources, deletion_log, revisions）。
- 本番DBに業務レコードが1件でも存在する場合、自動上書きしない。内容を比較して操作者の判断を得る。
- 元のDBもそのまま保存し、最終バックアップのハッシュを控える。

## 3. 本番DBへの移行

- 本番コンテナを停止し、preview側の最終SQLiteスナップショットを、本番コンテナの独立したボリュームに復元する。復元前の本番DBとWAL/SHMは退避して保全し、停止中にファイルを切り替える。コンテナのユーザーの所有権・パーミッションを保つ。
- 本番を起動し、/health の environment がproductionであること、DBの件数・整合性・内部ID・会員番号・開催中の会期が元と一致することを確認。要確認5半荘も保持する。失敗したら公開側を切り替えず、バックアップから復旧する。
- 公開側の実データが変わる時間を最小にし、両環境へ同時書込みが行われないようにする。

## 4. Cloudflare TunnelとURLの切替

- `otsuki.okayu-llc.jp` の既存Tunnel ingressのみを production の実ポート（既定8898）に変更。ほかのドメイン・サービスやTunnelを削除しない。
- `https://otsuki.okayu-llc.jp/health` が production で最新版となり、会員32名、過去成績、現在の会期が参照可能であることを確認する。
- previewの旧DBは実データのバックアップとして非公開保管。独立した空の検証用DBを準備し、旧ボリュームからデータを消去せず、必要なら退避して新規DBを起動。検証用DBには架空データのみを使用する。
- 別のTunnel ingress / DNSに `otsuki-preview.okayu-llc.jp` を設定し、previewの実ポート（既定8897）に接続する。preview URLの /health がpreviewであることと、本番会員・成績が表示されないことを確認。
- 動作確認後、各環境の自動デプロイタイマーを再有効化する。本番はmain、previewはpreviewを追跡する。

## 5. 受入確認

- [ ] 本番URLの /health が environment=production
- [ ] プレビューURLの /health が environment=preview
- [ ] 本番側の会員0001〜0032、過去全231半荘、要確認5半荘、現在の会期、および追加されたすべてのデータが元と一致
- [ ] 成績参照は開催中の会期だけを表示、開催中がなければ最新1会期、何もなければ成績パネルなし
- [ ] STATSで開催回別・全期間・年間ランキング、開催回別の全卓・半荘明細が閲覧できる
- [ ] 既存本番/previewの最終バックアップを保管。タイマーが復帰し、mainの更新は本番にのみ自動反映
- [ ] プレビュー側は本番データを持たない（独立したテスト用SQLite）

この切替はOMVのDocker・SQLite・Cloudflare設定の操作が必要。GitHubへのコード更新のみではURLの切替や既存DBの移行は完了しない。
