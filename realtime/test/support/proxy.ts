import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { TEST_DATABASE_URL } from "./schema.js";

/**
 * A TCP relay in front of Postgres that can lose a connection the way a network
 * does: silently, with both ends still believing it is open.
 */
export async function startProxy() {
  const target = new URL(TEST_DATABASE_URL);
  const links: Array<[Socket, Socket]> = [];
  let refusing = false;

  const server = createServer((client) => {
    client.on("error", () => undefined);
    if (refusing) return void client.destroy();
    const upstream = connect(Number(target.port || 5432), target.hostname);
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    client.pipe(upstream).pipe(client);
    links.push([client, upstream]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const url = new URL(TEST_DATABASE_URL);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as AddressInfo).port);

  return {
    url: url.toString(),
    /** New connections are cut at once while true. */
    refuse(value: boolean): void {
      refusing = value;
    },
    /** Existing connections stop carrying data but stay open. New ones work. */
    blackhole(): void {
      for (const [client, upstream] of links) {
        client.unpipe(upstream);
        upstream.unpipe(client);
      }
    },
    async close(): Promise<void> {
      for (const [client] of links) client.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
