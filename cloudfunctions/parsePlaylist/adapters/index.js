'use strict'

const fs = require('fs')
const path = require('path')

/** 从分享文本中提取 http(s) 链接 */
const URL_RE = /https?:\/\/[^\s"'<>，。！？、；：（）【】《》]+/i
/** 没有协议头的裸链接（保留 www./m./i./c. 等前缀，避免把域名截断） */
const BARE_DOMAIN_RE =
  /((?:www\.|m\.|i\.|c\.)?(?:music\.163\.com|y\.qq\.com|kugou\.com|kuwo\.cn|qishui\.douyin\.com)|163cn\.tv)[^\s"'<>，。！？、；：（）【】《》]*/i

/** 路由层错误（区别于 adapter 内部的 PARSE_FAILED） */
class RouterError extends Error {
  constructor(code, message, platform = '') {
    super(message)
    this.name = 'RouterError'
    this.code = code
    this.platform = platform
  }
}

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
  if (bare) return cleanUrl(`https://${bare[0]}`)

  return ''
}

/**
 * 自动发现 adapters 目录下的所有适配器（base.js / index.js 除外）。
 * 新增平台只需新增一个文件，这里无需改动。
 */
function loadAdapters() {
  const files = fs
    .readdirSync(__dirname)
    .filter((file) => file.endsWith('.js') && file !== 'base.js' && file !== 'index.js')
    .sort()

  const adapters = []

  for (const file of files) {
    try {
      const exported = require(path.join(__dirname, file))
      const Adapter = exported && exported.default ? exported.default : exported
      if (
        typeof Adapter === 'function' &&
        typeof Adapter.parse === 'function' &&
        typeof Adapter.matches === 'function' &&
        Adapter.platform
      ) {
        adapters.push(Adapter)
      }
    } catch (error) {
      console.warn(`[adapters] 加载 ${file} 失败:`, error.message)
    }
  }

  return adapters
}

const adapters = loadAdapters()

/** 平台标识 -> 适配器对象，供 `adapters[platform].parse(url)` 直接调用 */
const byPlatform = {}

for (const adapter of adapters) {
  byPlatform[adapter.platform] = adapter
}

function matchAdapter(url) {
  return adapters.find((adapter) => adapter.matches(url)) || null
}

/**
 * 分享文本 -> 标准歌单数据
 * @returns {Promise<{url:string, data:object}>}
 */
async function parseShareText(shareText) {
  const url = extractUrl(shareText)
  if (!url) {
    throw new RouterError('NO_URL', '没有识别到歌单链接')
  }

  const adapter = matchAdapter(url)
  if (!adapter) {
    throw new RouterError('UNSUPPORTED_PLATFORM', '暂不支持该平台')
  }

  console.log('[adapters] 路由到:', adapter.platform, url)

  const data = await adapter.parse(url)
  if (!data || !Array.isArray(data.songs) || !data.songs.length) {
    throw new RouterError('PARSE_FAILED', '未解析到歌曲', adapter.platform)
  }

  return { url, data }
}

module.exports = {
  // 兼容两种用法：adapters.netease.parse(url) / adapters.adapters.find(...)
  ...byPlatform,
  byPlatform,
  adapters,
  extractUrl,
  matchAdapter,
  parseShareText,
  RouterError
}
