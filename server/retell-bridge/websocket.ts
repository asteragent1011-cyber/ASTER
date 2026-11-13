// A minimal RFC 6455 WebSocket server endpoint: text frames, ping/pong and
// close, which is all Retell's custom-LLM protocol uses. ASTER has no
// WebSocket dependency, and this one connection type does not justify one.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Retell sends transcripts; a long call stays well under this. */
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

export interface ServerWebSocket {
  send(text: string): void;
  close(code?: number): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  readonly open: boolean;
}

export function acceptKey(key: string): string {
  return createHash("sha1").update(key + GUID).digest("base64");
}

function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const header = length < 126 ? Buffer.alloc(2) : length < 65_536 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (length < 126) header[1] = length;
  else if (length < 65_536) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Complete the upgrade handshake on `socket`, or answer 400 and return null. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer): ServerWebSocket | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || String(req.headers.upgrade).toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  const messageListeners: Array<(text: string) => void> = [];
  const closeListeners: Array<() => void> = [];
  let open = true;
  let buffer: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentBytes = 0;

  const shutdown = () => {
    if (!open) return;
    open = false;
    for (const listener of closeListeners) listener();
  };
  const write = (opcode: number, payload: Buffer) => {
    if (open && !socket.destroyed) socket.write(frame(opcode, payload));
  };

  const parse = () => {
    for (;;) {
      if (buffer.length < 2) return;
      const fin = (buffer[0]! & 0x80) !== 0;
      const opcode = buffer[0]! & 0x0f;
      const masked = (buffer[1]! & 0x80) !== 0;
      let length = buffer[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE_BYTES)) return api.close(1009);
        length = Number(big);
        offset = 10;
      }
      // Clients must mask every frame (RFC 6455 §5.1).
      if (!masked) return api.close(1002);
      if (length > MAX_MESSAGE_BYTES) return api.close(1009);
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i % 4]!;
      buffer = buffer.subarray(offset + 4 + length);

      if (opcode === 0x8) {
        write(0x8, payload.subarray(0, 2));
        socket.end();
        shutdown();
        return;
      }
      if (opcode === 0x9) {
        write(0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        fragmentBytes += payload.length;
        if (fragmentBytes > MAX_MESSAGE_BYTES) return api.close(1009);
        if (fin) {
          const text = Buffer.concat(fragments).toString("utf8");
          fragments = [];
          fragmentBytes = 0;
          for (const listener of messageListeners) listener(text);
        }
        continue;
      }
      // binary and unknown opcodes are not part of this protocol
      return api.close(1003);
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    try {
      parse();
    } catch {
      api.close(1011);
    }
  });
  socket.on("close", shutdown);
  socket.on("error", shutdown);

  const api: ServerWebSocket = {
    get open() {
      return open;
    },
    send(text) {
      write(0x1, Buffer.from(text, "utf8"));
    },
    close(code = 1000) {
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      write(0x8, payload);
      socket.end();
      shutdown();
    },
    onMessage(listener) {
      messageListeners.push(listener);
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
  };
  if (buffer.length) queueMicrotask(parse);
  return api;
}
