import assert from "node:assert/strict";
import test from "node:test";
import { concedeGame, createInitialGameState, dropDisc, startGame } from "../src/game/engine.ts";
import { computeClientSeed, deriveFirstPlayerIndex, generateServerSeed, sha256Hex } from "../src/game/fairness.ts";
import type { RoomRecord } from "../src/types.ts";

function makeActiveRoom(): RoomRecord {
  const { serverSeed, serverSeedHash } = generateServerSeed();
  const room: RoomRecord = {
    id: "room-c4",
    code: "SC4WIN",
    name: "Connect 4 Test",
    hostPubkey: "a".repeat(64),
    status: "LOBBY",
    buyInGrains: 1_000_000n,
    maxPlayers: 2,
    state: createInitialGameState(1000),
    fairness: { serverSeed, serverSeedHash, clientSeed: null, firstPlayerIndex: null },
    createdAt: 1000,
    updatedAt: 1000,
  };
  room.state.players.push(
    { pubkey: "a".repeat(64), displayName: "Alice", funded: true, fundingSource: "NOTE", fundingRef: "ra", seatIndex: 0, color: "red", score: 0, conceded: false, timeoutStrikes: 0, joinedAt: 1000 },
    { pubkey: "b".repeat(64), displayName: "Bob", funded: true, fundingSource: "NOTE", fundingRef: "rb", seatIndex: 1, color: "gold", score: 0, conceded: false, timeoutStrikes: 0, joinedAt: 1000 },
  );
  startGame(room, 1000);
  return room;
}

test("coin flip fairness is deterministic and matches commit hash", () => {
  const { serverSeed, serverSeedHash } = generateServerSeed();
  assert.equal(sha256Hex(serverSeed), serverSeedHash);
  const c1 = computeClientSeed("SC4WIN", ["b".repeat(64), "a".repeat(64)]);
  const c2 = computeClientSeed("SC4WIN", ["a".repeat(64), "b".repeat(64)]);
  assert.equal(c1, c2);
  assert.equal(deriveFirstPlayerIndex(serverSeed, c1), deriveFirstPlayerIndex(serverSeed, c2));
});

test("horizontal connect 4 wins the game and highlights 4 winning cells", () => {
  const room = makeActiveRoom();
  const p0 = room.state.players[room.state.currentPlayerIndex].pubkey;
  const p1 = room.state.players[room.state.currentPlayerIndex === 0 ? 1 : 0].pubkey;

  dropDisc(room, p0, 0);
  dropDisc(room, p1, 0);
  dropDisc(room, p0, 1);
  dropDisc(room, p1, 1);
  dropDisc(room, p0, 2);
  dropDisc(room, p1, 2);
  const win = dropDisc(room, p0, 3);

  assert.equal(win.gameEnded, true);
  assert.equal(win.isDraw, false);
  assert.equal(room.status, "FINISHED");
  assert.equal(room.state.winnerPubkey, p0);
  assert.equal(room.state.winningCells.length, 4);
});

test("diagonal connect 4 wins cleanly", () => {
  const room = makeActiveRoom();
  const p0 = room.state.players[room.state.currentPlayerIndex].pubkey;
  const p1 = room.state.players[room.state.currentPlayerIndex === 0 ? 1 : 0].pubkey;

  // Build stair-step diagonal: (5,0), (4,1), (3,2), (2,3) for p0
  dropDisc(room, p0, 0); // (5,0) p0
  dropDisc(room, p1, 1); // (5,1) p1
  dropDisc(room, p0, 1); // (4,1) p0
  dropDisc(room, p1, 2); // (5,2) p1
  dropDisc(room, p0, 2); // (4,2) p0
  dropDisc(room, p1, 3); // (5,3) p1
  dropDisc(room, p0, 2); // (3,2) p0
  dropDisc(room, p1, 3); // (4,3) p1
  dropDisc(room, p0, 6); // filler
  dropDisc(room, p1, 3); // (3,3) p1
  const win = dropDisc(room, p0, 3); // (2,3) p0 -> diagonal!

  assert.equal(win.gameEnded, true);
  assert.equal(room.state.winnerPubkey, p0);
  assert.equal(room.state.winningCells.length, 4);
});

test("conceding awards forfeit win to opponent", () => {
  const room = makeActiveRoom();
  const res = concedeGame(room, room.state.players[0].pubkey);
  assert.equal(res.gameEnded, true);
  assert.equal(room.state.winnerPubkey, room.state.players[1].pubkey);
});
