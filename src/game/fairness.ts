import { createHash, createHmac, randomBytes } from "node:crypto";

export function generateServerSeed(): { serverSeed: string; serverSeedHash: string } {
  const serverSeed = randomBytes(32).toString("hex");
  const serverSeedHash = sha256Hex(serverSeed);
  return { serverSeed, serverSeedHash };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeClientSeed(roomCode: string, playerPubkeys: readonly string[]): string {
  const sorted = [...playerPubkeys].map((p) => p.toLowerCase()).sort();
  return sha256Hex(`${roomCode.toUpperCase()}:${sorted.join(",")}`);
}

export function deriveFirstPlayerIndex(serverSeed: string, clientSeed: string): number {
  const digest = createHmac("sha256", serverSeed).update(`${clientSeed}:coinflip`, "utf8").digest();
  return digest[0] & 1;
}
