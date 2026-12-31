import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MarkdownMessage } from '../src/features/chat/MarkdownMessage'

function render(content: string) {
  return renderToStaticMarkup(createElement(MarkdownMessage, { content, onOpenPath: () => {} }))
}

describe('chat path links', () => {
  it('preserves text, trailing punctuation and inline formatting around paths', () => {
    const html = render('See **these** (src/a.test.ts), docs/b.md. Keep `src/c.ts` as code.')
    expect(html).toContain('See <strong>these</strong> (')
    expect(html).toContain('>src/a.test.ts</button>), ')
    expect(html).toContain('>docs/b.md</button>. Keep ')
    expect(html).toContain('<code class="md-code">src/c.ts</code> as code.')
    expect(html.match(/class="md-path"/g)).toHaveLength(2)
  })

  it('leaves directory runs and standalone filenames as plain text', () => {
    const text = 'Open src/modules/components or README.md'
    const html = render(text)
    expect(html).toContain(text)
    expect(html).not.toContain('md-path')
  })
})
