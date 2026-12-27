import { describe, expect, it } from 'vitest'
import { localTestPostgresUrl } from './testDbSafety'

describe('disposable PostgreSQL test URL', () => {
  it('allows only the expected local fixture endpoint', () => {
    expect(localTestPostgresUrl('postgres://postgres:postgres@127.0.0.1:54329/cognexa_test')).toBe(
      'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
    )
    expect(localTestPostgresUrl('postgresql://localhost:5432/cognexa_test?sslmode=disable')).toBe(
      'postgresql://localhost:5432/cognexa_test?sslmode=disable'
    )
  })

  it.each([
    'postgres://example.com:5432/cognexa_test',
    'postgres://user:pass@ep-example.aws.neon.tech/cognexa_test?sslmode=require',
    'postgres://127.0.0.1:54329/postgres',
    'postgres://127.0.0.1:54329/production',
    'postgres://127.0.0.1:54329/cognexa_test?sslmode=require',
    'postgres://127.0.0.1:54329/cognexa_test?options=-csearch_path%3Dpublic',
    'postgres://127.0.0.1/cognexa_test',
    'postgres://127.0.0.1:54329/cognexa_test#fragment',
  ])('refuses unsafe URL %s', (url) => {
    expect(() => localTestPostgresUrl(url)).toThrow()
  })
})
