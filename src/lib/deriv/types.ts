export type DerivAuthCredentials = {
  authMethod: "OAUTH" | "PAT";
  token: string;
  appId?: string | null;
};

export interface DerivRestAccount {
  account_id: string;
  balance: string;
  currency: string;
  group?: string;
  status: string;
  account_type: "demo" | "real";
}

export interface DerivActiveSymbol {
  underlying_symbol: string;
  underlying_symbol_name: string;
  market: string;
  subgroup?: string;
  submarket?: string;
  pip_size: number;
  exchange_is_open: number;
  is_trading_suspended: number;
  trade_count?: number;
}

export interface DerivContractForItem {
  contract_category: string;
  contract_category_display?: string;
  contract_type: string;
  contract_display?: string;
  barriers?: number;
  barrier?: string;
  high_barrier?: string;
  low_barrier?: string;
  default_stake?: number;
  expiry_type?: string;
  market?: string;
  submarket?: string;
  underlying_symbol?: string;
  min_contract_duration?: string;
  max_contract_duration?: string;
  multiplier_range?: number[];
  growth_rate_range?: number[];
  sentiment?: string;
  forward_starting_options?: unknown[];
}

export interface DerivTick {
  symbol: string;
  quote: number;
  bid?: number;
  ask?: number;
  epoch: number;
  pip_size?: number;
  id?: string;
}

export interface DerivCandle {
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface DerivProposalRequest {
  amount: number;
  basis: "stake" | "payout";
  contract_type: string;
  currency: string;
  underlying_symbol: string;
  duration?: number;
  duration_unit?: "t" | "s" | "m" | "h" | "d";
  barrier?: string;
  barrier2?: string;
  multiplier?: number;
  growth_rate?: number;
  limit_order?: {
    stop_loss?: number;
    take_profit?: number;
  };
}

export interface DerivProposalResponse {
  id: string;
  ask_price: number;
  payout: number;
  spot: number;
  spot_time: number;
  date_start?: number;
  date_expiry?: number;
  longcode: string;
  contract_details?: Record<string, unknown>;
}

export interface DerivBuyResponse {
  contract_id: number;
  transaction_id: number;
  buy_price: number;
  balance_after: number;
  payout: number;
  start_time: number;
  purchase_time: number;
  longcode: string;
  shortcode: string;
}

export interface DerivOpenContract {
  contract_id: number;
  account_id?: number;
  underlying?: string;
  underlying_symbol?: string;
  display_name?: string;
  contract_type: string;
  currency: string;
  buy_price: number;
  bid_price?: number;
  payout?: number;
  profit?: number;
  profit_percentage?: number;
  sell_price?: number;
  entry_spot?: number;
  entry_spot_display_value?: string;
  current_spot?: number;
  current_spot_display_value?: string;
  exit_tick?: number;
  barrier?: string;
  date_start?: number;
  date_expiry?: number;
  purchase_time?: number;
  sell_time?: number;
  is_expired?: number;
  is_settleable?: number;
  is_sold?: number;
  is_valid_to_sell?: number;
  is_valid_to_cancel?: number;
  status?: "open" | "sold" | "won" | "lost";
  longcode?: string;
  shortcode?: string;
  transaction_ids?: {
    buy?: number;
    sell?: number;
  };
}

export interface DerivProfitTableTx {
  contract_id: number;
  transaction_id: number;
  contract_type: string;
  underlying_symbol?: string;
  shortcode?: string;
  longcode?: string;
  buy_price: number;
  sell_price: number;
  payout: number;
  purchase_time: number;
  sell_time: number;
  duration_type?: string;
}

export interface DerivStatementTx {
  transaction_id: number;
  contract_id?: number;
  reference_id?: number;
  action_type: string;
  amount: number;
  balance_after: number;
  longcode?: string;
  shortcode?: string;
  payout?: number;
  purchase_time?: number;
  transaction_time: number;
}

export type WsConnectionStatus =
  | "CONNECTED"
  | "CONNECTING"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "ERROR";
