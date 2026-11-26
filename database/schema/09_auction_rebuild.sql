-- Auction WS upgrade. Back up first; stop auction writes before running.
-- Existing installations: run this file, NOT the full initialization script.
BEGIN;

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
