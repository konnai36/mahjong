# OTSUKI — OMV デプロイ

## 環境設計

本番のみ運用: main、mahjong-production、既定ポート8898、SQLiteボリュームmahjong-production_score_data。本番URLは https://otsuki.okayu-llc.jp/ 。旧previewは2026-12-19以降廃止し、旧データは復旧用に保全する。

既存環境ではまず [本番一本化・データ統合](production-cutover.md) を完了する。既存の設定・データ・ボリュームを上書きしてはならない。

## 1. 新規OMVのみの初回設定

OMV上で root 権限を用いる。Docker Compose v2（--wait対応）、git、curl、python3、flock、systemd が必要。

```sh
cd /srv/mahjong
# 新規取得時のみ: git clone https://github.com/konnai36/mahjong.git .
sudo install -d -m 0750 /etc/mahjong
# 設定ファイルが存在しない新規構築時のみ:
test -e /etc/mahjong/production.env || sudo install -m 0600 .env.production.example /etc/mahjong/production.env
sudo vi /etc/mahjong/production.env
sudo install -m 0755 ops/omv-deploy.sh /usr/local/sbin/mahjong-deploy
sudo install -m 0644 ops/mahjong-deploy@.service /etc/systemd/system/
sudo install -m 0644 ops/mahjong-deploy@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start mahjong-deploy@production.service
sudo systemctl enable --now mahjong-deploy@production.timer
curl -fsS http://127.0.0.1:8898/health
```

## 2. アクセス

Cloudflare Tunnelで本番ホスト名 otsuki.okayu-llc.jp をOMVの本番アプリの実ポートへ割り当てる。既定は127.0.0.1:8898。cloudflaredがコンテナの場合はそのコンテナから到達するOMVアドレスに従う。他サービスや既存環境の設定は変更しない。

ログイン不要のため、アクセス可能な人はだれでも読み書き・設定変更ができる。noindexはアクセス制御ではない。

## 3. 更新フロー

ローカルテスト -> mainへコミット -> GitHub Actions Test成功 -> OMVの本番タイマーが約5分間隔で取得・ビルド・ヘルスチェック・反映。プレビュー用ブランチへの反映は停止し、検証はローカルとCIのみ。デプロイスクリプト自身は自動更新されないため、旧previewタイマー停止と新スクリプトの設置はOMVで行う。

スキーマ変更時は本番タイマー停止、DBのバックアップ、予行・手動検証を行う。CI不合格・API障害・非fast-forwardでは現行のまま。デプロイ失敗時は直前イメージに復帰を試みるがDBの変更は巻き戻らない。既存ボリュームを削除しない。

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
- [ ] 旧プレビュー停止、統合済み本番データ保持、コンテナ再起動後も保持
- [ ] CI成功コミットの自動反映（mainのみ）、旧版への復帰

OMV実機・空きポート・Cloudflare Tunnelは現地確認が必要。
