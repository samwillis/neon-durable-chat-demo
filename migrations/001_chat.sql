CREATE SCHEMA IF NOT EXISTS durable_chat;
CREATE TABLE IF NOT EXISTS durable_chat.chats (
  id uuid PRIMARY KEY,
  capability_hash text NOT NULL UNIQUE CHECK (length(capability_hash)=64),
  title text NOT NULL DEFAULT 'New conversation',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 days'
);
CREATE INDEX IF NOT EXISTS chats_expiry ON durable_chat.chats(expires_at);
CREATE TABLE IF NOT EXISTS durable_chat.runs (
  id uuid PRIMARY KEY,
  chat_id uuid NOT NULL REFERENCES durable_chat.chats(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  prompt text NOT NULL CHECK(length(prompt) BETWEEN 1 AND 6000),
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','complete','error','interrupted')),
  owner uuid,
  lease_until timestamptz,
  next_sequence integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE(chat_id,request_id),
  CHECK ((state='running') = (owner IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_chat_run ON durable_chat.runs(chat_id) WHERE state IN ('queued','running');
CREATE INDEX IF NOT EXISTS pending_runs ON durable_chat.runs(created_at) WHERE state='queued';
CREATE INDEX IF NOT EXISTS expired_runs ON durable_chat.runs(lease_until) WHERE state='running';
CREATE TABLE IF NOT EXISTS durable_chat.quotas (
  key text PRIMARY KEY,
  used integer NOT NULL CHECK(used>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
