# OTSUKI — OMV デプロイ

## 環境設計

| 環境 | Gitブランチ | Composeプロジェクト | 既定ポート | SQLite |
| --- | --- | --- | --- | --- |
| プレビュー | preview | mahjong-preview | 8897 | mahjong-preview_score_data |
| 本番 | main | mahjong-production | 8898 | mahjong-production_score_data |

ポートは仮設定。OMVで空きを確認。両環境は同一コードから起動し、データは完全に分離。プレビューには架空データを入力して検証する。本番URLは `https://otsuki.okayu-llc.jp/`。プレビューURLは `https://otsuki-preview.okayu-llc.jp/`（Cloudflare Tunnel/DNS設定は現地で実施）。既存のmahjong Composeプロジェクト・データボリューム名は変更しない。既存公開URLがpreview側を指す場合は、[本番切替手順](production-cutover.md) に従い、実データを保全してから接続先を切り替える。

## 1. 自動デプロイ初回設定

OMV上で root 権限を用いて実行。Docker Compose v2（--wait対応）、git、curl、python3、flock、systemd が必要。

```sh
docker compose version
docker ps --format 'table {{.Names}}\t{{.Ports}}'
ss -lnt | grep -E ':(8897|8898)\b' || true
cd /srv/mahjong
# 空のディレクトリに初めて取得するときのみ:
# git clone https://github.com/konnai36/mahjong.git .
# 取得済みなら既存作業を確認し、必要なブランチをgit pull --ff-onlyする。
sudo install -d -m 0750 /etc/mahjong
sudo install -m 0600 .env.preview.example /etc/mahjong/preview.env
sudo install -m 0600 .env.production.example /etc/mahjong/production.env
sudo vi /etc/mahjong/preview.env
sudo vi /etc/mahjong/production.env
sudo install -m 0755 ops/omv-deploy.sh /usr/local/sbin/mahjong-deploy
sudo install -m 0644 ops/mahjong-deploy@.service /etc/systemd/system/
sudo install -m 0644 ops/mahjong-deploy@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start mahjong-deploy@preview.service
sudo journalctl -u mahjong-deploy@preview.service -n 50 --no-pager
sudo systemctl enable --now mahjong-deploy@preview.timer
```

CI合格後、プレビューが起動する。プレビューで実機確認してから本番を起動。

```sh
curl -fsS http://127.0.0.1:8897/health
sudo systemctl start mahjong-deploy@production.service
sudo systemctl enable --now mahjong-deploy@production.timer
curl -fsS http://127.0.0.1:8898/health
systemctl list-timers 'mahjong-deploy@*'
```

環境ファイルを上書き再インストールしない。既存のサービスを変更しない。ポートを変えた場合はcurlの番号も変更。

## 2. アクセス

既定は127.0.0.1限定。SSHポートフォワードでプレビューを試すか、OMVのLAN IPにBIND_ADDRESSを変更してLAN内からアクセスする。Cloudflare Tunnelで公開する場合、ホスト上のcloudflaredから http://127.0.0.1:8897 / 8898 へ接続。cloudflaredがDockerコンテナの場合はそのコンテナの127.0.0.1では到達しないため、ネットワーク構成に合うOMVホストアドレスを設定する。ルーターのポート開放は不要。プレビューのホスト名と本番のホスト名は別とする。本番は `otsuki.okayu-llc.jp` を本番サービスのポートに割り当てる。

アプリは認証を持たない。公開URLを知る人は誰でも閲覧・登録・訂正・設定変更・再開が可能であり、参加者の本人確認はできない。インターネットに無制限公開する場合はこのリスクを理解すること。

## 3. 更新フロー

MVP期間中はユーザーの明示指示により、変更をmainへ直接コミットし、CI合格後に本番自動デプロイする方法も使用する。プレビューは必須ではない。v1→v2の初回起動は既存SQLiteのオンラインバックアップ（DBと同じ領域の .pre-v2-*.bak）を取得してから非破壊移行する。ログを確認し、失敗時はバックアップを保全して復旧する。既存のデータボリュームは削除しない。

従来のプレビュー経由の手順：

1. preview に変更をコミット。
2. GitHub ActionsのTestを確認。成功したpushの正確なSHAのみOMVが約5分間隔で取得・ビルドする。
3. プレビューで実機受入試験。
4. preview を main にマージ。成功した本番CIを待つ。
5. 本番のヘルスチェックが成功したことを確認。

自動デプロイはOMV側からpullするためSSH公開ポートやGitHub秘密鍵は不要。古いイメージ・リリースは復旧用に残す。デプロイ失敗時は直前のイメージへの復帰を試みる（DBの変更は巻き戻らない）。CI不合格・API障害・非fast-forwardでは現行のまま。スキーマ変更時は本番タイマーを停止してDBをバックアップし、予行・手動検証してから反映。GitHubの書込み権限はOMVでコードを実行する権限と実質的に等価なので信頼できる人に限定する。デプロイスクリプト自身は自動更新しない。

```sh
sudo systemctl disable --now mahjong-deploy@production.timer
sudo journalctl -u mahjong-deploy@production.service -n 100 --no-pager
# 原因解消後、失敗した同一SHAを再試行する場合:
sudo rm -f /var/lib/mahjong-deploy/production/failed
sudo systemctl start mahjong-deploy@production.service
sudo systemctl enable --now mahjong-deploy@production.timer
```

## 4. SQLiteバックアップ

アプリ稼働中の単純なDBファイルコピーはWALとの不整合を招くため、SQLiteオンラインバックアップ（VACUUM INTO）を利用する。本番コンテナ名を取得する例:

```sh
CID=$(docker ps -q --filter label=com.docker.compose.project=mahjong-production --filter label=com.docker.compose.service=app)
test -n "$CID"
umask 077
docker exec "$CID" node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; import {rmSync} from 'node:fs'; rmSync('/tmp/mahjong-backup.db',{force:true}); const db=new DatabaseSync('/app/data/mahjong.db'); db.exec(\"VACUUM INTO '/tmp/mahjong-backup.db'\"); db.close();"
docker cp "$CID":/tmp/mahjong-backup.db "./mahjong-$(date +%Y%m%d-%H%M%S).db"
docker exec "$CID" rm -f /tmp/mahjong-backup.db
```

バックアップは安全な別領域に保管。docker compose down -v はデータを消すので実行しない。

## 5. 受入試験

- [ ] 4桁の会員番号、名簿の照合・二重取込防止、過去成績取込の予行
- [ ] 「削除」確認、関連データ削除、削除後の採番
- [ ] 会則編集・参照、卓レート変更、東風／東南、会期固定チップレート
- [ ] モバイルでページ全体の横スクロールが発生しないこと、ランキングと個人成績


- [ ] グループ・5名以上のメンバー登録
- [ ] 会を作成、会期開始、2卓以上を追加
- [ ] 素点・直接ポイントの両方式、負の値、合計チェック、同点
- [ ] 3人／4人のルールとオカ・ウマ
- [ ] 卓ごと独立した半荘番号、参加者交代、訂正・履歴・取消・復元
- [ ] 会期チップ累計を入力、登録済みチップと重複せず集計
- [ ] 1卓目を締めても他卓は登録可能。最後の卓を締めると会期終了
- [ ] 終了した会期は登録不可。設定で再開すると訂正・登録可能
- [ ] 4人ごとの赤枠表示と設定変更、全記録参照・STATS・CSV
- [ ] 2台以上のスマホで参照更新・同時訂正競合
- [ ] プレビューと本番でデータ分離、コンテナ再起動で本番データ保持
- [ ] CI成功コミットの自動反映（preview/main）、旧版への復帰

OMV実機・空きポート・Cloudflare Tunnelは現地確認が必要。
