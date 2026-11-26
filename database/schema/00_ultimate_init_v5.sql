-- 终极版全量数据库初始化脚本 (V5，包含拍卖 WS 与荣誉墙模块)
-- 执行此脚本会清空现有数据并重新创建所有表，一步到位解决表结构或字段缺失问题

BEGIN;

-- 0. 强制删除所有旧表（注意依赖顺序：先删依赖表，再删主表）
DROP TABLE IF EXISTS auction_actions CASCADE;
DROP TABLE IF EXISTS auction_control CASCADE;
DROP TABLE IF EXISTS auction_rounds CASCADE;
DROP TABLE IF EXISTS champions CASCADE;
DROP TABLE IF EXISTS matches CASCADE;
DROP TABLE IF EXISTS auction_bids CASCADE;
DROP TABLE IF EXISTS auction_players CASCADE;
DROP TABLE IF EXISTS auction_teams CASCADE;
DROP TABLE IF EXISTS auction_sessions CASCADE;
DROP TABLE IF EXISTS teams CASCADE;
DROP TABLE IF EXISTS player_stats CASCADE;
DROP TABLE IF EXISTS registrations CASCADE;
DROP TABLE IF EXISTS announcements CASCADE;
DROP TABLE IF EXISTS access_logs CASCADE;
DROP TABLE IF EXISTS donators CASCADE;
DROP TABLE IF EXISTS operators CASCADE;
DROP TABLE IF EXISTS admin_contacts CASCADE;

-- 1. 报名表
CREATE TABLE registrations (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
  battle_tag VARCHAR(255) NOT NULL,
  wechat_id VARCHAR(255) NOT NULL,
  wechat_group VARCHAR(50) NOT NULL,
  primary_roles JSONB NOT NULL,
  secondary_roles JSONB,
  self_ranks JSONB,
  queried_ranks JSONB,
  period_id VARCHAR(50) NOT NULL DEFAULT 'global',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(battle_tag, tenant_id),
  UNIQUE(wechat_id, tenant_id)
);

-- 2. 玩家战绩快照表
CREATE TABLE player_stats (
  id SERIAL PRIMARY KEY,
  battle_tag VARCHAR(255) NOT NULL,
  stats_data JSONB NOT NULL,
  score NUMERIC(5,2),
  snapshot_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(battle_tag)
);

-- 3. 分队表 (teams)
-- 包含最新字段 group_id 及 members 默认值
CREATE TABLE teams (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
  period_id VARCHAR(50) NOT NULL DEFAULT 'global',
  group_id VARCHAR(100),
  name VARCHAR(100) NOT NULL,
  version VARCHAR(50) NOT NULL,
  members JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. 赛程表 (matches)
-- 包含最新字段 match_order, score1, score2
CREATE TABLE matches (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
  period_id VARCHAR(50) NOT NULL DEFAULT 'global',
  team1_id INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  team2_id INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  status VARCHAR(50) DEFAULT 'pending',
  match_order INTEGER DEFAULT 0,
  score1 INTEGER,
  score2 INTEGER,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. 赛事公告表
CREATE TABLE announcements (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
  title TEXT,
  content TEXT,
  start_time TIMESTAMP WITH TIME ZONE,
  period_id VARCHAR(50) NOT NULL DEFAULT 'global',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tenant_id)
);

-- 6. 访问日志表
CREATE TABLE access_logs (
  id SERIAL PRIMARY KEY,
  tenant_id VARCHAR(50) NOT NULL DEFAULT 'default',
  path VARCHAR(255) NOT NULL,
  ip VARCHAR(100),
  user_agent TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 7. 打赏人员表
CREATE TABLE donators (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    name VARCHAR(100) NOT NULL,
    amount NUMERIC(10, 2) DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 8. 运营团队表
CREATE TABLE operators (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    name VARCHAR(100) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 9. 管理员打赏联系方式表
CREATE TABLE admin_contacts (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    contact_type VARCHAR(20) NOT NULL, -- qq, wechat, email
    contact_value VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 10. Auction sessions
CREATE TABLE auction_sessions (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL UNIQUE,
    status VARCHAR(30) DEFAULT 'setup' NOT NULL,
    team_count INTEGER DEFAULT 0 NOT NULL,
    initial_budget INTEGER DEFAULT 0 NOT NULL,
    anonymous_mode BOOLEAN DEFAULT FALSE NOT NULL,
    current_player_registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
    current_highest_team_id INTEGER,
    current_highest_bid INTEGER DEFAULT 0 NOT NULL,
    last_action VARCHAR(50),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 11. Auction teams
CREATE TABLE auction_teams (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    session_id INTEGER NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    captain_registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
    captain_code VARCHAR(20) NOT NULL,
    budget_total INTEGER DEFAULT 0 NOT NULL,
    budget_remaining INTEGER DEFAULT 0 NOT NULL,
    locked_bid_amount INTEGER DEFAULT 0 NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(session_id, captain_registration_id),
    UNIQUE(tenant_id, captain_code)
);

-- 12. Auction players
CREATE TABLE auction_players (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    session_id INTEGER NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
    registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    status VARCHAR(30) DEFAULT 'pool' NOT NULL,
    team_id INTEGER REFERENCES auction_teams(id) ON DELETE SET NULL,
    sold_price INTEGER,
    pass_count INTEGER DEFAULT 0 NOT NULL,
    last_passed_at TIMESTAMP WITH TIME ZONE,
    assigned_type VARCHAR(20),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(session_id, registration_id)
);

-- 13. Auction bids
CREATE TABLE auction_bids (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    session_id INTEGER NOT NULL REFERENCES auction_sessions(id) ON DELETE CASCADE,
    team_id INTEGER NOT NULL REFERENCES auction_teams(id) ON DELETE CASCADE,
    player_registration_id INTEGER NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
    bid_amount INTEGER NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_auction_teams_session ON auction_teams(session_id);
CREATE INDEX idx_auction_players_session_status ON auction_players(session_id, status);
CREATE INDEX idx_auction_bids_session_player ON auction_bids(session_id, player_registration_id);

-- 14. Champions archive (independent of registrations and team resets)
CREATE TABLE champions (
    id SERIAL PRIMARY KEY,
    tenant_id VARCHAR(50) DEFAULT 'default' NOT NULL,
    edition INTEGER NOT NULL CHECK (edition BETWEEN 1 AND 9999),
    game_mode VARCHAR(30) NOT NULL CHECK (length(btrim(game_mode)) > 0),
    champion_name VARCHAR(30) NOT NULL CHECK (length(btrim(champion_name)) > 0),
    champion_captain VARCHAR(40) NOT NULL CHECK (length(btrim(champion_captain)) > 0),
    champion_members JSONB NOT NULL CHECK (
        CASE WHEN jsonb_typeof(champion_members) = 'array'
             THEN jsonb_array_length(champion_members) BETWEEN 4 AND 5 ELSE FALSE END
    ),
    runner_up_name VARCHAR(30) NOT NULL CHECK (length(btrim(runner_up_name)) > 0),
    runner_up_captain VARCHAR(40) NOT NULL CHECK (length(btrim(runner_up_captain)) > 0),
    runner_up_members JSONB NOT NULL CHECK (
        CASE WHEN jsonb_typeof(runner_up_members) = 'array'
             THEN jsonb_array_length(runner_up_members) BETWEEN 4 AND 5 ELSE FALSE END
    ),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT champions_tenant_edition_key UNIQUE (tenant_id, edition)
);



LOCK TABLE auction_sessions, auction_teams, auction_players, auction_bids IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM auction_sessions WHERE current_player_registration_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auction_players WHERE status = 'current') THEN
        RAISE EXCEPTION 'Finish or pass the current auction player before upgrading';
    END IF;
END $$;

-- This counter survives a session reset, so delayed snapshots cannot revive it.
CREATE TABLE IF NOT EXISTS auction_control (
    tenant_id VARCHAR(50) PRIMARY KEY,
    state_version BIGINT NOT NULL DEFAULT 0 CHECK (state_version >= 0)
);
INSERT INTO auction_control (tenant_id)
SELECT tenant_id FROM auction_sessions ON CONFLICT DO NOTHING;

-- Audit identities intentionally have no cascading FK to live rosters/sessions.
CREATE TABLE IF NOT EXISTS auction_rounds (
    id UUID PRIMARY KEY,
    tenant_id VARCHAR(50) NOT NULL,
    session_id INTEGER NOT NULL,
    registration_id INTEGER NOT NULL,
    player_name VARCHAR(255) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'sold', 'passed', 'restarted', 'reset')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    closed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_auction_rounds_session ON auction_rounds(tenant_id, session_id);

ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS current_round_id UUID REFERENCES auction_rounds(id);
ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS current_highest_bid_id INTEGER;
ALTER TABLE auction_sessions ADD COLUMN IF NOT EXISTS bidding_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS round_id UUID REFERENCES auction_rounds(id);
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS team_name VARCHAR(100);
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS request_id UUID;
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS voided_by VARCHAR(255);
ALTER TABLE auction_bids ADD COLUMN IF NOT EXISTS void_reason VARCHAR(30);
UPDATE auction_bids b SET team_name = t.name FROM auction_teams t
WHERE b.team_id = t.id AND b.tenant_id = t.tenant_id AND b.team_name IS NULL;

-- Keep historical bids after reset or registration removal, including legacy bids.
DO $$
DECLARE item RECORD;
BEGIN
    FOR item IN SELECT conname FROM pg_constraint
        WHERE conrelid = 'auction_bids'::regclass AND contype = 'f'
          AND confrelid IN ('auction_sessions'::regclass, 'auction_teams'::regclass, 'registrations'::regclass)
    LOOP
        EXECUTE format('ALTER TABLE auction_bids DROP CONSTRAINT %I', item.conname);
    END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS idx_auction_bids_round ON auction_bids(tenant_id, round_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auction_bids_request ON auction_bids(tenant_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS auction_actions (
    tenant_id VARCHAR(50) NOT NULL,
    actor_id VARCHAR(255) NOT NULL,
    request_id UUID NOT NULL,
    session_id INTEGER,
    round_id UUID,
    action VARCHAR(30) NOT NULL,
    command JSONB NOT NULL,
    result JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, actor_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_auction_actions_session ON auction_actions(tenant_id, session_id, created_at);


COMMIT;
