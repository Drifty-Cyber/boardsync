import { loadConfig } from "./config.js";
import { Database } from "./db.js";
import { NotifyListener } from "./notify.js";
import { RealtimeServer } from "./server.js";

const config = loadConfig();
const db = Database.connect(config.connection, config.dbSchema, config.dbPoolMax);
const server = new RealtimeServer(config, db);
const listener = new NotifyListener(config.connection, config.notifyChannel, server);

// Resolves only once LISTEN is active: no socket may be accepted while revocations would be missed.
await listener.start();
const address = await server.listen();
console.info(`Boardsync real-time server listening on ${address.address}:${address.port}`);

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.info(`${signal} received, flushing rooms`);
  await listener.stop();
  await server.close();
  await db.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
