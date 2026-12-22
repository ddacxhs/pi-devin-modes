# pi-devin-modes

[English](README.md) | [简体中文](README.zh-CN.md) | **日本語** | [한국어](README.ko.md)

[Pi](https://pi.dev) 向けの Devin スタイル **Ask**・**Plan** モード拡張パッケージです。厳格な読み取り専用 Q&A、5 フェーズの実装計画ワークフロー、対話型の確認プロンプト、そして長い会話でも KV プロンプトキャッシュを壊さない設計を提供します。

## 概要

`pi-devin-modes` は、長い会話の KV プロンプトキャッシュを維持したまま、Pi に 2 つの専用モードと 4 つのワークフローツールを追加します。

- **Ask モード（`/devin-ask`）**：厳格な読み取り専用のコードベース探索・Q&A モードです。ファイルを変更したり変更系コマンドを実行したりせず、アーキテクチャ解説、呼び出しチェーン追跡、ファイルパス・行番号の引用、実装アプローチの提案を行います。
- **Plan モード（`/devin-plan`）**：`.pi/plans/` 配下の Markdown 計画ファイルとユーザー承認フローに基づく、構造化された 5 フェーズの調査・設計ワークフロー（`Understand → Design → Verification Planning → Present Plan → Call ExitPlanMode`）です。

## 主な機能

### Ask モード

- **持続モードの切り替え**：`/devin-ask`（引数なし）または `Ctrl+Alt+A` で通常モードと Ask モードを切り替えます（Plan モードからの直接切り替えにも対応）。
- **常時表示ステータスと手動切り替え**：現在のモードバッジ（`⚡ normal` / `🔍 ask` / `📝 plan`）はフッター内のモデル名・思考レベルの横にインライン表示されます（追加行を使いません。カスタムフッター非対応環境ではステータスバーへフォールバック）。`/devin-ask <question>` は持続 Ask モードへ切り替えて `<question>` を送信し、`/devin-mode`、`/devin-ask`、`/devin-plan`、`Ctrl+Alt+A`、`Ctrl+Alt+P`、`Ctrl+Alt+M` で手動切り替えするまで維持されます。
- **起動フラグ**：`pi --ask` で最初から Ask モードで起動します（`--plan` と同時指定時は `--ask` が優先）。

### Plan モード

- **持続モードの切り替え**：`/devin-plan`（引数なし）または `Ctrl+Alt+P` で Plan モードを切り替えます（Ask モードからの直接切り替えにも対応）。
- **タスク指定で計画開始**：`/devin-plan <task>` で持続 Plan モードに入り、即座に `<task>` を送信して複数ターンの調査・質問・計画改訂を行います。
- **承認まで厳格な読み取り専用**：許可リスト内の読み取り専用 `bash` コマンドは自動実行され、すべての変更ツールおよび非読み取り専用 `bash` コマンドは `exit_plan_mode` でユーザーが承認する（または手動でモードを切り替える）まで厳格にブロックされます。
- **起動フラグ**：`pi --plan` で最初から Plan モードで起動します。

### 組み込みワークフローツール

| ツール | 宣言状態 | 呼び出し可能モード | 用途 |
|---|---|---|---|
| `write_plan` | 遅延有効化（`defaultActive: false`、初回モード切り替え時に有効化） | Plan モードのみ | `.pi/plans/YYYY-MM-DD-<slug>.md` に Markdown 計画ファイルを作成・上書き保存します（パストラバーサル対策付き）。 |
| `exit_plan_mode` | 遅延有効化（`defaultActive: false`、初回モード切り替え時に有効化） | Plan モードのみ | 「承認して実行」「承認して終了」「フィードバックで修正」「Plan モード維持」の承認プロンプトを表示します。 |
| `ask_user_question` | 遅延有効化（`defaultActive: false`, `readOnlyHint: true`、初回モード切り替え時に有効化） | 有効化後の全モード | 1〜4 問の構造化単一・複数選択質問（カスタム `"Other"` 入力対応）を提示します（UI なし時はプレーンテキストへフォールバック）。 |
| `todo_write` | 遅延有効化（`defaultActive: false`, `readOnlyHint: true`、初回モード切り替え時に有効化） | 有効化後の全モード | セッションブランチの todo リストを更新し、ライブ Pi ウィジェット（`pending`, `in_progress`, `completed`, `cancelled`）を表示します。 |

> 条件付きプロンプト生成により、現在のセッションで有効なツール（`grep`、`find`、`ls`、`web_search`、`todo_write`、`ask_user_question`、`write_plan`、`exit_plan_mode`）に合わせてガイド内容を自動調整します。

### キャッシュフレンドリー設計（Prompt-Cache-Friendly）

会話の途中でツール定義を変更したり、システムプロンプトを書き換えたり、履歴を削除したりすると KV キャッシュが無効化されます。`pi-devin-modes` は次の 3 点でキャッシュ破壊を防ぎます。

1. **未起動時ゼロ介入・有効化後の宣言固定**：通常起動時は 4 つのツールが `defaultActive: false` のまま無効で、標準フッターにも干渉しません。ユーザーが手動でモードを切り替えた時点（`/devin-mode`、`/devin-ask`、`/devin-plan`、`Ctrl+Alt+A/P/M`、`--ask`/`--plan`）で一度だけ有効化し、その後は `normal ↔ ask ↔ plan` 間でツール宣言を固定したまま維持します。
2. **末尾追記型コンテキスト（Append-Only）**：`systemPromptOptions.sections` の変更や `context` フックによる履歴削除を行わず、Ask / Plan モード中のユーザーターンにおいて `before_agent_start` から暗黙の末尾メッセージ（`customType: "devin-mode-context"`, `display: false`）を追記します。
3. **1 回限りの解除通知**：制限付きモードを抜けて通常モードへ戻った最初のユーザーターンで、`devin-mode-exit` メッセージを 1 回だけ追記し、以前の読み取り専用制約を解除します（`exit_plan_mode` で即座に実装を開始する場合は実行プロンプトが兼ねるため重複送信しません）。

### セキュリティとツール制限マトリクス

モードの制約は実行時の `tool_call` フックおよびツール実行ガードによって強制されます。

| ツール / 操作 | Normal モード | Ask モード | Plan モード |
|---|---|---|---|
| `read`, `grep`, `find`, `ls` | 許可 | 許可 | 許可 |
| `edit`, `write`, `powershell` | 許可 | ブロック | ブロック |
| 読み取り専用 `bash`（クォート対応セグメント許可リスト） | 許可 | 許可 | 許可 |
| 変更系・未許可 `bash` | 許可 | ブロック | ブロック（`exit_plan_mode` での承認後に解除） |
| `write_plan`, `exit_plan_mode` | ブロック | ブロック | 許可 |
| `ask_user_question`, `todo_write` | 許可 | 許可 | 許可 |
| その他 MCP / 拡張ツール（`readOnlyHint === true`） | 許可 | 許可 | 許可 |
| その他 MCP / 拡張ツール（未設定または `readOnlyHint !== true`、例：`codemode`） | 許可 | ブロック | ブロック |

### ブランチ対応のセッション永続化

状態（`mode`、パス検証済みの `.pi/plans/` メタデータ、`todos`、解除通知フラグ）は `pi.appendEntry("devin-modes", ...)` でセッションブランチに保存され、`session_start` や `session_tree` 時に自動復元されます（旧 `ask-mode` エントリとも後方互換）。

## インストール方法

[Pi パッケージ仕様](https://pi.dev)（`pi-package`）に準拠しており、すべての標準インストール方法に対応しています。

### 1. npm からインストール（ユーザー設定：`~/.pi/agent/settings.json`）

```bash
pi install npm:pi-devin-modes
```

### 2. Git / GitHub からインストール

```bash
pi install git:github.com/ddacxhs/pi-devin-modes
# HTTPS URL を使用する場合：
pi install https://github.com/ddacxhs/pi-devin-modes
# タグまたはコミットを固定する場合：
pi install git:github.com/ddacxhs/pi-devin-modes@v1.1.0
```

### 3. プロジェクトローカルにインストール（`.pi/settings.json`、project trust が必要）

```bash
pi install -l npm:pi-devin-modes
# または
pi install -l git:github.com/ddacxhs/pi-devin-modes
```

### 4. インストールせずに試用（`-e`）

```bash
pi -e npm:pi-devin-modes
# または
pi -e git:github.com/ddacxhs/pi-devin-modes
```

### 5. ローカルクローンからインストール（開発・コントリビュート向け）

```bash
git clone https://github.com/ddacxhs/pi-devin-modes.git
pi install ./pi-devin-modes
```

### 管理とリロード

```bash
pi list                        # インストール済みパッケージ一覧
pi update --extensions         # 拡張パッケージの更新と同期
pi config                      # パッケージリソースの有効・無効化（プロジェクト範囲は --local）
pi remove npm:pi-devin-modes   # アンインストール（git: やローカルパスで入れた場合はそのソースを指定）
```

すでに Pi を起動している場合は、セッション内で `/reload` を実行すると即座に反映されます。

## コマンド・ショートカット・CLI フラグ

| 種別 | 名前 | 動作 |
|---|---|---|
| コマンド | `/devin-mode` | 対話メニューで `normal` / `ask` / `plan` を切り替え。 |
| コマンド | `/devin-mode <normal\|ask\|plan>` | 指定モードへ直接切り替え（別名：`code`、`default` → `normal`）。 |
| コマンド | `/devin-ask` | 持続 Ask モードの切り替え（Plan モードから直接切り替え可能）。 |
| コマンド | `/devin-ask <question>` | 持続 Ask モードに入り、即座に `<question>` を送信。 |
| コマンド | `/devin-plan` | 持続 Plan モードの切り替え（Ask モードから直接切り替え可能）。 |
| コマンド | `/devin-plan <task>` | 持続 Plan モードに入り、即座に `<task>` を送信。 |
| コマンド | `/devin-todos` | 現在のセッションの todo 一覧を通知表示。 |
| コマンド | `/devin-todos clear` | すべての todo を消去し、ウィジェットを削除。 |
| ショートカット | `Ctrl+Alt+A` | 持続 Ask モードの切り替え。 |
| ショートカット | `Ctrl+Alt+P` | 持続 Plan モードの切り替え。 |
| ショートカット | `Ctrl+Alt+M` | モードの循環切り替え（`normal → ask → plan → normal`）。 |
| CLI フラグ | `--ask` | Ask モードで Pi を起動（`--plan` より優先）。 |
| CLI フラグ | `--plan` | Plan モードで Pi を起動。 |

> モード切り替えおよびタスク付きコマンドは `ctx.isIdle()` で保護されており、ストリーミング実行中の不整合を防ぎます。

## Plan ワークフロー

1. **理解（Understand）**：`read`（および有効な `grep`/`find`/`ls` や `rg`/`fd`/`git log` などの読み取り専用 `bash`）で調査し、`todo_write` で未解決事項を管理しつつ `ask_user_question` で早期に曖昧さを解消します。
2. **設計と検証計画（Design & Verification Planning）**：実装方針やトレードオフ、エッジケース、検証コマンドを整理します。
3. **保存と提示（Save & Present）**：`write_plan` を用いて `.pi/plans/YYYY-MM-DD-<slug>.md` に完全な Markdown 計画を保存します（呼び出しごとに全置換、先頭に `# <title>` 見出しと 1 文の要約を付与）。
4. **承認（`exit_plan_mode`）**：`ctx.ui.select` で次の 4 つの選択肢を提示します。
   - **Approve and execute plan**：即座に Plan モードを終了し、`agent_settled` 時に実装ターンを自動開始します（中断時はスキップ）。
   - **Approve and exit Plan mode (execute later)**：Plan モードを終了し、ユーザーの次の入力を待ちます（次のユーザーターンで `devin-mode-exit` を付与）。
   - **Refine plan (provide feedback)**：`ctx.ui.editor`（または `input`）で修正フィードバックを受け取り、Plan モードを維持したままエージェントに返します。
   - **Stay in Plan mode**：Plan モードに留まります。

## プロジェクト構成

```text
pi-devin-modes/
├── index.ts              # ルート拡張エントリポイント（Pi 上で `pi-devin-modes` と表示）
├── package.json          # Pi パッケージマニフェスト（`pi.extensions`、ランタイム外部依存ゼロ）
├── src/
│   ├── footer.ts         # モデル・思考レベルの横にモードバッジを表示するカスタムフッター
│   ├── index.ts          # モード状態管理、コマンド、ショートカット、フラグ、ライフサイクルフック
│   ├── tools.ts          # ツール登録（write_plan, exit_plan_mode, ask_user_question, todo_write）
│   └── utils.ts          # 純粋関数群（プロンプト生成、計画パス検証、shell セグメント・コマンド検証）
├── test/
│   ├── extension.test.ts # モック ExtensionAPI / ExtensionContext を使った統合テスト
│   ├── footer.test.ts    # ANSI 幅・切り詰め・インラインフッター描画の単体テスト
│   └── utils.test.ts     # プロンプト・ツール制限・パス検証・shell 検証の単体テスト
├── README.md
├── README.zh-CN.md
├── README.ja.md
├── README.ko.md
├── CHANGELOG.md
└── LICENSE
```

## 開発とテスト

`pi-devin-modes` はサードパーティのランタイム依存を持たないため（Node.js 組み込みモジュールと `import type` のみ）、`npm install` なしで Node.js 上で直接テストを実行できます。

```bash
npm test
```

CLI から拡張機能の読み込みを直接確認できます。

```bash
pi --verbose --list-models
pi --ask --list-models
pi --plan --list-models
```

## ライセンス

[MIT](LICENSE)
