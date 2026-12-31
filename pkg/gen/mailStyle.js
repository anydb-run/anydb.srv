// Shared zero-dependency email HTML styles and Markdown-to-plain/HTML helpers.

export const MAIL_WRAP_STYLE =
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#333;line-height:1.6;font-size:14px;max-width:600px;margin:0 auto;padding:10px 0;",
  MAIL_P_STYLE = 'margin:0 0 20px;color:#2d3748;font-size:14.5px;',
  MAIL_B_STYLE =
    'display:inline-block;padding:8px 14px;margin:0 8px 16px;color:#000;border-radius:8px;font-family:ui-monospace,monospace;font-size:1rem;font-weight:800;border:2px solid #000;letter-spacing:2px;',
  MAIL_A_STYLE =
    'color:#1a1a1a;text-decoration:none;font-weight:600;padding-bottom:2px;border-bottom:1px solid #1a1a1a;',
  MAIL_CODE_STYLE =
    'padding:2px 6px;background:#f4f4f5;border-radius:4px;font-family:ui-monospace,monospace;color:#1a1a1a;',
  MAIL_H_STYLE = 'margin:0 0 16px;color:#1a1a1a;font-weight:600;',
  MAIL_LIST_STYLE = 'list-style:none;padding:0;margin:20px 0;',
  MAIL_LI_STYLE =
    'margin:0 0 12px;padding:16px 20px;background-color:#fff;border:1px solid #f0f0f0;border-radius:12px;color:#4a5568;font-size:14px;line-height:1.5;'

const SAFE_URL_RE = /^(?:https?:|mailto:)/i,
  ORDERED_LINE_RE = /^\d+\.\s+(.+)$/,
  UNORDERED_LINE_RE = /^[-*]\s+(.+)$/,
  listHtml = (line_li, re, tag, inlineTransform) => {
    const out = []
    for (let i = 0; i < line_li.length; ++i) {
      const m = re.exec(line_li[i])
      if (!m) return ''
      out.push('<li style="' + MAIL_LI_STYLE + '">' + inlineTransform(m[1]) + '</li>')
    }
    return '<' + tag + ' style="' + MAIL_LIST_STYLE + '">' + out.join('') + '</' + tag + '>'
  }

export const mailHtmlWrap = (inner_html) =>
    '<div style="' + MAIL_WRAP_STYLE + '">' + inner_html + '</div>',
  inlineMdFormat = (escaped_line) =>
    escaped_line
      .replaceAll(/`([^`]+)`/g, '<code style="' + MAIL_CODE_STYLE + '">$1</code>')
      .replaceAll(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
        const clean = url.trim()
        return SAFE_URL_RE.test(clean)
          ? '<a href="' + clean + '" style="' + MAIL_A_STYLE + '">' + label + '</a>'
          : label
      })
      .replaceAll(/\*\*([^*]+)\*\*/g, '<b style="' + MAIL_B_STYLE + '">$1</b>')
      .replaceAll(/\*([^*]+)\*/g, '<em>$1</em>'),
  mdToPlainText = (md = '') =>
    md
      .replaceAll(/\r\n?/g, '\n')
      .replaceAll(/^#{1,6}\s+/gm, '')
      .replaceAll(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
        const clean = url.trim()
        if (clean === 'https://' + label || clean === 'http://' + label) return label
        return label + ' (' + clean + ')'
      })
      .replaceAll(/`([^`]+)`/g, '$1')
      .replaceAll(/\*\*([^*]+)\*\*/g, '$1')
      .replaceAll(/\*([^*]+)\*/g, '$1')
      .replaceAll(/\n{3,}/g, '\n\n')
      .trim(),
  mdToStyledHtml = (md = '', inlineTransform) => {
    const block_li = md.replaceAll(/\r\n?/g, '\n').split(/\n{2,}/),
      html_li = []
    for (let i = 0; i < block_li.length; ++i) {
      const block = block_li[i].trim()
      if (!block) continue
      const h_match = /^(#{1,3})\s+(.+)$/.exec(block)
      if (h_match && !block.includes('\n')) {
        const tag = 'h' + h_match[1].length
        html_li.push(
          '<' + tag + ' style="' + MAIL_H_STYLE + '">' + inlineTransform(h_match[2]) + '</' + tag + '>'
        )
        continue
      }
      const line_li = block.split('\n'),
        list =
          listHtml(line_li, ORDERED_LINE_RE, 'ol', inlineTransform) ||
          listHtml(line_li, UNORDERED_LINE_RE, 'ul', inlineTransform)
      if (list) {
        html_li.push(list)
        continue
      }
      html_li.push(
        '<p style="' +
          MAIL_P_STYLE +
          '">' +
          line_li.map((line) => inlineTransform(line)).join('<br>') +
          '</p>'
      )
    }
    return mailHtmlWrap(html_li.join(''))
  }
