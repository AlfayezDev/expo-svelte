import { AsymmetricKeyObject, CryptoKey, KeyObject, SecretKeyObject, PublicKeyObject, PrivateKeyObject } from './classes';
import { generateKeyPair, generateKeyPairSync } from './generateKeyPair';
import { createSign, createVerify, sign, verify, Sign, Verify } from './signVerify';
import { publicEncrypt, publicDecrypt, privateEncrypt, privateDecrypt } from './publicCipher';
import { isCryptoKey, parseKeyEncoding, parsePrivateKeyEncoding, parsePublicKeyEncoding } from './utils';
import type { BinaryLike, JWK } from '../utils';
import type { SlhDsaKeyPairType } from '../utils';
interface KeyInputObject {
    key: BinaryLike | KeyObject | CryptoKey | JWK;
    format?: 'pem' | 'der' | 'jwk' | 'raw-public' | 'raw-private' | 'raw-seed';
    type?: 'pkcs1' | 'pkcs8' | 'spki' | 'sec1';
    passphrase?: BinaryLike;
    encoding?: BufferEncoding;
    asymmetricKeyType?: string;
    namedCurve?: string;
}
type KeyInput = BinaryLike | KeyInputObject | KeyObject | CryptoKey;
/** RNQC extension: imports an SLH-DSA private key off-thread. 'raw-private'
 * validates a complete key. 'raw-seed' derives the key from its 3n-byte seed.
 * The native call snapshots the ArrayBuffer before this function returns.
 */
export declare function createPrivateKeyAsync(input: {
    key: ArrayBuffer;
    format: 'raw-private' | 'raw-seed';
    asymmetricKeyType: SlhDsaKeyPairType;
}): Promise<PrivateKeyObject>;
declare function createSecretKey(key: BinaryLike): SecretKeyObject;
declare function createPublicKey(key: KeyInput): PublicKeyObject;
declare function createPrivateKey(key: KeyInput): PrivateKeyObject;
export interface GenerateKeyOptions {
    length: number;
}
declare function generateKeySync(type: 'aes' | 'hmac', options: GenerateKeyOptions): SecretKeyObject;
declare function generateKey(type: 'aes' | 'hmac', options: GenerateKeyOptions, callback: (err: Error | null, key?: SecretKeyObject) => void): void;
export { createSecretKey, createPublicKey, createPrivateKey, CryptoKey, generateKey, generateKeySync, generateKeyPair, generateKeyPairSync, AsymmetricKeyObject, KeyObject, createSign, createVerify, sign, verify, Sign, Verify, publicEncrypt, publicDecrypt, privateEncrypt, privateDecrypt, parsePublicKeyEncoding, parsePrivateKeyEncoding, parseKeyEncoding, SecretKeyObject, PublicKeyObject, PrivateKeyObject, isCryptoKey, };
//# sourceMappingURL=index.d.ts.map