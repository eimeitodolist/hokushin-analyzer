# 北辰テスト 成績分析

北辰テストの成績表写真をアップロードするだけで、AIが各教科の偏差値を読み取り、LINEで送れるフィードバックメッセージを生成します。

## 機能

- 成績表写真から偏差値・点数を自動読み取り
- 正答率50%以上なのに自分が間違えた問題を「優先復習単元」として特定
- スマホカメラで直接撮影して即分析
- 成績表のPDFを読み込んで、複数人分のメッセージをまとめて作成（1人あたりのページ数を指定）
- LINEにそのままコピーできるフィードバック文を生成（生徒向け／保護者様向けを切り替え可能）

## ローカルで起動する

1. `.env.example` をコピーして `.env` という名前にし、APIキーを貼り付ける（`.env` はGitHubに上がりません）
2. 次のコマンドで起動

```bash
npm install
npm start
```

ブラウザで `http://localhost:3001` を開いてください。

> **APIキーは絶対に server.js などのコードに直接書かないでください。** 公開リポジトリに載ったキーは自動的に無効化されます。

## Render にデプロイする手順

### 1. GitHubリポジトリを作成

```bash
git init
git add .
git commit -m "first commit"
git remote add origin https://github.com/YOUR_USERNAME/hokushin-analyzer.git
git push -u origin main
```

### 2. Renderにサービスを作成

1. [https://render.com](https://render.com) でアカウントを作成（無料）
2. ダッシュボードの **New → Web Service** をクリック
3. GitHubリポジトリを選択して接続
4. 以下の設定が自動で読み込まれます（`render.yaml` による）:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`

### 3. 環境変数を設定

Renderのサービス設定画面 → **Environment** タブで追加:

| Key | Value |
|-----|-------|
| `ANTHROPIC_API_KEY` | `sk-ant-api03-...` (Anthropic APIキー) |

### 4. デプロイ

**Deploy** ボタンを押すと自動でビルド・起動されます。  
完了後に表示される `https://hokushin-analyzer.onrender.com` のようなURLにアクセスできます。

> **注意**: Renderの無料プランはアクセスがない状態が続くとスリープします。  
> 初回アクセス時は起動に30秒ほどかかる場合があります。

## 必要なもの

- [Anthropic APIキー](https://console.anthropic.com/)（Claude Sonnet 5.5 を使用）
- Node.js 18以上（ローカル起動の場合）

## 英単語アプリ「EIMEI丸 英単語の達人」

同じサーバーの `/eitango` で開けます（例：`https://hokushin-analyzer.onrender.com/eitango`）。
生徒は自分のスマホでこのURLを開き、ニックネームを作って使います。

- 問題ごとの記録・スタンプは、生徒それぞれの端末のブラウザに保存されます。
- サーバーに送るのは **ニックネームとポイントだけ** です（みんなのランキング用）。本名は入れないよう画面で案内しています。
- サーバーのデータが消えても、生徒がアプリを開くと端末から送り直され、ランキングは元に戻ります。

### 合言葉の設定（Render の Environment タブ）

| Key | 内容 |
|-----|------|
| `EITANGO_CODE` | 生徒用の合言葉。設定すると、合言葉を知っている人だけが参加・閲覧できます（未設定ならURLを知っていればだれでも参加できます） |
| `EITANGO_ADMIN` | 先生用の合言葉。ランキング画面の「先生メニュー」から、不適切なニックネームを消せるようになります |

合言葉はコードに書かず、必ず環境変数で設定してください。

### 知っておくこと

- 記録は端末ごとです。同じ生徒がスマホと塾のタブレットの両方で使うと、別々の記録になります。
- Render の無料プランは再起動のたびにサーバー側のファイルが消えます。上のとおり自動で戻りますが、しばらく開いていない生徒は開くまでランキングに出ません。常に残したい場合は Render の Persistent Disk を追加し、`EITANGO_DATA_DIR` にそのパスを設定してください。
- 「先生メニュー」で消したニックネームは、サーバーが再起動するまでランキングに戻れません（生徒の端末の記録は残ります）。Persistent Disk を使うと消した状態も保たれます。
