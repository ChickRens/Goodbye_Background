# 管理者のアクセスを記録しない

オーナーや開発中の Claude が本番を試しに使った分が、利用ログ（`usage_records`）・流入元（`visit_records`）・
A/B テスト（`experiment_events`）に混ざらないようにする仕組み。

## しくみ

1. サーバーの環境変数 `ADMIN_TOKEN` に合言葉（**32 文字以上**のランダムな文字列）を入れる
2. ブラウザで `https://<サイト>/admin` を開き、合言葉を入れる → サーバーがクッキー `gb_admin` を付ける
3. 以後、そのブラウザからのリクエストは全て記録しない（画面の動きは普通の人と同じ。A/B の B も出る）

- クッキーは HttpOnly・Secure・SameSite=Strict、有効期間 1 年。中身は合言葉から作った HMAC で、合言葉そのものは入らない
- **端末・ブラウザごと**に入る（PC の Chrome で入っても、iPhone の Safari は別）。クッキーを消したら入り直す
- 合言葉を変えると、全ての端末のクッキーが無効になる（入り直す）
- `ADMIN_TOKEN` が無い・32 文字未満なら仕組みごと無効（起動ログに「管理者: 無効」）。全員の分をこれまで通り記録する
- **記録しないもの**: 利用ログ・流入元・A/B テスト（お試し画像の使われ方の記録を含む）の 3 つ
- **記録するもの**: 動画の回数制限（`video_quota_usage`）。これは集計ではなく 1 日 3 回の制限で、Modal の費用の歯止めなので、管理者でも数える
- Cloud Run のログ（`println!`）には今まで通り出る
- **すでに入っている過去の行は消えない**（いつ・どの client_id が自分だったかはサーバーには分からない）

コード: `src/presentation/admin.rs`（見分け）、`src/presentation/middleware/admin_access.rs`（印を付ける）、
`src/api/handler/admin/`（`/admin` のページと `/admin/session`）。

## 本番での設定（Cloud Run）

合言葉を作る（64 文字の 16 進。PowerShell）:

```powershell
$bytes = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); ($bytes | ForEach-Object { $_.ToString("x2") }) -join "" | Set-Clipboard
```

クリップボードに入るので、パスワード管理アプリに保存してから、Secret Manager に入れる
（`docs/video-cutout-deploy.md` の手順 2 と同じやり方。`Add-VideoSecretVersion` を使う）:

```powershell
gcloud secrets create ADMIN_TOKEN --replication-policy=automatic
Add-VideoSecretVersion ADMIN_TOKEN 64
gcloud secrets add-iam-policy-binding ADMIN_TOKEN --member="serviceAccount:$SA" --role="roles/secretmanager.secretAccessor"
gcloud run services update $SERVICE --region $REGION --update-secrets "ADMIN_TOKEN=ADMIN_TOKEN:latest"
```

（`$SA` は手順 2-3 で調べたサービスアカウント。`--set-env-vars`・`--clear-env-vars` は使わない）

**確認**: 起動ログに「管理者: 有効」と出る。`/admin` で合言葉を入れると「このブラウザは管理者です」と出る。

## 開発中（自分の PC）

`.env` に `ADMIN_TOKEN` を入れて起動し、`http://localhost:3000/admin` で入る（ブラウザは localhost だけ Secure のクッキーを http でも受け付ける）。
ローカルは本番と別の DB なので、ローカルで試した分はもともと本番の数字に入らない。
