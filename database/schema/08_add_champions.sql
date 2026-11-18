-- Existing databases: add the honor wall without changing or clearing other tables.
BEGIN;

CREATE TABLE IF NOT EXISTS champions (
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

COMMIT;
