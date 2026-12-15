/**
 * Provider token encryption (`D-50`).
 *
 * AES-256-GCM under `TOKEN_ENC_KEY` (64 hex characters = 32 bytes). The stored
 * envelope is `v1:<keyId>:<iv>:<tag>:<ciphertext>` with base64url parts and a
 * 12-byte IV, so the row carries the key id that encrypted it. A rotated key can
 * therefore classify rows without decrypting them; a foreign key or a tampered
 * row fails the GCM authentication instead of returning garbage.
 *
 * The plaintext never leaves this module except to the caller that needs it at
 * call time (`NFR-14`); no error message here includes the token or the key.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const TOKEN_KEY_HEX_LENGTH = 64;

const VERSION = "v1";
const KEY_ID_LENGTH = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
/** base64url alphabet only; anything else is a corrupt row, not a token. */
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

/** The key is missing or unusable: nothing can be encrypted or decrypted. */
export class TokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenKeyError";
  }
}

/** The envelope is corrupt, from another key, or fails authentication. */
export class TokenCipherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenCipherError";
  }
}

export interface TokenCipher {
  /** First eight hex characters of the key; stored beside each envelope. */
  readonly keyId: string;
  encrypt(plaintext: string): string;
  decrypt(envelope: string): string;
}

export function createTokenCipher(secret: string | null | undefined): TokenCipher {
  const raw = typeof secret === "string" ? secret.trim() : "";
  if (raw === "") {
    throw new TokenKeyError(
      "TOKEN_ENC_KEY is not set. Provider tokens cannot be stored until it is configured.",
    );
  }
  if (!KEY_PATTERN.test(raw)) {
    throw new TokenKeyError(
      `TOKEN_ENC_KEY must be ${TOKEN_KEY_HEX_LENGTH} hex characters (32 bytes).`,
    );
  }

  const key = Buffer.from(raw, "hex");
  const keyId = raw.slice(0, KEY_ID_LENGTH).toLowerCase();

  return {
    keyId,

    encrypt(plaintext: string): string {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return [
        VERSION,
        keyId,
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(":");
    },

    decrypt(envelope: string): string {
      const parts = envelope.split(":");
      if (parts.length !== 5) {
        throw new TokenCipherError("The stored provider token envelope is unreadable.");
      }
      const [version, envelopeKeyId, ivPart, tagPart, dataPart] = parts;
      if (version !== VERSION) {
        throw new TokenCipherError(`Unsupported provider token envelope version "${version}".`);
      }
      if (envelopeKeyId !== keyId) {
        throw new TokenCipherError(
          `This token was encrypted with a different TOKEN_ENC_KEY (envelope key id ${envelopeKeyId}).`,
        );
      }
      if (
        !BASE64URL_PATTERN.test(ivPart) ||
        !BASE64URL_PATTERN.test(tagPart) ||
        !BASE64URL_PATTERN.test(dataPart)
      ) {
        throw new TokenCipherError("The stored provider token envelope is unreadable.");
      }
      const iv = Buffer.from(ivPart, "base64url");
      const tag = Buffer.from(tagPart, "base64url");
      if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
        throw new TokenCipherError("The stored provider token envelope is unreadable.");
      }
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(dataPart, "base64url")),
          decipher.final(),
        ]);
        return plaintext.toString("utf8");
      } catch {
        throw new TokenCipherError(
          "The stored provider token failed authentication: the key changed or the row was tampered with.",
        );
      }
    },
  };
}
