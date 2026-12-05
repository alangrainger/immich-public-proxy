import crypto from 'crypto'

/**
 * An encrypted value as stored in the session cookie. All fields are hex.
 * `tag` is the AES-GCM authentication tag: a payload whose ciphertext, IV or
 * tag was altered fails to decrypt instead of decrypting to garbage.
 */
export interface EncryptedPayload {
  iv: string
  cr: string
  tag: string
}

// A random 256-bit key per process: a restart invalidates every stored unlock
const key = crypto.randomBytes(32)
const algorithm = 'aes-256-gcm'
// 96-bit IV, the size GCM is specified for
const IV_BYTES = 12

/**
 * Encrypt text for the session cookie (AES-256-GCM, fresh random IV).
 * Returns empty fields if encryption fails, which `decrypt` rejects.
 */
export function encrypt (text: string): EncryptedPayload {
  try {
    const iv = crypto.randomBytes(IV_BYTES)
    const cipher = crypto.createCipheriv(algorithm, key, iv)
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return {
      iv: iv.toString('hex'),
      cr: encrypted.toString('hex'),
      tag: cipher.getAuthTag().toString('hex')
    }
  } catch (e) { }
  return { iv: '', cr: '', tag: '' }
}

/**
 * Decrypt a payload from the session cookie. Returns '' for anything that
 * does not authenticate: tampered, truncated, from another process, or not
 * a payload at all.
 */
export function decrypt (payload: EncryptedPayload): string {
  try {
    const iv = Buffer.from(payload.iv, 'hex')
    const tag = Buffer.from(payload.tag, 'hex')
    if (iv.length !== IV_BYTES || tag.length !== 16) return ''
    const decipher = crypto.createDecipheriv(algorithm, key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(Buffer.from(payload.cr, 'hex')), decipher.final()]).toString('utf8')
  } catch (e) { }
  return ''
}
