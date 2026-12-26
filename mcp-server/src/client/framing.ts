/**
 * Bounded 4-byte uint32 big-endian length-prefixed IPC v1 frame codec.
 *
 * Wire format matches browser/components/zoar/mcp/IpcFraming.sys.mjs:
 *   [4-byte uint32 BE payloadLength][UTF-8 JSON payload]
 *
 * Security invariant:
 *   Validates payloadLength against MAX_IPC_FRAME_BYTES (64 KiB) BEFORE
 *   allocating payload buffers or parsing JSON.
 */

import { ZoarMcpError } from "../errors/codes.js";

export const IPC_PROTOCOL_VERSION = 1;
export const MAX_IPC_FRAME_BYTES = 65_536;
export const FRAME_HEADER_BYTES = 4;

export function encodeIpcFrame(payload: unknown): Buffer {
  const json = JSON.stringify(payload);
  const body = Buffer.from(json, "utf8");
  if (body.length === 0 || body.length > MAX_IPC_FRAME_BYTES) {
    throw new ZoarMcpError(
      "INVALID_INPUT",
      `IPC frame size (${body.length}) outside allowed bounds 1..${MAX_IPC_FRAME_BYTES}.`
    );
  }
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, FRAME_HEADER_BYTES);
  return frame;
}

export class IpcFrameDecoder {
  readonly #maxBytes: number;
  readonly #headerBuf = Buffer.alloc(FRAME_HEADER_BYTES);
  #headerFilled = 0;
  #expectedBodyLen = -1;
  #bodyBuf: Buffer | null = null;
  #bodyFilled = 0;

  constructor(maxBytes = MAX_IPC_FRAME_BYTES) {
    this.#maxBytes = maxBytes;
  }

  get hasPartialFrame(): boolean {
    return this.#headerFilled > 0 || this.#expectedBodyLen >= 0;
  }

  reset(): void {
    this.#headerFilled = 0;
    this.#expectedBodyLen = -1;
    this.#bodyBuf = null;
    this.#bodyFilled = 0;
  }

  push(chunk: Buffer): unknown[] {
    const messages: unknown[] = [];
    let offset = 0;

    while (offset < chunk.length) {
      if (this.#expectedBodyLen < 0) {
        const need = FRAME_HEADER_BYTES - this.#headerFilled;
        const take = Math.min(need, chunk.length - offset);
        chunk.copy(this.#headerBuf, this.#headerFilled, offset, offset + take);
        this.#headerFilled += take;
        offset += take;

        if (this.#headerFilled === FRAME_HEADER_BYTES) {
          const declaredLen = this.#headerBuf.readUInt32BE(0);
          this.#headerFilled = 0;
          if (declaredLen === 0 || declaredLen > this.#maxBytes) {
            this.reset();
            throw new ZoarMcpError(
              "INVALID_INPUT",
              `IPC frame length ${declaredLen} outside allowed range 1..${this.#maxBytes}.`
            );
          }
          this.#expectedBodyLen = declaredLen;
          this.#bodyBuf = Buffer.allocUnsafe(declaredLen);
          this.#bodyFilled = 0;
        }
      } else {
        const need = this.#expectedBodyLen - this.#bodyFilled;
        const take = Math.min(need, chunk.length - offset);
        chunk.copy(this.#bodyBuf!, this.#bodyFilled, offset, offset + take);
        this.#bodyFilled += take;
        offset += take;

        if (this.#bodyFilled === this.#expectedBodyLen) {
          const completed = this.#bodyBuf!;
          this.reset();
          try {
            messages.push(JSON.parse(completed.toString("utf8")));
          } catch {
            throw new ZoarMcpError(
              "INVALID_INPUT",
              "IPC frame payload is malformed JSON."
            );
          }
        }
      }
    }

    return messages;
  }
}
