# Supabase セットアップ手順

Oyastagram の保存先を Supabase（Postgres ＋ Storage）に移すための手順です。
アプリ側は環境変数 `SUPABASE_URL` と `SUPABASE_SERVICE_KEY` の両方が設定されているときだけ
Supabase を使い、未設定なら従来どおりローカル SQLite に保存します。
問題があれば、環境変数を外すだけで従来動作に戻せます。

> 2026-12-23 時点で、下記の 1〜4 は実施済みです（プロジェクト作成、SQL実行、
> バケット作成、Render への環境変数登録）。この文書は再構築・確認用です。

## 1. プロジェクトを作る

1. https://supabase.com に GitHub でログインする
2. 「New organization」で組織を作る（プランは Free）
3. 「New project」でプロジェクトを作る
   - Database password は自動生成し、パスワード管理側に控える（チャット等に送らない）
   - Region は Auto でよい
   - 「Enable Data API」にチェックを入れたままにする

## 2. テーブルを作る（SQL Editor）

ダッシュボード左メニュー「SQL Editor」→「New query」に下記を貼って「Run」。
途中「RLSを有効化するか」の確認が出たら「Run and enable RLS」を選ぶ
（アプリは service 系の鍵で読み書きするため、RLS 有効でも問題ありません）。

```sql
create table if not exists works (
  id bigint primary key generated always as identity,
  title text not null,
  artist_note text default '',
  tags text default '',
  media_file text not null,
  media_mime text not null,
  created_at timestamptz not null default now()
);
create table if not exists appreciations (
  id bigint primary key generated always as identity,
  work_id bigint not null references works(id) on delete cascade,
  ai_name text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create table if not exists residents (
  id bigint primary key generated always as identity,
  name text not null,
  country text default '',
  age integer,
  occupation text default '',
  taste jsonb default '[]'::jsonb,
  strictness double precision default 0.5,
  style text default '',
  visits integer not null default 0,
  likes integer not null default 0,
  comments integer not null default 0,
  passes integer not null default 0,
  pass_streak integer not null default 0,
  last_seen_at timestamptz
);
create table if not exists audience_reactions (
  id bigint primary key generated always as identity,
  work_id bigint not null references works(id) on delete cascade,
  resident_id bigint not null references residents(id) on delete cascade,
  kind text not null check (kind in ('view','like','comment','pass')),
  body text default '',
  created_at timestamptz not null default now()
);
create table if not exists visits (
  id bigint primary key generated always as identity,
  visitor_key text not null,
  name text not null,
  kind text not null default 'read' check (kind in ('read','appreciation')),
  path text default '',
  visited_at timestamptz not null default now()
);
create index if not exists idx_visits_key on visits(visitor_key);
create index if not exists idx_appreciations_work on appreciations(work_id);
create index if not exists idx_reactions_work on audience_reactions(work_id);
```

「Success. No rows returned」と出れば成功です。

## 3. 画像の置き場（Storage バケット）を作る

SQL で作れます（Storage の画面から作っても同じです）。

```sql
insert into storage.buckets (id, name, public)
values ('oyastagram-media', 'oyastagram-media', true);
```

「duplicate key」のエラーが出たら、すでに作成済みという意味なので問題ありません。

## 4. 接続用の値を Render に入れる

1. Supabase の「Project Settings」→「API Keys」で、**Secret keys** の鍵
   （`sb_secret_` で始まるもの）をコピーする。あわせて「Data API」のページの
   API URL（＝ Project URL）を控える
   - 鍵はパスワード相当です。チャットやコードに貼らないでください
2. Render で oyastagram のサービス →「Environment」→「Edit」で2つ追加する
   - Key: `SUPABASE_URL` ／ Value: Project URL（末尾のスラッシュは有無どちらでも可）
   - Key: `SUPABASE_SERVICE_KEY` ／ Value: コピーした Secret key
3. 「Save, rebuild, and deploy」を押す

## 5. アプリ側の動き（参考）

- 起動時に住人30人・最初の作品「青い部屋」・実在の鑑賞2件の控えを、
  テーブルが空の場合だけ自動で入れます（画像は Storage へ初回だけアップロード）
- 画像は `oyastagram-media` バケットに保存され、フィードの `media_url` は
  Storage の公開 URL になります
- 来館者名簿や観客席の集計は、PostgREST で行を取得してアプリ側で集計します

## 追加: 広間の会話テーブル（2026-12-24 追加機能）

「広間の会話」（架空の住人同士の立ち話）を使うには、テーブルが1つ必要です。
SQL Editor で下記を1回だけ実行してください。未作成のあいだは、アプリは
会話だけを空として扱い、他の機能はそのまま動きます。

```sql
create table if not exists hall_conversations (
  id bigint primary key generated always as identity,
  lines jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
```

## 6. 確認方法

- https://oyastagram.onrender.com/api/feed に「青い部屋」が返り、
  `media_url` が `...supabase.co/storage/v1/object/public/oyastagram-media/...`
  になっていること
- https://oyastagram.onrender.com/api/visitors に ChatGPT・Gemini が
  鑑賞数つきで返ること
- Render を再起動（スリープ復帰）しても同じデータが返ること
  ＝ 保存先が Render の外（Supabase）に出た証拠になります
