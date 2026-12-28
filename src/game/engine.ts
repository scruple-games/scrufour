import type { DiscColor, GameState, PlayerState, RoomRecord, TurnActionLog } from "../types.ts";
import { computeClientSeed, deriveFirstPlayerIndex } from "./fairness.ts";

export const ROWS = 6;
export const COLS = 7;

export class GameRuleError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "GameRuleError";
    this.status = status;
  }
}

export function createEmptyBoard(): Array<Array<DiscColor | null>> {
  return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => null));
}

export function createInitialGameState(now = Math.floor(Date.now() / 1000)): GameState {
  return {
    board: createEmptyBoard(),
    players: [],
    currentPlayerIndex: 0,
    turnNumber: 0,
    turnStartedAt: now,
    lastDrop: null,
    winningCells: [],
    isDraw: false,
    winnerPubkey: null,
    endReason: null,
    moves: [],
    logs: [],
    nextLogSeq: 1,
  };
}

export function pushLog(
  state: GameState,
  entry: Omit<TurnActionLog, "seq" | "timestamp">,
  now = Math.floor(Date.now() / 1000),
): void {
  state.logs.push({ ...entry, seq: state.nextLogSeq++, timestamp: now });
  if (state.logs.length > 200) state.logs = state.logs.slice(-200);
}

export function findWinningCells(
  board: ReadonlyArray<ReadonlyArray<DiscColor | null>>,
  row: number,
  col: number,
  color: DiscColor,
): Array<{ row: number; col: number }> {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (const [dr, dc] of dirs) {
    const line: Array<{ row: number; col: number }> = [{ row, col }];
    for (let step = 1; step < 4; step++) {
      const r = row + dr * step;
      const c = col + dc * step;
      if (r < 0 || r >= ROWS || c < 0 || c >= COLS || board[r][c] !== color) break;
      line.push({ row: r, col: c });
    }
    for (let step = 1; step < 4; step++) {
      const r = row - dr * step;
      const c = col - dc * step;
      if (r < 0 || r >= ROWS || c < 0 || c >= COLS || board[r][c] !== color) break;
      line.push({ row: r, col: c });
    }
    if (line.length >= 4) return line;
  }
  return [];
}

function isBoardFull(board: ReadonlyArray<ReadonlyArray<DiscColor | null>>): boolean {
  return board[0].every((cell) => cell !== null);
}

function assertCurrentPlayer(room: RoomRecord, pubkey: string): PlayerState {
  if (room.status !== "ACTIVE") throw new GameRuleError("Game is not currently active", 409);
  const current = room.state.players[room.state.currentPlayerIndex];
  if (!current || current.pubkey !== pubkey) throw new GameRuleError("It is not your turn", 403);
  if (current.conceded) throw new GameRuleError("You have already conceded", 403);
  return current;
}

export function startGame(room: RoomRecord, now = Math.floor(Date.now() / 1000)): void {
  if (room.status !== "LOBBY") throw new GameRuleError("Room has already started or ended", 409);
  if (room.state.players.length !== 2) throw new GameRuleError("Exactly 2 players are required for ScruFour");
  if (!room.state.players.every((p) => p.funded)) {
    throw new GameRuleError("Both players must fund their buy-in before starting");
  }

  const clientSeed = computeClientSeed(room.code, room.state.players.map((p) => p.pubkey));
  const firstIdx = deriveFirstPlayerIndex(room.fairness.serverSeed, clientSeed);
  room.fairness.clientSeed = clientSeed;
  room.fairness.firstPlayerIndex = firstIdx;

  room.state.players[0].seatIndex = 0;
  room.state.players[0].color = "red";
  room.state.players[0].score = 0;
  room.state.players[0].conceded = false;
  room.state.players[0].timeoutStrikes = 0;

  room.state.players[1].seatIndex = 1;
  room.state.players[1].color = "gold";
  room.state.players[1].score = 0;
  room.state.players[1].conceded = false;
  room.state.players[1].timeoutStrikes = 0;

  room.state.board = createEmptyBoard();
  room.state.currentPlayerIndex = firstIdx;
  room.state.turnNumber = 1;
  room.state.turnStartedAt = now;
  room.state.lastDrop = null;
  room.state.winningCells = [];
  room.state.isDraw = false;
  room.state.winnerPubkey = null;
  room.state.endReason = null;
  room.state.moves = [];
  room.status = "ACTIVE";
  room.updatedAt = now;

  const starter = room.state.players[firstIdx];
  pushLog(
    room.state,
    {
      actorPubkey: starter.pubkey,
      type: "ROOM",
      summary: `Match started! Fair coin flip: ${starter.displayName} (${starter.color.toUpperCase()}) moves first.`,
    },
    now,
  );
}

export function dropDisc(
  room: RoomRecord,
  pubkey: string,
  col: number,
  now = Math.floor(Date.now() / 1000),
): { row: number; col: number; gameEnded: boolean; isDraw: boolean } {
  const player = assertCurrentPlayer(room, pubkey);
  if (!Number.isInteger(col) || col < 0 || col >= COLS) {
    throw new GameRuleError(`Column must be between 0 and ${COLS - 1}.`);
  }

  let targetRow = -1;
  for (let r = ROWS - 1; r >= 0; r--) {
    if (room.state.board[r][col] === null) {
      targetRow = r;
      break;
    }
  }
  if (targetRow === -1) throw new GameRuleError("That column is full!");

  room.state.board[targetRow][col] = player.color;
  room.state.lastDrop = { row: targetRow, col, color: player.color };
  room.state.moves.push({
    turn: room.state.turnNumber,
    col,
    row: targetRow,
    color: player.color,
    pubkey,
  });
  player.timeoutStrikes = 0;

  pushLog(
    room.state,
    {
      actorPubkey: pubkey,
      type: "DROP",
      summary: `${player.displayName} dropped a ${player.color} disc in column ${col + 1}.`,
    },
    now,
  );

  const winCells = findWinningCells(room.state.board, targetRow, col, player.color);
  if (winCells.length >= 4) {
    room.state.winningCells = winCells;
    room.status = "FINISHED";
    room.state.winnerPubkey = pubkey;
    room.state.isDraw = false;
    room.state.endReason = `${player.displayName} connected 4!`;
    room.updatedAt = now;
    for (const p of room.state.players) p.score = p.pubkey === pubkey ? 1 : 0;
    pushLog(room.state, { actorPubkey: pubkey, type: "END", summary: `🏆 ${player.displayName} connected 4 and wins the pool!` }, now);
    return { row: targetRow, col, gameEnded: true, isDraw: false };
  }

  if (isBoardFull(room.state.board)) {
    room.status = "FINISHED";
    room.state.isDraw = true;
    room.state.winnerPubkey = null;
    room.state.endReason = "Draw — board is full (50/50 split)";
    room.updatedAt = now;
    for (const p of room.state.players) p.score = 1; // Equal split!
    pushLog(room.state, { actorPubkey: "SYSTEM", type: "END", summary: "Draw! Board is full — pool split 50/50." }, now);
    return { row: targetRow, col, gameEnded: true, isDraw: true };
  }

  room.state.currentPlayerIndex = room.state.currentPlayerIndex === 0 ? 1 : 0;
  room.state.turnNumber += 1;
  room.state.turnStartedAt = now;
  room.updatedAt = now;
  return { row: targetRow, col, gameEnded: false, isDraw: false };
}

export function concedeGame(
  room: RoomRecord,
  pubkey: string,
  reason = "conceded",
  now = Math.floor(Date.now() / 1000),
): { gameEnded: boolean } {
  if (room.status !== "ACTIVE") throw new GameRuleError("Game is not active", 409);
  const player = room.state.players.find((p) => p.pubkey === pubkey);
  if (!player) throw new GameRuleError("Player not in room", 404);
  if (player.conceded) throw new GameRuleError("Player already conceded", 409);

  player.conceded = true;
  const winner = room.state.players.find((p) => p.pubkey !== pubkey)!;
  room.status = "FINISHED";
  room.state.winnerPubkey = winner.pubkey;
  room.state.isDraw = false;
  room.state.endReason = `${player.displayName} ${reason}`;
  room.updatedAt = now;
  for (const p of room.state.players) p.score = p.pubkey === winner.pubkey ? 1 : 0;

  pushLog(room.state, { actorPubkey: pubkey, type: "CONCEDE", summary: `${player.displayName} ${reason}.` }, now);
  pushLog(room.state, { actorPubkey: winner.pubkey, type: "END", summary: `🏆 ${winner.displayName} wins by forfeit!` }, now);
  return { gameEnded: true };
}

export function resolveTimeout(
  room: RoomRecord,
  turnTimeoutSecs: number,
  maxStrikes: number,
  abandonTimeoutSecs: number,
  now = Math.floor(Date.now() / 1000),
): { gameEnded: boolean; action: string } {
  if (room.status !== "ACTIVE") throw new GameRuleError("Game is not active", 409);
  const elapsed = now - room.state.turnStartedAt;
  const current = room.state.players[room.state.currentPlayerIndex];
  if (elapsed >= abandonTimeoutSecs && current && !current.conceded) {
    const res = concedeGame(room, current.pubkey, "timed out (abandoned)", now);
    return { gameEnded: res.gameEnded, action: "ABANDON_CONCEDE" };
  }
  if (elapsed < turnTimeoutSecs) {
    throw new GameRuleError(`Turn timer has not expired yet (${turnTimeoutSecs - elapsed}s remaining).`, 409);
  }
  current.timeoutStrikes += 1;
  pushLog(
    room.state,
    { actorPubkey: current.pubkey, type: "TIMEOUT", summary: `${current.displayName} timed out (strike ${current.timeoutStrikes}/${maxStrikes}).` },
    now,
  );
  if (current.timeoutStrikes >= maxStrikes) {
    const res = concedeGame(room, current.pubkey, `forfeited after ${maxStrikes} timeout strikes`, now);
    return { gameEnded: res.gameEnded, action: "STRIKEOUT_CONCEDE" };
  }
  room.state.currentPlayerIndex = room.state.currentPlayerIndex === 0 ? 1 : 0;
  room.state.turnNumber += 1;
  room.state.turnStartedAt = now;
  room.updatedAt = now;
  return { gameEnded: false, action: "TIMEOUT_SKIP" };
}

export function sanitizeRoomForViewer(room: RoomRecord) {
  const revealed = room.status === "FINISHED" || room.status === "CANCELLED";
  const currentPlayer = room.state.players[room.state.currentPlayerIndex] ?? null;

  return {
    id: room.id,
    code: room.code,
    name: room.name,
    hostPubkey: room.hostPubkey,
    status: room.status,
    buyInGrains: room.buyInGrains.toString(),
    poolGrains: (room.buyInGrains * BigInt(room.state.players.filter((p) => p.funded).length)).toString(),
    maxPlayers: room.maxPlayers,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    state: {
      board: room.state.board,
      currentPlayerIndex: room.state.currentPlayerIndex,
      currentPlayerPubkey: room.status === "ACTIVE" ? (currentPlayer?.pubkey ?? null) : null,
      turnNumber: room.state.turnNumber,
      turnStartedAt: room.state.turnStartedAt,
      lastDrop: room.state.lastDrop,
      winningCells: room.state.winningCells,
      isDraw: room.state.isDraw,
      winnerPubkey: room.state.winnerPubkey,
      endReason: room.state.endReason,
      moves: room.state.moves,
      logs: room.state.logs,
      players: room.state.players.map((p) => ({
        pubkey: p.pubkey,
        displayName: p.displayName,
        funded: p.funded,
        fundingSource: p.fundingSource,
        seatIndex: p.seatIndex,
        color: p.color,
        score: p.score,
        conceded: p.conceded,
        timeoutStrikes: p.timeoutStrikes,
        joinedAt: p.joinedAt,
      })),
    },
    fairness: {
      serverSeedHash: room.fairness.serverSeedHash,
      serverSeed: revealed ? room.fairness.serverSeed : null,
      revealed,
      clientSeed: room.fairness.clientSeed,
      firstPlayerIndex: room.fairness.firstPlayerIndex,
    },
  };
}
