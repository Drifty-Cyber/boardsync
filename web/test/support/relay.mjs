// A relay in front of the test database that behaves like a hosted one: it can
// demand TLS with a certificate from a private CA, and it can go away and come
// back. Also used by realtime/test.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { connect, createServer } from "node:net";
import { TLSSocket } from "node:tls";

/** @param {number} tag @param {...Buffer} parts */
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
/** @param {string} hex */
const oid = (hex) => der(0x06, Buffer.from(hex, "hex"));
/** @param {string} text */
const commonName = (text) => der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from(text)))));
/** @param {number} ms */
const time = (ms) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
const ECDSA_SHA256 = der(0x30, oid("2a8648ce3d040302"));

/**
 * A throwaway certificate, so no private key has to be committed.
 *
 * @param {string} subject
 * @param {{ name: string, key: import("node:crypto").KeyObject }} [issuer] itself when left out, as a CA
 */
function certificate(subject, issuer) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const extension = issuer
    ? der(0x30, oid("551d11"), der(0x04, der(0x30, der(0x82, Buffer.from(subject))))) // DNS name
    : der(0x30, oid("551d13"), der(0x01, Buffer.from([255])), der(0x04, der(0x30, der(0x01, Buffer.from([255]))))); // may sign others
  const body = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ECDSA_SHA256,
    commonName(issuer?.name ?? subject),
    der(0x30, time(Date.now() - 3_600_000), time(Date.now() + 86_400_000)),
    commonName(subject),
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, extension)),
  );
  const full = der(0x30, body, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign("sha256", body, issuer?.key ?? privateKey)));
  const pem = `-----BEGIN CERTIFICATE-----\n${full.toString("base64").replace(/(.{64})(?!$)/g, "$1\n")}\n-----END CERTIFICATE-----\n`;
  return { pem, key: privateKey, name: subject };
}

export const createCa = (name = "Test project CA") => certificate(name);

/**
 * @param {string} databaseUrl
 * @param {{ ca?: ReturnType<typeof createCa>, noTls?: boolean }} [options] `ca`: require TLS, with a
 *   certificate for "localhost" signed by it. `noTls`: answer that TLS is not supported.
 */
export async function startRelay(databaseUrl, { ca, noTls = false } = {}) {
  const target = new URL(databaseUrl);
  const server = ca && certificate("localhost", ca);
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  let down = false;
  let bytesAfterRefusal = 0;

  const listener = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => sockets.delete(socket));
    if (down) return void socket.destroy();

    /** @param {import("node:stream").Duplex} client */
    const pipe = (client) => {
      const upstream = connect(Number(target.port || 5432), target.hostname);
      upstream.on("error", () => socket.destroy());
      client.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
      upstream.on("close", () => socket.destroy());
      client.pipe(upstream).pipe(client);
    };
    if (!server && !noTls) return pipe(socket);

    socket.once("data", () => {
      if (!server) {
        socket.on("data", (data) => (bytesAfterRefusal += data.length));
        return void socket.write("N");
      }
      socket.write("S");
      pipe(new TLSSocket(socket, { isServer: true, key: server.key.export({ type: "pkcs8", format: "pem" }), cert: server.pem }));
    });
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (listener.address());

  return {
    /** @param {string} [host] */
    url(host = "localhost") {
      const url = new URL(databaseUrl);
      url.hostname = host;
      url.port = String(port);
      return url.toString();
    },
    /** Cuts every connection and refuses new ones, like a service that is powered off, until told otherwise. @param {boolean} value */
    setDown(value) {
      down = value;
      if (value) for (const socket of sockets) socket.destroy();
    },
    /** What a client sent in plain text after hearing that TLS is not available. */
    leaked: () => bytesAfterRefusal,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => listener.close(resolve));
    },
  };
}
