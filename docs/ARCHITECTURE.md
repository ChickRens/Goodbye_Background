# Goodbye Background アーキテクチャ詳細

`CLAUDE.md` の補足。コードを読む前の地図として使う。各ファイル先頭の `//!` コメントにも同じ粒度の説明がある。

---

## 1. 全体像

```
ブラウザ (frontend/*.html, js/*.js)
   │  POST /upload, /segment, ...（JSON or multipart, header: client-id）
   ▼
axum Router (presentation/router.rs)
   ├─ middleware: track_usage ──────────────► UsageRecorder ─(mpsc)─► SQLite / Postgres
   ├─ api/handler/image_cutout/*  (リクエスト → Input 変換, spawn_blocking)
   │     ▼
   │  App (composition/wiring.rs)  … 全ユースケースのファサード
   │     ▼
   │  UseCase (image_cutout/image_io/*, image_cutout/editing/*)
   │     ▼
   │  Service (PreviewService, SegmentService, PrepareSegmentService, CompletedService)
   │     ▼
   │  Repository / Storage (全て TtlStore = DashMap + 最終アクセス時刻)
   │  Generator (WebP エンコード, リサイズ) / Sam2Segmenter (ONNX Runtime)
   ├─ api/handler/video_cutout/*  (動画。async のまま。spawn_blocking しない)
   │     ▼
   │  VideoCutoutApp (composition/video_wiring.rs) … 動画のユースケースのファサード（§9）
   └─ fallback: ServeDir("frontend")
```

バックグラウンドタスク:
- GC: 60 秒ごとに `App::cleanup` → `DeleteExpiredEntriesUseCase` → 各ストアの `delete_expired`
- 動画の GC（補助）: 60 秒ごとに `VideoCutoutApp::cleanup_video_jobs`（本命は動画 API の処理中の実行。§9）
- 利用ログ: `UsageRecorder` のチャネルを受信して INSERT

---

## 2. インメモリストア一覧

全て `maintenance::ttl_store::TtlStore`。キーへのアクセス（`get`/`insert`）で寿命が 10 分延長される。

| ストア | キー | 値 | 1件のサイズ目安 | GC 対象 |
|---|---|---|---|---|
| `SessionRepositoryInMemory` | SessionId | Session（→元画像 ImageId） | 数十B | ✅ |
| `OriginalImageRepositoryInMemory` | ImageId | 元画像 生RGBA | 幅×高×4 B（4000x3000 で 48MB） | ✅ |
| `SegmenterInputStorageInMemory` | ImageId（元画像と同じ） | 1024x1024 生RGBA | 4MB | ✅ |
| `SAM2EditingSessionRepository` | SessionId | 特徴量 + ポイント履歴 + マスク履歴 | 約16MB + 256KB×履歴数 | ✅ |
| `EditingSessionLocks` | SessionId | `Mutex<()>`（セッション単位のロック） | 数十B | ✅ |
| `PreviewStorageInMemory`（2系統） | ImageId | 長辺600px WebP | 数十KB | ✅ |
| `CompletedRepositoryInMemory` | ImageId | 元サイズ WebP q95 / method 2（白い背景は JPEG q92） | 数百KB〜数MB | ✅ |

---

## 3. 座標系（最重要）

| 座標系 | どこで使われるか | 変換 |
|---|---|---|
| プレビュー座標 | フロントがクリック位置として送る `x, y`（u16） | — |
| 元画像座標 | `PointHistory` に保存される値 | プレビュー ÷ `point_scale` |
| SAM2 座標 (1024x1024, f32) | prompt encoder への入力 | 元画像 × (1024 / 元の幅or高さ)（縦横別） |
| マスク座標 (256x256) | mask decoder の出力（ロジット） | `mask_resizer` で出力サイズへバイリニア補間（ロジットのまま） |

- `point_scale` = `600 / max(元画像の幅, 高さ)`。`WebPPreviewImageGenerator::generate` が返し、
  `UploadOutput` → `PrepareSegmentInput` → `CommonEditingSession.point_scale` と受け渡される
- 変数名 `preview_to_original_scale` は意味が逆（実際は original → preview の倍率）なので注意
- `Coordinate` の乗除算は `as u16` で切り捨て。範囲外の座標のバリデーションは無い
- 入力画像もポイントも「アスペクト比を無視して 1024x1024 に引き伸ばす」方式で揃えている（SAM2 公式と同じ）

---

## 4. 処理シーケンス

### 4.1 `/upload`
```
handler(upload) ── multipart "file" を読む ── spawn_blocking ──► App::upload
  UploadUseCase
    1. FileImageLoader::load        バイト列 → 形式推測 → デコード → EXIF回転 → RGBA8 → ImageSize検証(2..=8000)
    2. SessionId::new, Session 保存
    3. PreviewService::generate_and_save_original  → (プレビューWebP保存, scale)
    4. OriginalImage 保存
  PrepareSegmentUseCase → PrepareSegmentServiceImpl::prepare
    5. 元画像 → 1024x1024 にリサイズ（SAM2InputGenerator）
    6. image encoder 実行 → SAM2StaticContext（重い）
    7. CommonEditingSession(空のポイント履歴, 特徴量, マスク履歴[None], scale) を保存
    8. 1024x1024 画像を保存
← { session_id, image_id(元画像プレビュー) }
```

大きな写真（1MB 以上・長辺 2048px 超）は、ブラウザ（`frontend/js/photo-upload.js`）が長辺 2048px に縮小した JPEG を
`/upload?reduced=true` で先に送る。セッションは `FullImage::Awaiting` になり、上の「元画像」（2〜8 で使う画像、点の座標の基準）は
縮小版になる。元の写真は編集の裏で `/upload-original` から届く。

### 4.1.1 `/upload-original`
```
handler(upload_original) ── ?session_id= と multipart "file" ── spawn_blocking ──► App::attach_full_image
  AttachFullImageUseCase
    1. セッションが元の写真を待っているか確かめる（違えば 409 FULL_IMAGE_NOT_EXPECTED）
    2. デコードし、縮小版と縦横比が同じか確かめる（違えば 400 FULL_IMAGE_MISMATCH）
    3. OriginalImageRepository に新しい ImageId で保存し、Session を FullImage::Attached(id) に置き換える
← 204
```
- 元の写真は保存まで使わないので、segment / undo / redo のたびに触って寿命を延ばす（`keep_full_image_alive`）
- メモリは縮小版の分（最大 2048x2048x4 = 16MB）だけ増える

### 4.2 `/segment`
```
handler ── {session_id, x, y, is_foreground} → Point(プレビュー座標) ── spawn_blocking
  SegmentUseCase
    SegmentServiceImpl::segment
      1. Session → 元画像 ImageId
      2. 元画像 / 入力画像 / 編集セッション を取得、編集セッションを clone
      3. points_with(point)   既存点 + 新点(÷scale で元画像座標に)
      4. 元画像をプレビュー解像度（長辺600px）に縮小（resize_to_preview）
         Sam2Segmenter::segment_fast
           _inference: 座標を1024系に（元画像サイズ基準）→ prompt encoder(点, 前回マスク) → mask decoder → Mask(256², ロジット)
           _cut_out: 市松模様を消す → プレビューサイズへ resize → 縁を写真に合わせる → 毛先を拾い髪の隙間を抜く → apply → 縁の背景色を消す（save と同じ処理）
      5. apply_edit(point, 新マスク) で両履歴に追加 → 編集セッション保存
      6. 新しい ImageId を振った RGBA Image（プレビュー解像度）を返す
    PreviewService::generate_and_save_segmented   WebP にしてプレビューストアへ（既にプレビューサイズなのでリサイズは実質無し）
← { image_id(新しいプレビュー) }
```

### 4.3 `/undo` `/redo`
- 編集セッションの両履歴を1つ戻す/進める → 保存 → その時点のポイント列 + その時点のマスクで再推論（fast）
- 新しいマスクは履歴に **保存しない**
- undo でポイントが 0 になったら推論せず元画像（プレビュー解像度、アルファ不変）を返す
- できないときは `UNDO_FAILED` / `REDO_FAILED`（400）

### 4.4 `/save` → `/get-completed`
- `resegment`: 履歴を変えずに現在のポイントで推論し、`segment_high_quality`（segment と同じ `_cut_out` を元の写真の解像度で行う）
- 縮小版で始めたセッションでは、元の写真（`FullImage::Attached`）を切り抜く。まだ届いていなければ 409 `FULL_IMAGE_NOT_READY`
  （黙って小さい画像を返さない。フロントは `/save` の前に送り終わるのを待つ）
- `CompletedService` が元サイズのまま WebP(q95, method 2) にして保存。返した image_id で `/get-completed` から取得
- 0 点で保存した場合は元画像をそのまま WebP 化（返す image_id は元画像と同じ）
- リクエストの `background` が `white` のときは、WebP の代わりに背景を白で塗った JPEG(q92, 4:4:4) を同じ大きさで作る
  （`WhiteJpegCompletedImageGenerator`）。色は `色 × α + 255 × (1 − α)`。省略時は `transparent`
  - `/get-completed` の Content-Type は中身に合わせて `image/webp` / `image/jpeg`。フロントはこれで拡張子を決める
  - 4 コアの開発機・release ビルドでの `/save` 全体（推論は形だけの代用モデル）: 8000x8000 で WebP 7.6 秒・2.3MB / JPEG 2.9 秒・3.6MB、
    4000x3000 で 1.7 秒・0.6MB / 0.7 秒・0.8MB。メモリの最大値はどちらもほぼ同じ

### 4.5 `/get-preview`
- image_id でプレビューストア（元画像用 / 切り抜き用の両方）を引いて WebP を返す

---

## 5. エラー処理

```
leaf_error! / leaf_detail_error!         … 例: SessionRepositoryError::SessionNotFound => ("SESSION_NOT_FOUND", NotFound)
   ▼ parent_error!（From 自動生成）
SegmentServiceError / PrepareServiceError
   ▼
SegmentUseCaseError / UploadUseCaseError / ...
   ▼
ApplicationError                          … application/error.rs
   ▼ + PresentationError（ID パース失敗, multipart, spawn_blocking の JoinError）
AppError::into_response                   … ステータス = ErrorType, ボディ = {"code": "..."}
```

| ErrorType | HTTP |
|---|---|
| InvalidInput | 400 |
| NotFound | 404 |
| Conflict | 409 |
| Internal | 500 |

- クライアントには `code` だけ返し、詳細（`cause`）は `eprintln!` でサーバーログへ
- `spawn_blocking` 内の panic は `BLOCKING_TASK_FAILED`（500）になる
- axum 自身のエラー（JSON パース失敗 422、ボディ 10MB 超過 413）は `AppError` を通らない
  → 利用ログ上は「成功」として記録される

主なエラーコード: `INVALID_SESSION_ID`, `INVALID_IMAGE_ID`, `SESSION_NOT_FOUND`, `IMAGE_NOT_FOUND`,
`EDITING_SESSION_NOT_FOUND`, `UNSUPPORTED_FORMAT`, `CORRUPTED_IMAGE`, `LONG_HEIGHT`, `LONG_WIDTH`,
`SHORT_HEIGHT`, `SHORT_WIDTH`, `UNDO_FAILED`, `REDO_FAILED`, `HISTORY_CORRUPTED`, `INFERENCE_ERROR`,
`PREPROCESS_ERROR`, `AMBIGUOUS_ID`, `MULTIPART_ERROR`, `UNKNOWN_TAG_NAME`, `NO_TAG_NAME_ERROR`,
`BLOCKING_TASK_FAILED`, `FULL_IMAGE_NOT_READY`, `FULL_IMAGE_NOT_EXPECTED`, `FULL_IMAGE_MISMATCH`

---

## 6. undo/redo 履歴の仕組み

`PointHistory`（ポイント）と `InferenceContextHistory`（マスク）を常にセットで操作する。

```
初期      Point: items=[]          cursor=0   Ctx: items=[None]        cursor=0
+p0       Point: items=[p0]        cursor=1   Ctx: items=[None,m0]     cursor=1
+p1       Point: items=[p0,p1]     cursor=2   Ctx: items=[None,m0,m1]  cursor=2
undo      Point: current=[p0]      cursor=1   Ctx: current=m0          cursor=1
+p2       Point: items=[p0,p2]     cursor=2   Ctx: items=[None,m0,m2]  cursor=2   ← redo 履歴(p1,m1)は破棄
```

- `cursor` の値は両者で一致する。`can_undo/can_redo` が食い違ったら `HISTORY_CORRUPTED`
- undo 可能回数が `MAX_HISTORY`(40) を超えると `base_len` を進めて古い点を「確定」する
  （配列からは消えず SAM2 には渡され続ける。undo で戻れなくなるだけ）
- 配列自体は縮まないので、点を打ち続けると履歴（マスク 256KB/個）は増え続ける

---

## 7. SAM2 / ONNX

| モデル | 入力 | 出力 |
|---|---|---|
| image encoder | image [1,3,1024,1024]（0〜1 RGB。正規化はモデル内） | image_embeddings [1,256,64,64], high_res_feature_s0 [1,32,256,256], high_res_feature_s1 [1,64,128,128] |
| prompt encoder | point_coords [1,N,2], point_labels [1,N], mask [1,1,256,256], has_mask [1] | sparse_embeddings [1,N+1,256], dense_embeddings [1,256,64,64] |
| mask decoder | 上記 + image_pe [1,256,64,64] | masks [1,1,256,256]（ロジット）, iou_pred 等（未使用） |

- エクスポート: `scripts/image_encoder_export.py`, `scripts/prompt_encoder_export.py`, `scripts/export.py`（mask decoder）
- `scripts/image_pe_generate.py`: image_pe を f32 生バイナリ `image_pe.bin` に変換
- `scripts/verify_iou.py`: 公式 SAM2ImagePredictor と ONNX パイプラインの出力を IoU で比較
- 各 ONNX セッションは `Arc<Mutex<Session>>` で1つだけ → 推論は全体で直列化

---

## 8. 既知の問題と根拠

コメント追加時点（2026-11）でコードを読んで判明したもの。

### ✅ 修正済み（ブランチ `claude/fix-critical-issues`）
1. **編集セッションのメモリリーク**: `SAM2EditingSessionRepository` を `DeleteExpiredEntriesUseCase` に
   `Arc<dyn DeleteExpiredRepository>` として渡し、GC 対象にした。テスト:
   `delete_expired_entries_usecase_test::execute_removes_expired_editing_sessions`
2. **~~マスクのロジットを確率として扱っていた件~~ → 誤りだったので撤回**
   一度 sigmoid でロジットを確率に変換する修正を入れたが、実画像で被写体の周りに「もや」が出た。
   256x256 のマスクを拡大すると境界のロジットはなだらかな坂になり、sigmoid だと坂全体が半透明になるため。
   元の `clamp(logit * 255)` は「ロジット 0 付近の狭い帯だけ半透明」で SAM2 公式の閾値 0 とほぼ同じであり、
   `mask_smoother` の `confidence` ブレンドも「ロジットの絶対値が小さい境界付近だけ平滑化する」ように
   ロジット入力を前提に働いていた。つまり元の実装が正しかったので元に戻した。
   テスト: `sam2_test::generate_image_{fast,high_quality}_does_not_blur_boundary_into_haze`
   教訓: 見た目に影響する変更は、実モデル・実画像で確認するまで「バグ修正」として入れない。
3. **同一セッションの並行更新**: `image_cutout/editing/session/lock.rs` の `EditingSessionLocks`（セッションごとの
   Mutex を `TtlStore` に保持、GC 対象）を追加し、`SegmentServiceImpl` の各操作全体をロックで囲んだ。
   テスト: `segment_service_test::concurrent_segments_on_same_session_keep_all_points`（偽セグメンタ使用）
4. **DB マイグレーション**: `migrations/sqlite/` と `migrations/postgres/` に分割し、両方とも起動時に適用。
   SQLite は適用済みの2本を変えずに、テーブルを作り直して id を振り直す3本目を追加
   （既存行は保持）。
   `.env.example` も有効な URL 形式に修正。
   テスト: `sqlite_migration_test::*`（新規 DB / 既存 DB の更新）。Postgres はローカルの PostgreSQL 16 で
   「空の DB」「手動でテーブル作成済みの DB」の両方を手動確認
   - **本番 DB との互換（2026-11-07）**: 本番（Cloud Run・PostgreSQL）は master ではなく Google ログインのブランチ
     （`feat/user-google-login`）からデプロイされていた。そのブランチは平らな `migrations/` を使っており、本番の
     `_sqlx_migrations` には `20260919032531` / `20261004122625`（`ADD COLUMN client_id TEXT;`、末尾改行なし）/
     `20261101090000`（users・login_sessions）が適用済み。そのため:
     - `postgres/20261004122625` は本番が適用したファイルとバイト単位で同じものに戻した（master で一度
       `IF NOT EXISTS` に変えていたが、それだとチェックサム不一致で起動しない）
     - `20261101090000_users_and_login_sessions.sql` をそのブランチからバイト単位でそのまま `postgres/` と `sqlite/`
       の両方に置いた（無いと `VersionMissing(20261101090000)`。sqlite は同ブランチで動かした開発用 DB のため）。
       ファイルにコメントを足すとチェックサムが変わるので、説明はここに書く
     - `20261107000000_drop_users_and_login_sessions.sql`（両 DB）で users / login_sessions を消す
       （オーナー判断: Google ログインは本番から外したので個人情報を残さない）
     - **改行も本番どおり**: オーナーは Windows（`core.autocrlf=true`）でチェックアウトしてイメージを作っていたので、
       本番が適用したバイト列は `20260919032531` と `20261004122625` が CRLF、`20261101090000` が LF
       （本番の `_sqlx_migrations.checksum` の先頭 16 桁: `7d1303a9617d0b61` / `2085933da5d32124` / `d7cbb94d73748d77`）。
       リポジトリの `migrations/postgres/` にはこの混在した改行のまま置き、`.gitattributes` の `migrations/** -text` で
       チェックアウト・コミット時の改行変換を止めている（autocrlf の設定に関係なく、ビルドにはリポジトリのバイト列が入る）。
       これから追加する `20261106000000` / `20261107000000` も、最初にデプロイしたバイト列（LF）で固定され、以後変えてはいけない
     - `migrations/sqlite/` は開発用なので LF のまま。Google ログインのブランチを Windows で動かして作った手元の SQLite の DB は
       CRLF のチェックサムを持っていて `VersionMismatch` になることがある。利用ログしか入っていないので、ファイルを消して作り直せばよい
     - これらのファイルは絶対に編集しない。チェックサムはテスト
       `postgres_migration_checksum_test` で本番の値（SHA-384 全桁）に固定している。
       テスト: `sqlite_migration_test::sqlite_migrations_upgrade_google_login_branch_database_and_drop_login_tables`。
       Postgres はローカルの PostgreSQL 16 で「本番の再現（ブランチの3本＋ログインの行）→ このブランチ」
       「空の DB」の両方を確認（修正前のマイグレーションでは `VersionMissing(20261101090000)` が再現した）
5. **巨大画像の u16 回り込み**: `ImageSize::from_u32` を追加し、u32 のまま範囲チェックするようにした。
   テスト: `image_loader_tests::test_{width,height}_over_u16_max_is_rejected`

6. **推論まわりの高速化**（4000x3000 画像・4コアで計測。ONNX 推論本体はモデルが無く未計測）
   - segment/undo/redo の後処理をプレビュー解像度で行うようにした: 約198ms → 約21ms
     テスト: `segment_service_test::segment_cuts_out_at_preview_resolution`,
     `preview_image_generator_test::resize_to_preview_returns_raw_rgba_with_preview_size`
   - プレビュー生成で元画像（約48MB）を clone していたのを借用に: 66ms → 12ms
   - SAM2 入力のリサイズを `image::imageops`（シングルスレッド）→ `fast_image_resize`（SIMD+並列）: 339ms → 63ms
     （旧実装との画素差は平均 0.023 / 最大 1 階調）
   - ガイデッドフィルタの積分画像4枚を並列作成、ガイド画像生成の clone を廃止: 731ms → 390ms

### 🟠 判断済み
7. **推論の直列化（意図的に維持）**: ONNX セッションが Mutex 1本なので、同時利用者が増えると待ち時間が線形に伸びる。
   セッションのプール化はメモリが増えるため、利用者が少ないうちは行わない（オーナー判断）。
   利用者が増えて待ちが問題になったら再検討する。
8. **保存時の WebP エンコード**: quality 95 のまま `method` を 4 → 2 に変更（オーナー判断: 速度とサイズの中間）。
   4000x3000 で 2.55s → 1.86s、ファイルは 1.12MB → 1.44MB（増え方は画像次第で +30〜50%）。

### 🟡 小
9. 仕様（`rule.txt`）と実装の差: 最大 3000px ↔ 8000px、寿命 30 分 ↔ 10 分、保存後 10 分で削除 ↔ 特別扱い無し。
10. `frontend/README.md` の API 表で `/get-preview` が `image/png` となっているが実際は `image/webp`。
11. `Sam2Segmenter::new(model_dir)` なのに `image_pe.bin` だけ `"models/image_pe.bin"` 固定。
12. `image_cutout/image/completed/generator/` の trait/実装ファイル名が他と逆。
13. `RedoUseCaseError::SegmenterInputStorage` は生成されない死んだ variant。
14. `App::new` は `Result` を返すが、失敗は全て `expect` で panic する。
15. ログが `println!` / `eprintln!`（リクエストごとに座標や処理時間が出る）。`tracing` への移行を推奨。
16. `SQLiteUsageRecorder` と `PostgresUsageRecorder` がプレースホルダ以外同一の重複コード。
17. `desktop.ini`（OneDrive の設定ファイル）がコミットされている。

18. **画像の縁と待ち時間（2026-12-30）**
   - **以前のガイデッドフィルタは効いていなかった**: 輝度だけ・eps 0.1・「ロジットが 0.5 から遠いほど元の値を残す」ブレンドで、
     フィルタ無しとほぼ同じ結果だった。eps を 0.001 に下げるだけでも変わらない。輪郭がはっきりした物では、むしろ悪くしていた。
     カラー・係数は縮小版で計算・窓を狭めながら 3 回・当てはまりが悪い所は元のマスク、に変えた（`mask_smoother.rs`）。
     半透明の縁に残る背景の色も消す（`foreground_colors.rs`）。編集中の表示にも同じ処理を通す
   - 正解のアルファがある写真（pymatting の lemur）と、それを 7 枚の写真に重ねた合成、輪郭のはっきりした図形 7 枚での、
     縁の近くのアルファの誤差（0〜100。小さいほどよい）:

     | | フィルタ無し | 以前 | 今回 |
     |---|---|---|---|
     | 毛（元の写真） | 6.11 | 6.08 | 3.65 |
     | 毛（別の背景に合成） | 6.11 | 6.10 | 3.91 |
     | はっきりした輪郭 | 0.82 | 1.14 | 0.76 |
     | はっきりした輪郭、マスクが 0.3 相当ずれている | 5.76 | 7.91 | 1.43 |

     **SAM2 の本物のマスクではなく、正解から作った模擬のマスク**（256x256・なだらかな境界）での値
   - 後処理の時間: 4000x3000 の保存で 207ms → 238ms、600px のプレビューで約 2ms → 約 29ms（1 タップごと）
   - 待ち時間: 縮小版を先に送る（§4.1）。4032x3024・4MB の写真、上り 10Mbps・スマホ相当の
     CPU 制限（4 分の 1）の Chromium で、選んでからタップできるまで 6.2 秒 → 4.1 秒（40Mbps では 3.8 秒 → 3.5 秒）。
     送る量が減った分だけ速くなるので、回線が遅いほど効く。タップできた直後に保存すると、元の写真の残りの送信を待つ（最大で以前と同じ量）。
     image encoder は同じ構造・乱数の重みで代用した計測（約 1 秒。4 コア）。本物のモデルでは未計測
19. **髪の毛先と隙間（2026-12-31。18 をプレビュー環境の本物の SAM2 で試して見つかった）**
   - 無地の壁の前の人物で、髪の周りに黒い点々が出て、毛先が欠けた。原因は 2 つ:
     - 点々: SAM2 のマスクが自信を持てない所に **2 マス周期の市松模様** が出る。拡大して縁を合わせ直すと点々の穴になる。
       模様の周期だけを消す平均を先に掛ける（`mask_checkerboard.rs`）
     - 毛先: 256x256 のマスクに細い毛は入らず、毛先は縁から 10〜20 マス外にある。`mask_smoother` が届くのは数マス。
       背景が無地に近ければ「背景の色と違う細い物」を足し、髪の束の隙間に見える背景を抜く（`hair_strands.rs`）
   - 正解のアルファから作った模擬の写真とマスクでの、縁の近くの誤差（0〜100。小さいほどよい。18 の表とは別の写真）:

     | | 18 まで | 髪の処理あり |
     |---|---|---|
     | 髪、無地の背景 | 12.95 | 2.18 |
     | 髪と明るい肌 / 首 | 13.04 / 10.64 | 2.30 / 3.16 |
     | 髪と白い服 | 12.10 | 4.86 |
     | 白髪 | 12.29 | 7.01 |
     | 髪、影で暗くなった壁 | 12.91 | 9.30 |
     | 髪、複雑な背景 | 12.31 | 11.73（ほぼ効かない） |
     | 毛・輪郭・影・商品の文字（髪以外の 8 種類） | 0.14〜3.28 | 差は 0.2 以内 |
     | 被写体のすぐ後ろに電線 | 0.31 | 1.30（電線が一部残る） |

   - 時間: 1 タップ（600px）ごとに約 +40ms、10.7MP の保存で約 +150ms（4 コア）
   - 弱点: 複雑な背景の前の髪・影で暗い壁の前の髪は大きくは良くならない。無地の背景の上の電線や糸は毛と区別できない。
     細い毛は背景の色が少し残り、茶色っぽく見えることがある。隙間が影で特に暗いと、薄く残る
   - 試して採らなかった物: 画像全体を解くマッティング（無地では一番良いが、複雑な背景で輪郭がはっきりした物の誤差が 0.94 → 13）、
     髪専用のモデル（ViTMatte の重みと RMBG-2.0 は商用利用に制限がある。BiRefNet は CPU で重い）
20. **切り抜きに四角い穴が並ぶ（2027-01-01 に本番で発生）**
   - 症状: 残した物に、縦横とも 8 マス（256x256 のマスクで）おきの四角い穴が並ぶ。写真・押す場所・送り直しに関係なく同じ位置に出て、
     サーバーを起動し直すと消えた
   - 原因: **ONNX Runtime 1.24.2 の定数畳み込みが、解放した後のメモリを読む**。`pos_embed_window`（8x8 の窓。画像全体に
     敷き詰めて使う）のメモリ（24,576 バイト）が解放された後に、敷き詰めた値を作っている。解放されたメモリの先頭 16 バイトほどは
     メモリ管理の情報で上書きされることがあり（ここは推定）、窓の 1 行目の 0〜2 列目が桁違いの値になる。壊れた値はセッションが持つので、
     再起動するまで全ての写真に同じ穴が開く
   - 確かめたこと（同じ構造・乱数の重みの代用モデル。本物の重みは取得できない環境だった）: 1.24.2 を valgrind で見ると
     その読み込みが出る。窓の先頭 4 個を桁違いの値にすると、`high_res_feature_s0` が大きく壊れるのは 8x8 ごとの (0, 0) と
     (0, 2) だけで、本番の画面から測った穴の位置（市松模様を消す処理と拡大で 1.5 マスずつ広がった分を引くと、1 行目の 0〜2 列目）と一致する。
     `MALLOC_PERTURB_` を付けて小さいモデルを読むと、1.24.1〜1.27.0 は壊れ、1.22.1・1.23.2・1.28.0・1.32.0 は壊れない
   - 直し方: 定数畳み込みだけを切る（`common/onnx_session.rs`。動画のプレビューも同じ関数で読む）。出力は変わらない（差は 1e-5 以下の丸め誤差）。
     image encoder は 1.17 秒 → 1.47 秒（4 コア、代用モデル）、起動時の読み込みは 0.90 秒 → 0.42 秒
   - `ort` を 2.0.0-rc.13 以降に上げて ONNX Runtime が 1.28 以降になれば、切らずに済むはず。上げるときは
     `loads_weights_without_reading_freed_memory` が、切る設定を外しても通ることを確かめる
   - 動画の GPU ワーカー（`worker/modal_app.py`）の onnxruntime-gpu 1.26.0 も不具合のある版。使っているモデルが同じ形を含むかは未確認

---

## 9. 動画切り抜き（video_cutout）

仕様は `docs/superpowers/specs/2026-11-05-video-cutout-design.md`。重い処理（SAM2 の追跡・エンコード）は
Modal 上の Python ワーカーで行い、Rust 側はジョブの管理・回数制限・署名付き URL の発行と、
1 フレーム目のプレビュー（本番と同じ SAM2.1 small を Cloud Run の CPU で動かす。§9.4）を行う。

### 9.1 構成

```
ブラウザ ──POST /video-jobs──────────► CreateVideoJob（回数 > 0 を確認、Created で保存）→ 201 {job_id, upload_url}
   │──PUT upload_url（動画本体）──────► Cloudflare R2（サーバーを経由しない）
   │──POST /video-jobs/{id}/start ────► StartVideoJob（R2 に HEAD → 回数を消費 → Queued → Modal に投入）→ 202
   │──POST /video-jobs/{id}/preview-frame?time_ms=（点を打つフレームの静止画。最大 5 枚）► SetPreviewFrame（small でエンコードして (ジョブ, 時刻) ごとに保存）→ 204
   │──POST /video-jobs/{id}/preview（time_ms と点）► PreviewMask（その時刻の特徴量で small のデコーダ → alpha の PNG）→ 200 image/png
   │──GET /video-jobs/{id}（1 秒ごと）► GetVideoJob（期限切れなら Failed(timeout)、Done なら download_url）→ 200
Modal ワーカー ──POST /internal/video-jobs/{id}/events（HMAC 署名）──► ReportVideoJobEvent → 204
```

- ファサードは画像の `App` とは別の `VideoCutoutApp`（`composition/video_wiring.rs`）。`App::new` は SAM2 のモデルを
  読むため、動画だけをモデル無しで組み立て・テストできるように分けた（設計判断 R4）。ハンドラは
  `State<Arc<VideoCutoutApp>>` を取り、そのメソッドだけを呼ぶ
- 動画の環境変数（`.env.example`）が 1 つでも欠ける、またはプレビューのモデル（§9.4）が無い・読めないと
  `VideoCutoutApp` は空になり、動画の 6 ルートは本文を読む前に 503 `VIDEO_CUTOUT_DISABLED` を返す
  （足りないものの名前は起動ログに出る）。画像機能はそのまま動く
- ポート（`VideoObjectStorage` = R2、`CutoutWorker` = Modal、`DailyQuota` = 利用ログと同じ DB）は非同期の trait。
  ネットワーク待ちだけなので `spawn_blocking` は使わない（例外はプレビューの推論。ユースケースの中で `spawn_blocking` する）
- ジョブはインメモリ（`VideoJobRepositoryInMemory`）。TtlStore の GC ではなく、状態ごとの期限（仕様 §5.2）で
  `DeleteExpiredVideoJobsUseCase` が消す。Cloud Run はリクエストベースの CPU で裏のタスクがほとんど進まないため、
  動画 API の各メソッドの先頭で `VideoCleanupThrottle`（60 秒に 1 回）が許せば await して実行する
- ジョブの取得 → 変更 → 保存は `VideoJobLocks`（ジョブ単位の `tokio::sync::Mutex`）で囲む

### 9.2 利用ログ・認証・IP

| ルート | 利用ログ | 認証 |
|---|---|---|
| `POST /video-jobs` | 記録（`create-video-job`） | `client-id` ヘッダー（無い・UUID でない → 400 `MISSING_CLIENT_ID`） |
| `POST /video-jobs/{id}/start` | 記録（`start-video-job`） | 持ち主の `client-id` |
| `GET /video-jobs/{id}` | 記録しない（ポーリング） | 持ち主の `client-id` |
| `POST /video-jobs/{id}/preview-frame` | 記録しない（回数も消費しない） | 持ち主の `client-id`。`created` のときだけ（以降は 409 `VIDEO_JOB_INVALID_STATE`） |
| `POST /video-jobs/{id}/preview` | 記録しない（回数も消費しない） | 持ち主の `client-id`。`created` のときだけ。フレーム未登録（または LRU で捨てられた）は 409 `PREVIEW_FRAME_NOT_FOUND` |
| `POST /internal/video-jobs/{id}/events` | 記録しない | HMAC-SHA256（401 `INVALID_SIGNATURE`）。パスと本文の `job_id` が違えば 400 `JOB_ID_MISMATCH` |

- `router.rs` の `video_routes` が（記録する, しない）の 2 つの Router を返し、`route` が `track_usage` の前と後に merge する
- 回数制限（1 日 3 回）は `client-id` と IP の 2 系統。IP は `presentation/client_ip.rs`: `TRUSTED_PROXY_HOPS` = 0 なら
  接続元（`ConnectInfo`。そのため serve は `into_make_service_with_connect_info`）、N ≥ 1 なら `X-Forwarded-For` の右から N 番目。
  左端は偽装できるので使わない。Cloud Run で 0 のままだと全員が同じ内部アドレスになり、全員で 1 日 3 回になる
- 他人のジョブは 404（存在しないものとして扱う）

### 9.3 運用上の制約

- **Cloud Run の最大インスタンス数は 1 のまま変えない**。ジョブがインメモリなので、2 台以上にするとポーリングや
  通知が別の台に届いて 404 になる
- R2 の削除などの後処理はレスポンスを返す前に await する（`tokio::spawn` に任せると CPU が割り当てられず進まない）
- サーバーの再起動・0 台への縮小でジョブは消える（回数は DB にあるので返却されない。まれなので許容）
- アップロード用の PUT URL は `content-type` に加えて `content-length`（作成時に申告した `size_bytes`）も署名に含める。
  申告と違うサイズの本文は R2 が 403 で拒否する。ブラウザは `File` を送ると Content-Length を自動で付ける（= `file.size`）ので、
  フロントは `size_bytes` に `file.size` をそのまま申告する。開始時の HEAD（`Content-Length` ヘッダーを読む）による
  200MB の確認は、この上の二重の守り。R2 の CORS は本番のオリジンからの PUT で `content-type` と `content-length` を許可すること
- 署名付き URL（`X-Amz-Credential` / `X-Amz-Signature`）をログに出さない。reqwest のエラーは URL を含むので、
  文字列にするときは必ず `without_url()` を通す
- 回数の返却は消費した日（`VideoJob::quota_day`、日本時間）の分を戻す。日付をまたいで失敗しても翌日の枠は増えない

### 9.4 プレビュー（本番と同じ SAM2.1 small を Rust の CPU で）

当初（仕様 D8）は画像機能の SAM2.1 small（1024px）を流用していたが、ベストを 1 点タップしたとき small は人物全体、
本番の tiny はベストだけを選ぶ、という食い違いが本番で出た（2026-11-07）。そこで「プレビューで見えた範囲 = 出力の 1 フレーム目」に
なるよう、本番のワーカーと同じモデル・同じ計算を Rust で動かす（D8 を置き換え。計画 `docs/superpowers/plans/2026-11-07-video-preview-tiny.md`）。
2026-11-08 に、速く動く腕が消える問題のため、ワーカーとプレビューの両方を tiny（512）から small（1024）に切り替えた
（オーナー判断。ワーカーの記憶の選び方は DAM4SAM。`docs/video-cutout-measurements.md` の案 C）。
同じ形式の ONNX なので、コードは `constants.json` の `image_size` から大きさを決めるだけで両方に対応する。

- モデル: `models/sam2.1-small-video/`（git 管理外。`constants.json`・`onnx/vision_encoder.onnx` は
  `diffusionstudio/sam2.1-small-video-onnx-fp16` のワーカーと同じリビジョン、`onnx/mask_decoder_with_mask_v1.onnx` は自前で書き出した
  マスクデコーダ（Modal Volume `goodbye-background-models`。SHA-256 をワーカーと同じ値で照合）。カレントディレクトリからの相対パス
- **点は 1 点ずつ積み上げる**（2026-11-16。仕様 `docs/superpowers/specs/2026-11-16-video-prompt-mask-input-design.md`）:
  点の列の先頭 1 個, 2 個, …, n 個で順にデコードし、前回の `low_res_mask` を -32〜32 に丸めて `mask_input` に渡す（公式の SAM2 の
  動画 predictor・画像の切り抜きと同じ）。以前は全部の点をまとめて 1 回で渡していて、離れた点（マイクのスタンド・袈裟・ケーブル）を
  1 つの物として解釈し人物が消えた。diffusionstudio のデコーダにはマスクの入力が無いので、`transformers` から書き出し直した
  （`worker/scripts/export_mask_decoder_with_mask.py`。前回のマスク無しなら diffusionstudio 版とマスク IoU 0.9986〜1.0）。
  ワーカーの `worker/cutout/prompt_decode.py` も同じ計算（今回の動画のフレーム 0 でプレビューとワーカーの alpha の IoU 1.0）
- `video_cutout/preview/`: `PreviewSegmenter`（trait）と `Sam2PreviewSegmenter`（ort。グラフごとに `Mutex<Session>`）。
  入力の型はモデルの宣言に合わせ（fp16 なら変換）、fp16 の出力は f32 にする（`worker/cutout/models.py` の `OnnxGraph` と同じ）
- 計算は `worker/cutout/tracker.py` の 1 枚目と `compositor.py` の `alpha_from_logits` と同じ:
  S×S（small は 1024）に引き伸ばし → mean/std で正規化 → `vision_encoder` → `feats2_no_mem` を `feats2_cond` に、点は ×S・include=1 / exclude=0
  → マスクデコーダ（上の積み上げ）の最後の `high_res_mask` → フレームの大きさにバイリニア拡大 → ±50 → ×16 → ±50 → sigmoid → グレースケール PNG。
  バイリニアは `preview/image_math.rs` が OpenCV の `cv2.resize(INTER_LINEAR)` をなぞる（uint8 は完全一致を確認済み）
- フレームの登録時に 1 回だけエンコードし（開発環境の 4 コアで約 2.5 秒。デコードは約 0.09 秒）、特徴量（`feats0`/`feats1`/`feats2_no_mem` を f16 で約 8MB。モデルが fp16 なので
  f32 で持つのと結果は同じ）とフレームの大きさを `PreviewFeatureStore` にジョブごとに置く。点が変わるたびにデコーダだけを回す
- `/preview` はヘッダー `X-Object-Present: true|false` も返す（デコーダの `object_score_logits > 0`。ワーカーは 1 枚目でこれが偽だと
  `subject_not_found` で失敗する）
- 作成は回数を消費しないので、メモリと CPU に上限を付けている:
  - 特徴量は (ジョブ, 時刻) ごとに持つ（複数フレームの点の指定。1 ジョブ最大 5 枚で、6 枚目はそのジョブの最も古い 1 枚を捨てる）。
    全体で最大 `MAX_PREVIEW_FEATURES`（16 枚 ≒ 128MB。tiny の頃は 64 件 × 2MB）枚。溢れたら最も長く使われていないもの（LRU）を捨てる。捨てられたジョブの `/preview` は
    409 `PREVIEW_FRAME_NOT_FOUND` になり、フロントがフレームを登録し直す
  - `preview-frame` は同時に `MAX_CONCURRENT_PREVIEW_ENCODES`（2）件まで（本文を読む前に `Semaphore` の `try_acquire`）。
    空きが無ければ待たずに 503 `PREVIEW_BUSY`
- 特徴量の寿命はジョブと同じ: 開始（`Created` を抜けたとき）と、`DeleteExpiredVideoJobsUseCase` がジョブを消すときに消す
  （ジョブの無い特徴量も掃除する）。登録はジョブのロックを持ったまま行うので、片付けとすれ違って消えたジョブの特徴量が残ることはない
- 登録できる画像: PNG / JPEG、10MB 以下（`preview-frame` のルートにだけ `DefaultBodyLimit`）、長辺 2000px 以下。
  違えば 400 `INVALID_PREVIEW_IMAGE`。推論の失敗は 500 `PREVIEW_FAILED`
