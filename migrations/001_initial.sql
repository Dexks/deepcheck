CREATE TABLE IF NOT EXISTS projects (id uuid PRIMARY KEY, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS chats (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, title text NOT NULL, status text NOT NULL DEFAULT 'idle', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS messages (id bigserial PRIMARY KEY, chat_id uuid NOT NULL REFERENCES chats ON DELETE CASCADE, role text NOT NULL, content text NOT NULL, agent_id text NOT NULL DEFAULT 'main', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS findings (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS databoxes (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, chat_id uuid REFERENCES chats ON DELETE CASCADE, data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS evidence (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE, origin text NOT NULL, path text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messages_chat_order ON messages(chat_id,id);
