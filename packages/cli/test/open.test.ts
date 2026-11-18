import { expect, it } from 'vitest'
import { browserCommand } from '../src/open.ts'

it('opens a URL without a shell on every platform: the URL is one argument', () => {
  const url = 'https://gw.test/admin/cli?a=1&b=2|calc^%PATH%"'
  expect(browserCommand(url, 'darwin')).toEqual(['open', [url]])
  expect(browserCommand(url, 'linux')).toEqual(['xdg-open', [url]])
  expect(browserCommand(url, 'win32')).toEqual(['rundll32', ['url.dll,FileProtocolHandler', url]])
})
