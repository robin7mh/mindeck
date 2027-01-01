import { describe, expect, it } from 'vitest'
import { base32, parseOtp, totp } from '@shared/passwords/otp'

const ascii = (s: string) => new Uint8Array(Buffer.from(s, 'ascii'))

describe('verification codes (TOTP, RFC 6238)', () => {
  it('computes the RFC’s test codes for SHA-1, SHA-256 and SHA-512, with when each runs out', () => {
    const sha1 = { secret: ascii('12345678901234567890'), digits: 8, period: 30, algorithm: 'sha1' as const }
    expect(totp(sha1, 59_000)).toEqual({ code: '94287082', expires: 60_000 })
    expect(totp(sha1, 1_111_111_109_000).code).toBe('07081804')
    expect(totp(sha1, 20_000_000_000_000).code).toBe('65353130')
    expect(totp({ ...sha1, secret: ascii('12345678901234567890123456789012'), algorithm: 'sha256' }, 59_000).code).toBe('46119246')
    expect(totp({ ...sha1, secret: ascii('1234567890'.repeat(6) + '1234'), algorithm: 'sha512' }, 59_000).code).toBe('90693936')
    expect(totp({ ...sha1, digits: 6 }, 59_000).code).toBe('287082')
  })

  it('reads base32 keys the way people paste them', () => {
    expect(base32('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')).toEqual(ascii('12345678901234567890'))
    expect(base32('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(ascii('12345678901234567890'))
    expect(base32('MZXW6===')).toEqual(ascii('foo'))
    expect(base32('not base32!')).toBeUndefined()
    expect(base32('')).toBeUndefined()
  })

  it('reads otpauth addresses and bare keys; refuses what no authenticator would use', () => {
    const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    expect(parseOtp(` ${key} `)).toEqual({ secret: ascii('12345678901234567890'), digits: 6, period: 30, algorithm: 'sha1' })
    expect(parseOtp(`otpauth://totp/GitHub:robin?secret=${key}&issuer=GitHub`)).toEqual({ secret: ascii('12345678901234567890'), digits: 6, period: 30, algorithm: 'sha1' })
    expect(parseOtp(`OTPAUTH://TOTP/x?secret=${key}&digits=8&period=60&algorithm=SHA256`)).toEqual({ secret: ascii('12345678901234567890'), digits: 8, period: 60, algorithm: 'sha256' })
    expect(parseOtp(`otpauth://totp/x?secret=${key}&algorithm=SHA512`)?.algorithm).toBe('sha512')
    for (const bad of [
      'nope!',
      `otpauth://hotp/x?secret=${key}&counter=1`,
      'otpauth://totp/x',
      'otpauth://totp/x?issuer=x',
      `otpauth://totp/x?secret=${key}&digits=5`,
      `otpauth://totp/x?secret=${key}&period=0`,
      `otpauth://totp/x?secret=${key}&period=1.5`,
      `otpauth://totp/x?secret=${key}&algorithm=MD5`,
      'otpauth://[bad'
    ])
      expect(parseOtp(bad), bad).toBeUndefined()
  })
})
