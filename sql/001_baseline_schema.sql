-- FRAMAKS Trading Platform — Baseline Schema (PostgreSQL 10.23+ compatible)
-- Idempotent baseline for fresh/staging databases.
-- On production where deriv_sessions and demo_trade_records already exist,
-- IF NOT EXISTS ensures zero modification to existing tables.

CREATE TABLE IF NOT EXISTS public.deriv_sessions (
    session_id character varying(64) NOT NULL,
    oauth_state character varying(128),
    code_verifier character varying(128),
    oauth_expires_at timestamp with time zone,
    access_token_ciphertext text,
    access_token_iv text,
    access_token_auth_tag text,
    token_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT deriv_sessions_pkey PRIMARY KEY (session_id)
);

CREATE TABLE IF NOT EXISTS public.demo_trade_records (
    id bigserial PRIMARY KEY,
    session_id character varying(64) NOT NULL,
    demo_account_id character varying(64) NOT NULL,
    account_type character varying(16) NOT NULL DEFAULT 'demo',
    request_id character varying(128) NOT NULL,
    proposal_id character varying(128),
    contract_id character varying(64),
    market character varying(32) NOT NULL,
    contract_type character varying(32) NOT NULL,
    direction character varying(32) NOT NULL,
    barrier character varying(32),
    stake numeric(18, 4) NOT NULL,
    currency character varying(16) NOT NULL,
    max_purchase_price numeric(18, 4) NOT NULL,
    actual_purchase_price numeric(18, 4),
    potential_payout numeric(18, 4),
    profit numeric(18, 4),
    trade_status character varying(32) NOT NULL DEFAULT 'pending',
    error_message text,
    quote_timestamp timestamp with time zone,
    purchase_timestamp timestamp with time zone,
    settlement_timestamp timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_trade_records_account_type_chk CHECK (lower(account_type) = 'demo'),
    CONSTRAINT demo_trade_records_stake_chk CHECK (stake > 0),
    CONSTRAINT demo_trade_records_max_price_chk CHECK (max_purchase_price > 0),
    CONSTRAINT demo_trade_records_contract_type_chk CHECK (
        contract_type IN ('rise_fall', 'over_under', 'CALL', 'PUT', 'HIGHER', 'LOWER')
    ),
    CONSTRAINT demo_trade_records_direction_chk CHECK (
        direction IN ('CALL', 'PUT', 'HIGHER', 'LOWER', 'RISE', 'FALL', 'OVER', 'UNDER')
    ),
    CONSTRAINT demo_trade_records_status_chk CHECK (
        trade_status IN (
            'quoted', 'pending', 'submitted', 'ambiguous', 'purchased',
            'open', 'settled', 'won', 'lost', 'failed', 'rejected', 'cancelled'
        )
    ),
    CONSTRAINT demo_trade_records_request_id_uq UNIQUE (request_id),
    CONSTRAINT demo_trade_records_proposal_id_uq UNIQUE (proposal_id),
    CONSTRAINT demo_trade_records_contract_id_uq UNIQUE (contract_id)
);

CREATE INDEX IF NOT EXISTS idx_demo_trade_records_session_created
    ON public.demo_trade_records (session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_trade_records_account_created
    ON public.demo_trade_records (demo_account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_trade_records_status
    ON public.demo_trade_records (trade_status);
