/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * In-memory ephemeral credential & grant lifecycle manager for Zoar MCP M5-02.
 *
 * Security invariants:
 * - Uses platform CSPRNG (crypto.getRandomValues) and NSS SHA-256 (nsICryptoHash)
 *   with constant-time digest comparison — zero custom cryptographic primitives.
 * - Credentials are short-lived, memory-only (zero disk/pref/SessionStore persistence).
 * - Raw credential bytes are NEVER retained after issuance (only SHA-256 hash stored).
 * - Grants are strictly bound to: agentId, instanceId, profileHash, capabilities,
 *   issuedAt, expiresAt, and revocationEpoch.
 * - Per-grant bounded replay protection rejects duplicate nonces or request IDs.
 */

const DEFAULT_CREDENTIAL_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_REPLAY_WINDOW_ENTRIES = 1024;
const MAX_CLOCK_SKEW_MS = 60_000;

const utf8Encoder = new TextEncoder();

export function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function sha256Bytes(text) {
  const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(
    Ci.nsICryptoHash
  );
  hasher.init(Ci.nsICryptoHash.SHA256);
  const data = utf8Encoder.encode(text);
  hasher.update(data, data.length);
  const raw = hasher.finish(false);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i) & 0xff;
  }
  return out;
}

export function sha256Hex(text) {
  const bytes = sha256Bytes(text);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function constantTimeEqual(a, b) {
  if (
    !(a instanceof Uint8Array) ||
    !(b instanceof Uint8Array) ||
    a.length !== b.length ||
    a.length === 0
  ) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

class BoundedReplaySet {
  #set = new Set();
  #queue = [];
  #maxSize;

  constructor(maxSize = MAX_REPLAY_WINDOW_ENTRIES) {
    this.#maxSize = maxSize;
  }

  has(value) {
    return this.#set.has(value);
  }

  add(value) {
    if (this.#set.has(value)) {
      return false;
    }
    this.#set.add(value);
    this.#queue.push(value);
    if (this.#queue.length > this.#maxSize) {
      const oldest = this.#queue.shift();
      this.#set.delete(oldest);
    }
    return true;
  }

  clear() {
    this.#set.clear();
    this.#queue.length = 0;
  }
}

export class CredentialService {
  #instanceId;
  #profileHash;
  #ttlMs;
  #now;
  #revocationEpoch = 1;
  #grants = new Map();

  constructor({
    instanceId,
    profileHash,
    ttlMs = DEFAULT_CREDENTIAL_TTL_MS,
    now = () => Date.now(),
  }) {
    this.#instanceId = instanceId;
    this.#profileHash = profileHash;
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  get instanceId() {
    return this.#instanceId;
  }

  get profileHash() {
    return this.#profileHash;
  }

  get revocationEpoch() {
    return this.#revocationEpoch;
  }

  /**
   * Issues a new ephemeral 256-bit credential bound to instance/profile/epoch.
   * Returns { grantSummary, credential } — caller must hand credential once over
   * the local pairing channel and NEVER persist or log it.
   */
  issueGrant({ claimedLabel, capabilities = ["connection"], ttlMs = null }) {
    const allowedCaps = capabilities.filter(c => c === "connection");
    if (allowedCaps.length === 0 || allowedCaps.length !== capabilities.length) {
      throw new Error("M5-02 only permits connection-only capability grants.");
    }
    const agentId = `agent-${randomHex(12)}`;
    const credential = randomHex(32); // 256 bits of CSPRNG entropy
    const credentialHash = sha256Bytes(credential);
    const issuedAt = this.#now();
    const effectiveTtl =
      typeof ttlMs === "number" && ttlMs > 0 ? ttlMs : this.#ttlMs;
    const expiresAt = issuedAt + effectiveTtl;

    const record = {
      agentId,
      claimedLabel,
      credentialHash,
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      capabilities: Object.freeze([...allowedCaps]),
      issuedAt,
      expiresAt,
      revocationEpoch: this.#revocationEpoch,
      revoked: false,
      seenNonces: new BoundedReplaySet(),
      seenRequestIds: new BoundedReplaySet(),
    };
    this.#grants.set(agentId, record);

    return {
      credential,
      grant: this.#publicSummary(record),
    };
  }

  #publicSummary(record) {
    return Object.freeze({
      agentId: record.agentId,
      claimedLabel: record.claimedLabel,
      instanceId: record.instanceId,
      profileHash: record.profileHash,
      capabilities: record.capabilities,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
      revocationEpoch: record.revocationEpoch,
    });
  }

  /**
   * Validates an authenticated IPC request against all security invariants.
   */
  authenticate({
    agentId,
    credential,
    instanceId,
    nonce,
    requestId,
    timestamp = null,
    requiredCapability = "connection",
  }) {
    if (instanceId !== this.#instanceId) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Browser instance mismatch.",
      };
    }

    const record = this.#grants.get(agentId);
    if (!record) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Unknown or inactive agent identity.",
      };
    }

    if (record.revoked || record.revocationEpoch !== this.#revocationEpoch) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Agent credential has been revoked.",
      };
    }

    const now = this.#now();
    if (now >= record.expiresAt) {
      this.#grants.delete(agentId);
      return {
        ok: false,
        code: "APPROVAL_EXPIRED",
        message: "Agent credential has expired.",
      };
    }

    const candidateHash = sha256Bytes(credential);
    if (!constantTimeEqual(candidateHash, record.credentialHash)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Invalid agent credential.",
      };
    }

    if (!record.capabilities.includes(requiredCapability)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: `Capability '${requiredCapability}' is not granted.`,
      };
    }

    if (timestamp !== null && Math.abs(now - timestamp) > MAX_CLOCK_SKEW_MS) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Request timestamp outside permitted window.",
      };
    }

    if (record.seenNonces.has(nonce) || record.seenRequestIds.has(requestId)) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "Replayed request nonce or request id rejected.",
      };
    }

    record.seenNonces.add(nonce);
    record.seenRequestIds.add(requestId);

    return {
      ok: true,
      grant: this.#publicSummary(record),
    };
  }

  /**
   * Re-checks grant validity immediately before releasing a response.
   */
  isGrantCurrentlyValid(agentId, expectedEpoch = this.#revocationEpoch) {
    const record = this.#grants.get(agentId);
    if (!record) {
      return false;
    }
    if (
      record.revoked ||
      record.revocationEpoch !== expectedEpoch ||
      record.revocationEpoch !== this.#revocationEpoch
    ) {
      return false;
    }
    if (this.#now() >= record.expiresAt) {
      this.#grants.delete(agentId);
      return false;
    }
    return true;
  }

  revokeAgent(agentId) {
    const record = this.#grants.get(agentId);
    if (!record) {
      return false;
    }
    record.revoked = true;
    record.seenNonces.clear();
    record.seenRequestIds.clear();
    this.#grants.delete(agentId);
    return true;
  }

  revokeAll() {
    this.#revocationEpoch += 1;
    const revokedIds = [...this.#grants.keys()];
    for (const record of this.#grants.values()) {
      record.revoked = true;
      record.seenNonces.clear();
      record.seenRequestIds.clear();
    }
    this.#grants.clear();
    return revokedIds;
  }

  listActiveGrants() {
    const now = this.#now();
    const active = [];
    for (const [agentId, record] of this.#grants.entries()) {
      if (
        record.revoked ||
        record.revocationEpoch !== this.#revocationEpoch ||
        now >= record.expiresAt
      ) {
        this.#grants.delete(agentId);
        continue;
      }
      active.push(this.#publicSummary(record));
    }
    return active;
  }
}
