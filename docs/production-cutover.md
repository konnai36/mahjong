# OTSUKI 本番一本化・データ統合（2026-12-19）

## 方針
- 本番URLのみ: https://otsuki.okayu-llc.jp/ 。main、APP_ENV=production、mahjong-production。
- 旧previewはデプロイ・公開を廃止する。旧branch・DB・ボリュームは復旧および照合用として残す。
- 公開本番URLの /health が preview を示した。両環境に実際の入力があるとの報告もある。単純な接続先変更・片側DBの上書き・PREVIEW表示だけの変更は禁止。
- 会期中に無断で停止しない。両環境の最終書込み停止を確認してから統合する。
- 旧DBを削除しない。バックアップ・実データ・差分レポートをGitHubへ送らない。

## 1. OMVの実態を読み取り専用で調査

OMVの /srv/mahjong 上で対象ブランチのコードを取得し、次を実行。
```sh
sudo systemctl list-timers 'mahjong-deploy@*'
sudo bash ops/omv-audit.sh
```
実マウント・実ポート・環境マーカー、プレビュー/本番のSQLiteスナップショットと差分件数を確認する。比較はv6専用。両DBの整合性と外部キーを検証し、スナップショット/詳細比較JSONは /var/backups/otsuki-audit.* に所有者のみ読める状態で保存される。収集は同時刻ではないため最終移行用には使わない。稼働していないサービスがある場合は強制起動せず、その既存ボリュームを現地で読み出す。

Cloudflare Tunnelの対象ホスト名2つについて現状の接続先を確認する。認証情報やトークンは出力しない。他サービスの設定には触れない。

## 2. 統合前の最終照合

1. 利用者に入力停止を依頼。両タイマーを停止し、デプロイサービス完了を確認。両アプリへの書込みを確実に遮断してから最終スナップショットを採る。停止後のDBコピーはWAL/SHMも含め保全するかSQLiteのオンラインバックアップを利用する。
2. 本番側と旧preview側の最終スナップショットのハッシュ、全テーブル件数、quick_check、foreign_key_checkを確認する。
3. 比較ツール: `python3 ops/compare-databases.py production.db preview.db --report comparison.json`。このツールは読み取り専用で、マージは実行しない。比較キーは会員番号、会・日付・開催番号・内部卓番号・内部半荘番号。独立したDBでは番号・IDが偶然一致することがあるため、同一半荘の確定には原本と送信ID、参加者・得点、時系列も照合する。表示上の半荘番号は削除で変わるため比較キーに使用しない。
4. 片側だけの半荘、両側の重複・訂正競合、卓違い、削除・取消、チップ、会期・卓の設定差分、精算、履歴を個別照合する。別卓・別番号で同じ成績は重複候補であり、自動削除不可。点数が異なる行と締め済み記録は人間に確認する。削除済み記録を勝手に復活させない。
5. 片側の完全な最新DBを基礎とした**別の統合候補DB**を作成。採番を競合させず旧IDから対応表を作り、全外部キー・履歴ペイロード・シーケンス・監査ログを正しく移す。実際に支払った精算を二重追加しない。確認済みの記録を変更する場合は原本・理由・旧ID・新IDを記録する。原本の半荘・チップとの一致、総PT、換算額、会員番号、全会期・卓・履歴を照合する。統合候補が完成するまで実稼働DBは変更不可。

## 3. 切替と旧preview停止

- 承認済み統合候補DBを本番ボリューム（通常mahjong-production_score_data）へ復元。復元前の本番DBとWAL/SHMを別領域へ保全し、停止中に切り替える。所有権を維持する。
- 本番を起動し、/health、データ件数、当日成績、STATS、精算、過去データを確認する。問題があれば公開接続先を切り替えずバックアップから復旧する。
- Cloudflare Tunnelの既存 `otsuki.okayu-llc.jp` のみを本番の実ポート（通常8898）へ接続する。旧公開previewルートは廃止するか本番への明示的なリダイレクトのみとする（旧DBに接続しない）。DNS/Tunnel全体や他サービスは変更しない。
- 旧previewのタイマーを無効化し、旧previewアプリコンテナのみを停止。実DB・ボリュームは保全する。新mainの運用スクリプトを信頼済み設置先へ更新し、本番タイマーのみ有効化する。

```sh
# 統合候補・公開本番の検証完了後、OMV上で実行
sudo systemctl disable --now mahjong-deploy@preview.timer
# 実際のコンテナが対象の旧previewであることを確認して停止する
sudo docker ps --filter label=com.docker.compose.project=mahjong-preview
# sudo docker stop <確認した旧previewのappコンテナID>
sudo install -m 0755 ops/omv-deploy.sh /usr/local/sbin/mahjong-deploy
sudo systemctl enable --now mahjong-deploy@production.timer
```

## 4. 完了基準

- [ ] 公開本番 /health の environment=production。
- [ ] 旧previewの公開URLから旧DBに入力できない。旧previewタイマーとアプリは停止。
- [ ] mainのCI成功時だけ本番自動デプロイが動作。
- [ ] 両側に存在した実データを照合・統合済み。全会員・過去会期・半荘・チップ・精算・訂正／削除履歴・確認済み原本を保持。
- [ ] 最終バックアップと統合・確認記録を非公開で保管。
- [ ] 今日の成績を原本に照合して正しい卓へ配置し、未登録の成績・競合点数を確認。

GitHubの変更だけではOMV上の実DB、既にインストールされたデプロイジョブ、Tunnel設定は変更されない。サーバー側を確認するまでは一本化完了と報告しない。
