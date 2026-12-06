import Turndown from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

export function memoMarkdown(html: string): string {
  const template = document.createElement('template')
  template.innerHTML = html
  for (const table of template.content.querySelectorAll('table')) {
    table.querySelector(':scope > colgroup')?.remove()
    // Markdown tables need a header row. Keep all cell text in the file.
    if (!table.tHead && table.rows[0]) table.createTHead().append(table.rows[0])
  }
  for (const card of template.content.querySelectorAll('[data-link-card]')) {
    const href = card.getAttribute('href')
    const paragraph = document.createElement('p')
    const label = card.getAttribute('title') || card.getAttribute('domain') || href || ''
    if (href) {
      const link = document.createElement('a')
      link.setAttribute('href', href)
      link.textContent = label
      paragraph.append(link)
    } else {
      paragraph.textContent = label
    }
    card.replaceWith(paragraph)
  }
  for (const item of template.content.querySelectorAll('li[data-type="taskItem"]')) {
    const checkbox = item.querySelector(':scope > label > input')
    const body = item.querySelector(':scope > div')
    if (checkbox && body) item.replaceChildren(checkbox, ...body.childNodes)
  }
  const converter = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced' }).use(gfm)
  const escape = converter.escape.bind(converter)
  converter.escape = (text) => escape(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  converter.addRule('memoTableCell', {
    filter: ['th', 'td'],
    replacement(content, node) {
      const prefix = node.previousElementSibling ? ' ' : '| '
      const cell = content.trim().replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|')
      return `${prefix}${cell} |`
    },
  })
  converter.keep((node) => node.nodeName === 'MARK' && node.hasAttribute('data-complement-highlight'))
  return converter.turndown(template.innerHTML) + '\n'
}
