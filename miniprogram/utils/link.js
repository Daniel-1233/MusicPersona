/**
 * 小程序端链接识别（与云函数路由保持一致，改动时请同步 adapters 的域名列表）
 * 前端先识别一次，识别不出来就不调用云函数，节省调用次数。
 */

const PLATFORM_RULES = [
  { key: 'netease', name: '网易云音乐', domains: ['music.163.com', '163cn.tv'] },
  { key: 'qq', name: 'QQ 音乐', domains: ['y.qq.com', 'c.y.qq.com'] },
  { key: 'kugou', name: '酷狗音乐', domains: ['kugou.com'] },
  { key: 'kuwo', name: '酷我音乐', domains: ['kuwo.cn'] },
  { key: 'qishui', name: '汽水音乐', domains: ['qishui.douyin.com'] }
]

const URL_RE = /https?:\/\/[^\s"'<>，。！？、；：（）【】《》]+/i
const BARE_DOMAIN_RE =
  /(?:music\.163\.com|163cn\.tv|y\.qq\.com|c\.y\.qq\.com|kugou\.com|kuwo\.cn|qishui\.douyin\.com)[^\s"'<>，。！？、；：（）【】《》]*/i

function cleanUrl(raw) {
  let url = String(raw || '').trim()
  url = url.replace(/&amp;/g, '&')
  // 去掉可能粘连在末尾的标点
  url = url.replace(/[.,;:!)\]}]+$/g, '')
  return url
}

function extractUrl(text) {
  if (typeof text !== 'string' || !text.trim()) return ''

  const normalized = text.replace(/&amp;/g, '&')
  const matched = normalized.match(URL_RE)
  if (matched) return cleanUrl(matched[0])

  const bare = normalized.match(BARE_DOMAIN_RE)
  if (bare) return cleanUrl('https://' + bare[0])

  return ''
}

function hostnameOf(url) {
  const matched = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''))
  if (!matched) return ''
  return matched[1].split(':')[0].toLowerCase()
}

function hostMatches(host, domains) {
  for (let index = 0; index < domains.length; index += 1) {
    const domain = domains[index]
    if (host === domain) return true
    if (host.length > domain.length + 1) {
      const tail = host.slice(-(domain.length + 1))
      if (tail === '.' + domain) return true
    }
  }
  return false
}

function detectPlatform(url) {
  const host = hostnameOf(url)
  if (!host) return null
  for (let index = 0; index < PLATFORM_RULES.length; index += 1) {
    if (hostMatches(host, PLATFORM_RULES[index].domains)) {
      return PLATFORM_RULES[index]
    }
  }
  return null
}

module.exports = {
  PLATFORM_RULES,
  extractUrl,
  detectPlatform
}
