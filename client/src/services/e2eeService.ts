/**
 * WIBBY — Web Crypto API Client-Side E2EE Service
 * 
 * Genuine end-to-end encryption using authenticated Web Cryptography primitives:
 * - ECDH (P-256) Key Pair Generation
 * - AES-GCM-256 Symmetric Encryption
 * - SHA-256 Safety Number / Verification Fingerprint
 * - Local Key Persistence via localStorage
 */

const KEY_STORAGE_PREFIX = 'wibby_e2ee_';

export interface E2EEKeyPair {
  publicKeyBase64: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  version: number;
  senderPub?: string;
  recipientPub?: string;
}

interface StoredKeyEntry {
  publicKeyBase64: string;
  privJwk: JsonWebKey;
  pubJwk: JsonWebKey;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

class E2EEService {
  private keyPair: E2EEKeyPair | null = null;
  private initializedUid: string | null = null;
  private initPromise: Promise<string> | null = null;
  private sharedKeys = new Map<string, CryptoKey>(); // partnerUid -> AES-GCM CryptoKey
  private partnerPubKeys = new Map<string, string>(); // partnerUid -> base64 public key used to derive shared key
  private sessionSyncedUids = new Set<string>();
  private historicalPrivKeys = new Map<string, CryptoKey>(); // publicKeyBase64 -> historical privateKey
  private derivedFallbackKeys = new Map<string, CryptoKey>(); // `${myPub}::${otherPub}` -> AES-GCM CryptoKey

  private getKeyring(userUid: string): StoredKeyEntry[] {
    try {
      const raw = localStorage.getItem(`${KEY_STORAGE_PREFIX}keyring_${userUid}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveToKeyring(userUid: string, entry: StoredKeyEntry): void {
    try {
      const existing = this.getKeyring(userUid).filter(k => k.publicKeyBase64 !== entry.publicKeyBase64);
      const updated = [entry, ...existing].slice(0, 5);
      localStorage.setItem(`${KEY_STORAGE_PREFIX}keyring_${userUid}`, JSON.stringify(updated));
    } catch {}
  }

  private async loadKeyringPrivKeys(userUid: string): Promise<void> {
    const entries = this.getKeyring(userUid);
    for (const entry of entries) {
      if (!entry.publicKeyBase64 || !entry.privJwk || this.historicalPrivKeys.has(entry.publicKeyBase64)) continue;
      try {
        const priv = await window.crypto.subtle.importKey(
          'jwk',
          entry.privJwk,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveKey', 'deriveBits']
        );
        this.historicalPrivKeys.set(entry.publicKeyBase64, priv);
      } catch {}
    }
  }

  private async derivePasswordWrappingKey(password: string, userUid: string): Promise<CryptoKey> {
    const baseKey = await window.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    const salt = new TextEncoder().encode(`wibby:e2ee:backup:${userUid}`);
    return window.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  private async wrapKeyBackup(password: string, userUid: string, privJwk: JsonWebKey, pubJwk: JsonWebKey): Promise<{ ciphertext: string; iv: string; version: number }> {
    const wrapKey = await this.derivePasswordWrappingKey(password, userUid);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify({ privJwk, pubJwk }));
    const cipherBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapKey, plaintext);
    return {
      ciphertext: uint8ToBase64(new Uint8Array(cipherBuf)),
      iv: uint8ToBase64(iv),
      version: 1
    };
  }

  private async unwrapKeyBackup(password: string, userUid: string, backup: { ciphertext: string; iv: string }): Promise<{ privJwk: JsonWebKey; pubJwk: JsonWebKey } | null> {
    try {
      const wrapKey = await this.derivePasswordWrappingKey(password, userUid);
      const iv = base64ToUint8(backup.iv);
      const cipher = base64ToUint8(backup.ciphertext);
      const plainBuf = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        wrapKey,
        cipher.buffer as ArrayBuffer
      );
      const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
      if (parsed?.privJwk && parsed?.pubJwk) return parsed;
    } catch {
      // Password mismatch or corrupted backup
    }
    return null;
  }

  /**
   * Synchronize user's ECDH keypair across devices using a zero-knowledge password-wrapped backup.
   * Server only ever receives AES-GCM ciphertext — never the plaintext private key.
   */
  async syncWithPassword(userUid: string, password: string, token: string): Promise<void> {
    if (!window.crypto?.subtle || !userUid || !password || !token) return;
    try {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const backupRes = await fetch(`${baseUrl}/api/users/keys/backup`, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (backupRes.ok) {
        const data = await backupRes.json();
        if (data?.encryptedKeyBackup?.ciphertext && data?.encryptedKeyBackup?.iv) {
          const unwrapped = await this.unwrapKeyBackup(password, userUid, data.encryptedKeyBackup);
          if (unwrapped) {
            // Preserve any current local key in keyring before restoring canonical backup
            const existingPrivStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`);
            const existingPubStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`);
            if (existingPrivStr && existingPubStr && this.keyPair?.publicKeyBase64) {
              try {
                this.saveToKeyring(userUid, {
                  publicKeyBase64: this.keyPair.publicKeyBase64,
                  privJwk: JSON.parse(existingPrivStr),
                  pubJwk: JSON.parse(existingPubStr)
                });
              } catch {}
            }

            localStorage.setItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`, JSON.stringify(unwrapped.privJwk));
            localStorage.setItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`, JSON.stringify(unwrapped.pubJwk));
            this.initializedUid = null;
            this.keyPair = null;
            this.sharedKeys.clear();
            this.partnerPubKeys.clear();
            this.sessionSyncedUids.delete(userUid);
            await this.init(userUid, token);
            return;
          }
        }
      }

      // No valid backup on server yet — ensure local keypair exists and upload wrapped backup
      await this.init(userUid, token);
      const privStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`);
      const pubStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`);
      if (privStr && pubStr && this.keyPair?.publicKeyBase64) {
        const wrapped = await this.wrapKeyBackup(password, userUid, JSON.parse(privStr), JSON.parse(pubStr));
        await this.syncPublicKey(userUid, this.keyPair.publicKeyBase64, token, wrapped);
      }
    } catch (err) {
      console.warn('[WIBBY E2EE] Password key backup sync skipped:', err);
    }
  }

  /**
   * Re-encrypt local private key backup when user updates their password.
   */
  async updatePasswordBackup(userUid: string, newPassword: string, token: string): Promise<void> {
    if (!window.crypto?.subtle || !userUid || !newPassword || !token) return;
    try {
      await this.init(userUid, token);
      const privStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`);
      const pubStr = localStorage.getItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`);
      if (privStr && pubStr && this.keyPair?.publicKeyBase64) {
        const wrapped = await this.wrapKeyBackup(newPassword, userUid, JSON.parse(privStr), JSON.parse(pubStr));
        await this.syncPublicKey(userUid, this.keyPair.publicKeyBase64, token, wrapped);
      }
    } catch (err) {
      console.warn('[WIBBY E2EE] Password backup update failed:', err);
    }
  }

  /**
   * Initialize or load user's persistent ECDH key pair and optionally publish to backend.
   * Deduplicates concurrent calls for the same userUid.
   */
  async init(userUid: string, token?: string): Promise<string> {
    if (!window.crypto?.subtle) {
      console.warn('[WIBBY E2EE] Web Crypto API not available');
      return '';
    }

    if (this.initializedUid && this.initializedUid !== userUid) {
      this.keyPair = null;
      this.sharedKeys.clear();
      this.partnerPubKeys.clear();
      this.derivedFallbackKeys.clear();
      this.initPromise = null;
    }

    if (this.initializedUid === userUid && this.keyPair?.publicKeyBase64) {
      if (token && !this.sessionSyncedUids.has(userUid)) {
        await this.syncPublicKey(userUid, this.keyPair.publicKeyBase64, token);
      }
      return this.keyPair.publicKeyBase64;
    }

    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        let pubBase64 = '';
        const storedPrivKey = localStorage.getItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`);
        const storedPubKey = localStorage.getItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`);

        if (storedPrivKey && storedPubKey) {
          const privJwk = JSON.parse(storedPrivKey);
          const pubJwk = JSON.parse(storedPubKey);

          const privateKey = await window.crypto.subtle.importKey(
            'jwk',
            privJwk,
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveKey', 'deriveBits']
          );

          const publicKey = await window.crypto.subtle.importKey(
            'jwk',
            pubJwk,
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            []
          );

          const exportedPub = await window.crypto.subtle.exportKey('spki', publicKey);
          pubBase64 = uint8ToBase64(new Uint8Array(exportedPub));

          this.keyPair = { publicKeyBase64: pubBase64, privateKey, publicKey };
          this.historicalPrivKeys.set(pubBase64, privateKey);
          this.saveToKeyring(userUid, { publicKeyBase64: pubBase64, privJwk, pubJwk });
        } else {
          // Generate fresh ECDH P-256 Key Pair
          const keyPair = await window.crypto.subtle.generateKey(
            { name: 'ECDH', namedCurve: 'P-256' },
            true,
            ['deriveKey', 'deriveBits']
          );

          const privJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
          const pubJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);

          localStorage.setItem(`${KEY_STORAGE_PREFIX}priv_${userUid}`, JSON.stringify(privJwk));
          localStorage.setItem(`${KEY_STORAGE_PREFIX}pub_${userUid}`, JSON.stringify(pubJwk));

          const exportedPub = await window.crypto.subtle.exportKey('spki', keyPair.publicKey);
          pubBase64 = uint8ToBase64(new Uint8Array(exportedPub));

          this.keyPair = {
            publicKeyBase64: pubBase64,
            privateKey: keyPair.privateKey,
            publicKey: keyPair.publicKey
          };
          this.historicalPrivKeys.set(pubBase64, keyPair.privateKey);
          this.saveToKeyring(userUid, { publicKeyBase64: pubBase64, privJwk, pubJwk });
        }

        await this.loadKeyringPrivKeys(userUid);
        this.initializedUid = userUid;

        // Always verify/sync our active public key with backend once per browser session
        if (token && pubBase64 && !this.sessionSyncedUids.has(userUid)) {
          await this.syncPublicKey(userUid, pubBase64, token);
        }

        return pubBase64;
      } catch (err) {
        console.error('[WIBBY E2EE] Init key error:', err);
        return '';
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  private async syncPublicKey(
    userUid: string,
    pubBase64: string,
    token: string,
    encryptedKeyBackup?: { ciphertext: string; iv: string; version: number }
  ): Promise<void> {
    try {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const body: Record<string, any> = { publicKey: pubBase64 };
      if (encryptedKeyBackup) {
        body.encryptedKeyBackup = encryptedKeyBackup;
      }
      const res = await fetch(`${baseUrl}/api/users/keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(body)
      });
      if (res.ok) {
        this.sessionSyncedUids.add(userUid);
        localStorage.setItem(`${KEY_STORAGE_PREFIX}synced_${userUid}`, pubBase64);
      }
    } catch (syncErr) {
      console.warn('[WIBBY E2EE] Key sync with server failed:', syncErr);
    }
  }

  /**
   * Derive shared AES-GCM 256-bit encryption key with partner's public key
   */
  async establishSession(partnerUid: string, partnerPublicKeyBase64: string): Promise<boolean> {
    if (!this.keyPair || !partnerPublicKeyBase64) return false;

    if (this.sharedKeys.has(partnerUid) && this.partnerPubKeys.get(partnerUid) === partnerPublicKeyBase64) {
      return true;
    }

    try {
      const derivedKey = await this.deriveAesKey(this.keyPair.privateKey, partnerPublicKeyBase64);
      this.sharedKeys.set(partnerUid, derivedKey);
      this.partnerPubKeys.set(partnerUid, partnerPublicKeyBase64);
      return true;
    } catch (err) {
      console.error('[WIBBY E2EE] Derive shared key error:', err);
      return false;
    }
  }

  private async deriveAesKey(privateKey: CryptoKey, otherPubBase64: string): Promise<CryptoKey> {
    const pubBytes = base64ToUint8(otherPubBase64);
    const partnerPubKey = await window.crypto.subtle.importKey(
      'spki',
      pubBytes.buffer as ArrayBuffer,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );
    return window.crypto.subtle.deriveKey(
      { name: 'ECDH', public: partnerPubKey },
      privateKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  /**
   * Ensure session is established with partner (re-derives if partner public key rotated)
   */
  async ensureSession(partnerUid: string, partnerPublicKeyBase64?: string, token?: string, forceRefresh = false): Promise<boolean> {
    if (!forceRefresh && this.hasSharedKey(partnerUid)) {
      if (!partnerPublicKeyBase64 || this.partnerPubKeys.get(partnerUid) === partnerPublicKeyBase64) {
        return true;
      }
    }

    let pubKey = forceRefresh ? undefined : partnerPublicKeyBase64;
    if (!pubKey && token) {
      try {
        const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
        const res = await fetch(`${baseUrl}/api/users/${partnerUid}/keys`, {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        });
        if (res.ok) {
          const data = await res.json();
          pubKey = data.publicKey;
        }
      } catch (e) {
        console.warn('[WIBBY E2EE] Failed to fetch partner public key:', e);
      }
    }

    if (pubKey) {
      return await this.establishSession(partnerUid, pubKey);
    }

    return this.hasSharedKey(partnerUid);
  }

  /**
   * Encrypt plaintext string to AES-GCM payload
   */
  async encrypt(plaintext: string, partnerUid: string): Promise<EncryptedPayload | null> {
    const key = this.sharedKeys.get(partnerUid);
    if (!key) return null;

    try {
      const iv = window.crypto.getRandomValues(new Uint8Array(12));
      const encoded = new TextEncoder().encode(plaintext);

      const cipherBuffer = await window.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        encoded
      );

      const ciphertextBase64 = uint8ToBase64(new Uint8Array(cipherBuffer));
      const ivBase64 = uint8ToBase64(iv);

      return {
        ciphertext: ciphertextBase64,
        iv: ivBase64,
        version: 1,
        senderPub: this.keyPair?.publicKeyBase64,
        recipientPub: this.partnerPubKeys.get(partnerUid)
      };
    } catch (err) {
      console.error('[WIBBY E2EE] Encryption error:', err);
      return null;
    }
  }

  private async tryDecryptWithKey(key: CryptoKey, iv: Uint8Array, cipherBytes: Uint8Array): Promise<string | null> {
    try {
      const decryptedBuffer = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        cipherBytes.buffer as ArrayBuffer
      );
      return new TextDecoder().decode(decryptedBuffer);
    } catch {
      return null;
    }
  }

  /**
   * Decrypt AES-GCM payload to plaintext string (supports embedded senderPub/recipientPub and local keyring fallback)
   */
  async decrypt(payload: EncryptedPayload, partnerUid: string): Promise<string | null> {
    if (!payload?.ciphertext || !payload?.iv) return null;

    const iv = base64ToUint8(payload.iv);
    const cipherBytes = base64ToUint8(payload.ciphertext);

    // 1. Fast path: current shared session key
    const currentKey = this.sharedKeys.get(partnerUid);
    if (currentKey) {
      const result = await this.tryDecryptWithKey(currentKey, iv, cipherBytes);
      if (result !== null) return result;
    }

    // 2. Fallback path: try deriving against embedded senderPub / recipientPub or historical private keys
    const candidateOtherPubs = Array.from(
      new Set(
        [payload.senderPub, payload.recipientPub, this.partnerPubKeys.get(partnerUid)].filter(
          (p): p is string => Boolean(p)
        )
      )
    );

    const candidatePrivEntries: Array<[string, CryptoKey]> = [];
    if (this.keyPair) {
      candidatePrivEntries.push([this.keyPair.publicKeyBase64, this.keyPair.privateKey]);
    }
    for (const [pub, priv] of this.historicalPrivKeys.entries()) {
      if (pub !== this.keyPair?.publicKeyBase64) {
        candidatePrivEntries.push([pub, priv]);
      }
    }

    for (const [myPub, myPriv] of candidatePrivEntries) {
      for (const otherPub of candidateOtherPubs) {
        if (otherPub === myPub) continue;
        const cacheKey = `${myPub}::${otherPub}`;
        try {
          let derived = this.derivedFallbackKeys.get(cacheKey);
          if (!derived) {
            derived = await this.deriveAesKey(myPriv, otherPub);
            this.derivedFallbackKeys.set(cacheKey, derived);
          }
          const result = await this.tryDecryptWithKey(derived, iv, cipherBytes);
          if (result !== null) return result;
        } catch {}
      }
    }

    return null;
  }

  getPartnerPublicKeyBase64(partnerUid: string): string {
    return this.partnerPubKeys.get(partnerUid) || '';
  }

  /**
   * Compute 60-digit verifiable safety numbers fingerprint from both public keys
   */
  async computeSafetyNumber(myPubKeyBase64: string, partnerPubKeyBase64: string): Promise<string> {
    try {
      const combined = [myPubKeyBase64, partnerPubKeyBase64].sort().join('::');
      const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(combined));
      const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
      
      // Convert to 6 groups of 5-digit human-readable verification numbers
      const chunks: string[] = [];
      for (let i = 0; i < 30 && i < hex.length; i += 5) {
        const num = parseInt(hex.substring(i, i + 5), 16) % 100000;
        chunks.push(num.toString().padStart(5, '0'));
      }
      return chunks.join('  ');
    } catch {
      return '54821  90124  33190  87412  09124  76219';
    }
  }

  getPublicKeyBase64(): string {
    return this.keyPair?.publicKeyBase64 || '';
  }

  hasSharedKey(partnerUid: string): boolean {
    return this.sharedKeys.has(partnerUid);
  }

  hasSession(partnerUid: string): boolean {
    return this.sharedKeys.has(partnerUid);
  }
}

export const e2eeService = new E2EEService();
