-- FRAMAKS Trading Platform — Additive Risk, Bot & Trade Metadata Schema
-- Strictly PostgreSQL 10.23+ compatible (no PG 11+ syntax, no extension requirements).

CREATE TABLE IF NOT EXISTS public.demo_risk_settings (
    demo_account_id character varying(64) NOT NULL,
    max_stake numeric(18, 4) NOT NULL DEFAULT 5.0000,
    max_daily_loss numeric(18, 4) NOT NULL DEFAULT 25.0000,
    max_daily_trades integer NOT NULL DEFAULT 30,
    max_concurrent_open integer NOT NULL DEFAULT 1,
    max_consecutive_losses integer NOT NULL DEFAULT 3,
    min_account_balance numeric(18, 4) NOT NULL DEFAULT 50.0000,
    per_strategy_max_daily_loss numeric(18, 4) NOT NULL DEFAULT 15.0000,
    per_strategy_max_daily_trades integer NOT NULL DEFAULT 15,
    emergency_stop boolean NOT NULL DEFAULT false,
    emergency_stop_reason text,
    emergency_stopped_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_risk_settings_pkey PRIMARY KEY (demo_account_id),
    CONSTRAINT demo_risk_max_stake_chk CHECK (max_stake >= 0.35 AND max_stake <= 100),
    CONSTRAINT demo_risk_max_daily_loss_chk CHECK (max_daily_loss > 0 AND max_daily_loss <= 10000),
    CONSTRAINT demo_risk_max_daily_trades_chk CHECK (max_daily_trades >= 1 AND max_daily_trades <= 500),
    CONSTRAINT demo_risk_max_concurrent_chk CHECK (max_concurrent_open >= 1 AND max_concurrent_open <= 10),
    CONSTRAINT demo_risk_max_consec_losses_chk CHECK (max_consecutive_losses >= 1 AND max_consecutive_losses <= 50),
    CONSTRAINT demo_risk_min_balance_chk CHECK (min_account_balance >= 0),
    CONSTRAINT demo_risk_strategy_loss_chk CHECK (per_strategy_max_daily_loss > 0 AND per_strategy_max_daily_loss <= 10000),
    CONSTRAINT demo_risk_strategy_trades_chk CHECK (per_strategy_max_daily_trades >= 1 AND per_strategy_max_daily_trades <= 500)
);

CREATE TABLE IF NOT EXISTS public.demo_bot_configs (
    id bigserial PRIMARY KEY,
    demo_account_id character varying(64) NOT NULL,
    strategy_key character varying(64) NOT NULL,
    display_name character varying(128) NOT NULL,
    status character varying(32) NOT NULL DEFAULT 'stopped',
    active_session_id character varying(64),
    market character varying(32) NOT NULL DEFAULT 'R_100',
    contract_type character varying(32) NOT NULL DEFAULT 'rise_fall',
    duration_ticks integer NOT NULL DEFAULT 5,
    stake numeric(18, 4) NOT NULL DEFAULT 1.0000,
    max_daily_loss numeric(18, 4) NOT NULL DEFAULT 15.0000,
    max_daily_trades integer NOT NULL DEFAULT 15,
    cooldown_seconds integer NOT NULL DEFAULT 15,
    config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_signal_key character varying(160),
    last_signal_at timestamp with time zone,
    last_trade_request_id character varying(128),
    last_error text,
    last_error_at timestamp with time zone,
    started_at timestamp with time zone,
    stopped_at timestamp with time zone,
    stop_reason text,
    worker_heartbeat_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_bot_configs_account_strategy_uq UNIQUE (demo_account_id, strategy_key),
    CONSTRAINT demo_bot_configs_strategy_chk CHECK (
        strategy_key IN ('v100_momentum_scalper', 'ema_strategy', 'rsi_strategy')
    ),
    CONSTRAINT demo_bot_configs_status_chk CHECK (
        status IN ('stopped', 'running', 'paused', 'error')
    ),
    CONSTRAINT demo_bot_configs_stake_chk CHECK (stake >= 0.35 AND stake <= 100),
    CONSTRAINT demo_bot_configs_duration_chk CHECK (duration_ticks >= 1 AND duration_ticks <= 10),
    CONSTRAINT demo_bot_configs_cooldown_chk CHECK (cooldown_seconds >= 5 AND cooldown_seconds <= 3600)
);

CREATE INDEX IF NOT EXISTS idx_demo_bot_configs_status
    ON public.demo_bot_configs (status);

CREATE INDEX IF NOT EXISTS idx_demo_bot_configs_account
    ON public.demo_bot_configs (demo_account_id);

CREATE TABLE IF NOT EXISTS public.demo_trade_metadata (
    request_id character varying(128) NOT NULL,
    demo_account_id character varying(64) NOT NULL,
    execution_source character varying(16) NOT NULL DEFAULT 'manual',
    strategy_key character varying(64),
    signal_id character varying(160),
    signal_generated_at timestamp with time zone,
    duration_ticks integer NOT NULL DEFAULT 5,
    entry_spot numeric(18, 6),
    exit_spot numeric(18, 6),
    deriv_status character varying(32),
    is_sold boolean NOT NULL DEFAULT false,
    reconciliation_attempts integer NOT NULL DEFAULT 0,
    last_reconciled_at timestamp with time zone,
    ambiguous_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_trade_metadata_pkey PRIMARY KEY (request_id),
    CONSTRAINT demo_trade_metadata_source_chk CHECK (execution_source IN ('manual', 'bot')),
    CONSTRAINT demo_trade_metadata_strategy_chk CHECK (
        strategy_key IS NULL OR strategy_key IN ('v100_momentum_scalper', 'ema_strategy', 'rsi_strategy')
    )
);

CREATE INDEX IF NOT EXISTS idx_demo_trade_metadata_account_strategy
    ON public.demo_trade_metadata (demo_account_id, strategy_key, created_at DESC);

CREATE TABLE IF NOT EXISTS public.demo_bot_events (
    id bigserial PRIMARY KEY,
    demo_account_id character varying(64) NOT NULL,
    session_id character varying(64),
    strategy_key character varying(64),
    event_type character varying(64) NOT NULL,
    severity character varying(16) NOT NULL DEFAULT 'info',
    message text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_bot_events_severity_chk CHECK (severity IN ('info', 'warn', 'error', 'critical'))
);

CREATE INDEX IF NOT EXISTS idx_demo_bot_events_account_created
    ON public.demo_bot_events (demo_account_id, created_at DESC);
