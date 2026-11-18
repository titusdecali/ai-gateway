/**
 * The program and arguments that open a URL in the default browser. No shell is involved on any
 * platform: the URL is one argument, so characters such as & | ^ % or a quote have no special meaning.
 */
export function browserCommand(url: string, platform: string): [string, string[]] {
  if (platform === 'darwin') return ['open', [url]]
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]]
  return ['xdg-open', [url]]
}
