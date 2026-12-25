import { describe, expect, it } from 'vitest'
import { localTestMongoUri } from './testDbSafety'

describe('disposable MongoDB test URI', () => {
  it('allows only the expected local fixture endpoint and prevents replica discovery', () => {
    expect(localTestMongoUri('mongodb://127.0.0.1:27019/cognexa-test')).toBe(
      'mongodb://127.0.0.1:27019/cognexa-test?directConnection=true'
    )
    expect(localTestMongoUri('mongodb://127.0.0.1:34567/', false)).toBe(
      'mongodb://127.0.0.1:34567/?directConnection=true'
    )
  })

  it.each([
    'mongodb://example.com:27019/cognexa-test',
    'mongodb+srv://example.com/cognexa-test',
    'mongodb://127.0.0.1:27019/admin',
    'mongodb://127.0.0.1:27019/production',
    'mongodb://127.0.0.1:27019/cognexa-test?directConnection=false',
    'mongodb://example:password@127.0.0.1:27019/cognexa-test',
    'mongodb://127.0.0.1/cognexa-test',
    'mongodb://127.0.0.1:27019/cognexa-test#fragment',
  ])('refuses unsafe URI %s', (uri) => {
    expect(() => localTestMongoUri(uri)).toThrow()
  })
})
