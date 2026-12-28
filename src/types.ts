export type RoomStatus = "LOBBY" | "ACTIVE" | "FINISHED" | "CANCELLED";

export type LedgerEntryType = "BUY_IN" | "REFUND" | "SETTLEMENT_OUT";

export type SettlementClaimStatus = "PENDING" | "PROCESSING" | "CLAIMED_NOTE" | "MELTING" | "CONFIRMED" | "FAILED";

export type PayoutMethod = "NOTE" | "MELT";

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface UserSession {
  token: string;
  pubkey: string;
  createdAt: number;
  expiresAt: number;
}

export type DiscColor = "red" | "gold";

export interface PlayerState {
  pubkey: string;
  displayName: string;
  funded: boolean;
  fundingSource: string | null;
  fundingRef: string | null;
  seatIndex: number;
  color: DiscColor;
  /** 1 for winner, 0 for loser (both 1 on draw for 50/50 split). */
  score: number;
  conceded: boolean;
  timeoutStrikes: number;
  joinedAt: number;
}

export interface TurnActionLog {
  seq: number;
  timestamp: number;
  actorPubkey: string;
  type: "ROOM" | "DROP" | "TIMEOUT" | "CONCEDE" | "END" | "SETTLE";
  summary: string;
}

export interface GameState {
  /** 6 rows × 7 cols; 0 = top row, 5 = bottom row. Values: null | "red" | "gold". */
  board: Array<Array<DiscColor | null>>;
  players: PlayerState[];
  currentPlayerIndex: number;
  turnNumber: number;
  turnStartedAt: number;
  lastDrop: { row: number; col: number; color: DiscColor } | null;
  winningCells: Array<{ row: number; col: number }>;
  isDraw: boolean;
  winnerPubkey: string | null;
  endReason: string | null;
  moves: Array<{ turn: number; col: number; row: number; color: DiscColor; pubkey: string }>;
  logs: TurnActionLog[];
  nextLogSeq: number;
}

export interface RoomRecord {
  id: string;
  code: string;
  name: string;
  hostPubkey: string;
  status: RoomStatus;
  buyInGrains: bigint;
  maxPlayers: number;
  state: GameState;
  fairness: {
    serverSeed: string;
    serverSeedHash: string;
    clientSeed: string | null;
    firstPlayerIndex: number | null;
  };
  createdAt: number;
  updatedAt: number;
}

export interface LedgerEntry {
  roomId: string;
  seq: number;
  entryType: LedgerEntryType;
  fromAccount: string;
  toAccount: string;
  amountGrains: bigint;
  memo: string;
  idempotencyKey: string | null;
  createdAt: number;
}

export interface DepositRecord {
  id: string;
  roomId: string;
  pubkey: string;
  method: "QUOTE" | "NOTE";
  quoteId: string | null;
  depositAddress: string | null;
  noteHash: string | null;
  amountGrains: bigint;
  status: "PENDING" | "PAID" | "CREDITED" | "REJECTED";
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SettlementRecord {
  id: string;
  roomId: string;
  pubkey: string;
  reason: "GAME_WIN" | "REFUND";
  amountGrains: bigint;
  finalScore: number;
  rank: number;
  payoutMethod: PayoutMethod | null;
  payoutNote: string | null;
  meltAddress: string | null;
  meltQuoteId: string | null;
  meltTxid: string | null;
  meltConfirmations: number;
  status: SettlementClaimStatus;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}
