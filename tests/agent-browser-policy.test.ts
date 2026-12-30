import { expect, it } from 'vitest'
import { previewCheckSummary } from '../src/shared/task-contract'
import { previewCheck, previewAllows, previewOrigin, previewVerification } from '../electron/main/services/agent-browser-policy'

it('permits only task-owned HTTP servers and prompts for other HTTPS origins', () => {
  const managed = ['http://127.0.0.1:5180/']
  expect(previewOrigin('http://localhost:5180/path', managed)).toEqual({
    origin: 'http://127.0.0.1:5180', url: 'http://127.0.0.1:5180/path', approval: false
  })
  expect(previewOrigin('https://example.org/', managed).approval).toBe(true)
  for (const url of ['file:///hello', 'chrome://settings', 'http://localhost:80', 'http://localhost:5181',
    'https://me:pass@example.org', 'javascript:alert(1)', 'http://localhost.evil:5180'])
    expect(() => previewOrigin(url, managed)).toThrow()
})

it('blocks cross-origin subresources, redirects, credentials and opaque URLs', () => {
  const origin = 'https://example.org'
  expect(previewAllows(origin + '/style.css', origin)).toBe(true)
  for (const url of ['https://example.org.evil', 'https://example.org:5000/', 'https://user@example.org/',
    'http://example.org', 'blob:https://example.org/id', 'data:text/html,x', 'file:///tmp/page'])
    expect(previewAllows(url, origin)).toBe(false)
})

it('requires visible evidence and rejects a broken page even when text appears', () => {
  expect(previewVerification('Sent!', 'Sent', [])).toContain('found')
  expect(() => previewVerification('Sent!', 'Sent', ['exception'])).toThrow('exception')
  expect(() => previewVerification('Failed', 'Sent', [])).toThrow('missing')
  expect(() => previewVerification('Failed', '', [])).toThrow('expected')
})

it('attributes only explicit local visible-text requirements without storing page data', () => {
  const request = 'Fix title\n- Show "Contact us"\nDo not display "Contact us"\nShow "Contact us" after login'
  const passed = previewCheck(request, 3, 'Contact us', true)
  expect(passed).toMatchObject({ status: 'passed', taskRevision: 3, requirementIds: ['visible-text-line-2'] })
  expect(JSON.stringify(passed)).not.toContain('Contact us')
  expect(previewCheckSummary(passed)).toContain('Requested visible text check passed')
  expect(previewCheck(request, 3, 'Contact', true).requirementIds).toEqual([])
  expect(previewCheck(request, 3, 'contact us', true).requirementIds).toEqual([])
  expect(previewCheckSummary(previewCheck(request, 3, 'Contact us', false))).toContain('failed')
  expect(previewCheckSummary(previewCheck(request, 3, 'Other', true))).toContain('Agent-selected')
})

it('does not treat a remote server on the same port as a managed localhost preview', () => {
  for (const owner of ['http://example.org:5180', 'http://user@localhost:5180', 'not a URL'])
    expect(() => previewOrigin('http://localhost:5180', [owner])).toThrow()
})
