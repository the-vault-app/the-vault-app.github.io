import { type Bytes, randomBytes, toBase64 } from './bytes';

/** The phone's fingerprint, used to get a secret that only this phone can give back. */
export interface Passkeys {
  supported(): Promise<boolean>;
  create(salt: Bytes): Promise<{ credentialId: Bytes; secret: Bytes | null }>;
  get(credentialId: Bytes, salt: Bytes): Promise<Bytes | null>;
  /** Tells the phone this one is no longer needed, so it can take it off its list. */
  forget(credentialId: Bytes): Promise<void>;
}

const asBytes = (value: BufferSource | undefined): Bytes | null => {
  if (!value) return null;
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
};

const secretOf = (credential: PublicKeyCredential): Bytes | null => asBytes(credential.getClientExtensionResults().prf?.results?.first);

export const devicePasskeys: Passkeys = {
  async supported() {
    if (typeof PublicKeyCredential === 'undefined' || !window.isSecureContext) return false;
    return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  },

  async create(salt) {
    const credential = (await navigator.credentials.create({
      publicKey: {
        rp: { name: 'The Vault' },
        user: { id: randomBytes(16), name: 'The Vault', displayName: 'The Vault' },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
        timeout: 60_000,
        extensions: { prf: { eval: { first: salt } } },
      },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error('No passkey was created');
    return { credentialId: new Uint8Array(credential.rawId), secret: secretOf(credential) };
  },

  async get(credentialId, salt) {
    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        allowCredentials: [{ type: 'public-key', id: credentialId, transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60_000,
        extensions: { prf: { eval: { first: salt } } },
      },
    })) as PublicKeyCredential | null;
    return credential && secretOf(credential);
  },

  async forget(credentialId) {
    const id = toBase64(credentialId).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    await PublicKeyCredential.signalUnknownCredential?.({ rpId: location.hostname, credentialId: id });
  },
};
