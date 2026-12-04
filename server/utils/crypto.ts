import { createCipheriv } from 'node:crypto'

/**
 * 超星 passport 登录密码/账号加密方式（来自 login.js 的 encryptByAES）：
 *   CryptoJS.AES.encrypt(Utf8.parse(message), Utf8.parse(transferKey), {
 *     iv: Utf8.parse(transferKey), mode: CBC, padding: Pkcs7,
 *   })  →  Base64(ciphertext)
 * transferKey 恰好 16 字节，即 AES-128-CBC，key 与 iv 相同。
 */
const TRANSFER_KEY = Buffer.from('u2oh6Vu^HWe4_AES', 'utf8')

export function encryptByAES(message: string): string {
  const cipher = createCipheriv('aes-128-cbc', TRANSFER_KEY, TRANSFER_KEY)
  return Buffer.concat([cipher.update(message, 'utf8'), cipher.final()]).toString('base64')
}
