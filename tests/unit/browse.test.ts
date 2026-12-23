import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canBrowse } from '../../packages/runtime/src/browser/launch.ts'
import { url } from '@rb/protocol'

test('web browsing needs no registration, but DSH commands stay limited to HTTP(S)', () => {
  for (const valid of [
    'https://example.org/',
    'http://other.example:8000/page?lang=zh',
    'https://cdn.example.net/script.js',
  ]) {
    assert(canBrowse(valid, 'web'))
    assert(url.safeParse(valid).success)
  }
  for (const invalid of [
    'not a URL',
    'file:///etc/hosts',
    'chrome://settings',
    'about:blank',
    'data:text/html,hello',
    'javascript:void(0)',
    'blob:https://example.org/id',
    'https://user:password@example.org/',
  ]) {
    assert(!canBrowse(invalid, 'web'))
    assert(!url.safeParse(invalid).success)
  }
})

test('explicit lab profiles retain the exact origin policy', () => {
  const lab = ['https://example.org']
  assert(canBrowse('https://example.org/test?q=a', lab))
  assert(!canBrowse('https://example.org.example.com/', lab))
  assert(!canBrowse('https://example.org:8080/', lab))
  assert(!canBrowse('http://example.org/', lab))
  assert(!canBrowse('blob:https://example.org/id', lab))
})
