'use strict'

const fetch = require('node-fetch')

/**
 * 适配器基类 / 统一接口定义
 *
 * 每个平台适配器继承 BaseAdapter，必须提供：
 *   - static platform  平台标识（如 'netease'）
 *   - static domains   可识别的域名列表
 *   - static async parse(url) -> { platform, playlistId, title, coverUrl, songs }
 *
 * 新增平台只需在 adapters/ 下新增一个文件并继承本类，
 * adapters/index.js 会自动发现并路由，主流程无需改动。
 */

const DEFAULT_TIMEOUT = 8 * 1000
const DEFAULT_RETRY = 1
const RETRY_DELAY = 300

/** 原始歌曲数据缓存有效期：24 小时 */
const CACHE_TTL = 24 * 60 * 60 * 1000
/** 缓存条目上限，超出后淘汰最旧的数据，避免云函数内存持续增长 */
const CACHE_MAX_SIZE = 200

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
}

/** key: `${platform}_${playlistId}` -> value: { rawData, timestamp } */
const rawCache = new Map()

/** 统一的解析失败错误，code 固定为 PARSE_FAILED */
class ParseError extends Error {
  constructor(message, platform = 'unknown', cause) {
    super(message)
    this.name = 'ParseError'
    this.code = 'PARSE_FAILED'
    this.platform = platform
    this.cause = cause
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class BaseAdapter {
  static platform = ''
  static platformName = ''
  static domains = []
  static headers = {}
  static timeout = DEFAULT_TIMEOUT
  static retry = DEFAULT_RETRY

  /** 域名路由：music.163.com / m.music.163.com 都能命中 */
  static matches(url) {
    const host = this.hostnameOf(url)
    if (!host) return false
    return this.domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
  }

  static hostnameOf(url) {
    const matched = /^https?:\/\/([^/?#]+)/i.exec(String(url || ''))
    if (!matched) return ''
    return matched[1].split(':')[0].toLowerCase()
  }

  /** 子类必须实现 */
  // eslint-disable-next-line no-unused-vars
  static async parse(url) {
    throw new ParseError('适配器未实现 parse()', this.platform)
  }

  /**
   * 发起请求：默认 8 秒超时、失败重试 1 次，仅状态码 >= 400 视为失败（保留 3xx 用于短链解析）
   * @returns {Promise<{status:number, headers:Headers, url:string, text:string}>}
   */
  static async request(url, options = {}) {
    const {
      method = 'GET',
      headers = {},
      timeout = this.timeout,
      retry = this.retry,
      redirect = 'follow'
    } = options

    let lastError = null

    for (let attempt = 0; attempt <= retry; attempt += 1) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeout)

      try {
        const response = await fetch(url, {
          method,
          headers: { ...DEFAULT_HEADERS, ...this.headers, ...headers },
          signal: controller.signal,
          redirect
        })
        const text = await response.text()
        clearTimeout(timer)

        if (response.status >= 400) {
          throw new Error(`HTTP ${response.status}`)
        }

        return {
          status: response.status,
          headers: response.headers,
          url: response.url || url,
          text
        }
      } catch (error) {
        clearTimeout(timer)
        lastError =
          error && error.name === 'AbortError'
            ? new Error(`请求超时（${timeout}ms）`)
            : error

        if (attempt < retry) {
          await sleep(RETRY_DELAY * (attempt + 1))
        }
      }
    }

    throw lastError || new Error('请求失败')
  }

  /** 请求 HTML 页面，返回正文 */
  static async requestHtml(url, options = {}) {
    const response = await this.request(url, {
      ...options,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(options.headers || {})
      }
    })
    return response.text || ''
  }

  static async requestJson(url, options = {}) {
    const response = await this.request(url, options)
    try {
      return this.parseJsonText(response.text)
    } catch (error) {
      throw new ParseError('接口返回内容不是合法 JSON', this.platform, error)
    }
  }

  /** 解析 JSON 文本，兼容 BOM 与 JSONP 包裹（callback({...})） */
  static parseJsonText(text) {
    const content = String(text == null ? '' : text)
      .replace(/^\uFEFF/, '')
      .trim()

    if (!content) {
      throw new Error('响应内容为空')
    }

    try {
      return JSON.parse(content)
    } catch (error) {
      const jsonp = /^[a-zA-Z_$][\w$.]*\s*\(([\s\S]*)\)\s*;?$/.exec(content)
      if (jsonp) {
        return JSON.parse(jsonp[1])
      }
      throw error
    }
  }

  /** 手动跟随跳转，用于短链（如 163cn.tv、酷狗短链） */
  static async resolveShortUrl(url, maxHops = 3) {
    let current = url
    for (let hop = 0; hop < maxHops; hop += 1) {
      const response = await this.request(current, { redirect: 'manual' })
      if (response.status < 300 || response.status >= 400) break
      const location = response.headers.get('location')
      if (!location) break
      current = new URL(location, current).href
    }
    return current
  }

  /* ------------------------------ 缓存 ------------------------------ */

  static cacheKeyOf(playlistId) {
    return `${this.platform}_${playlistId}`
  }

  /** 读取缓存，过期自动清除 */
  static getCachedRaw(playlistId) {
    if (!playlistId) return null

    const key = this.cacheKeyOf(playlistId)
    const entry = rawCache.get(key)
    if (!entry) return null

    if (Date.now() - entry.timestamp >= CACHE_TTL) {
      rawCache.delete(key)
      return null
    }

    return entry.rawData
  }

  /** 写入缓存（仅缓存有效歌曲数据，失败或空歌单不缓存） */
  static setCachedRaw(playlistId, rawData) {
    if (!playlistId || !this.isCacheable(rawData)) return rawData

    if (rawCache.size >= CACHE_MAX_SIZE) {
      this.pruneCache()
    }

    rawCache.set(this.cacheKeyOf(playlistId), {
      rawData,
      timestamp: Date.now()
    })
    return rawData
  }

  static isCacheable(rawData) {
    return Boolean(rawData && Array.isArray(rawData.songs) && rawData.songs.length > 0)
  }

  /**
   * 缓存优先的数据加载
   * 命中缓存直接返回；未命中则执行 loader，成功拿到数据后写入缓存
   * loader 抛错（如私密歌单）不会写入缓存
   *
   * @param {string} playlistId
   * @param {() => Promise<{songs:Array, title?:string, coverUrl?:string}>} loader
   * @returns {Promise<{rawData:object, fromCache:boolean}>}
   */
  static async fetchWithCache(playlistId, loader) {
    const cached = this.getCachedRaw(playlistId)
    if (cached) {
      return { rawData: cached, fromCache: true }
    }

    const rawData = await loader()
    this.setCachedRaw(playlistId, rawData)
    return { rawData, fromCache: false }
  }

  static pruneCache() {
    const now = Date.now()

    for (const [key, entry] of rawCache) {
      if (now - entry.timestamp >= CACHE_TTL) {
        rawCache.delete(key)
      }
    }

    if (rawCache.size < CACHE_MAX_SIZE) return

    const overflow = rawCache.size - CACHE_MAX_SIZE + 1
    const oldest = [...rawCache.entries()]
      .sort((left, right) => left[1].timestamp - right[1].timestamp)
      .slice(0, overflow)

    oldest.forEach(([key]) => rawCache.delete(key))
  }

  /** 仅用于调试 / 测试 */
  static clearCache() {
    rawCache.clear()
  }

  /* ---------------------------- 标准化 ---------------------------- */

  /** 解码 HTML 实体，兼容接口返回的 &amp; / &quot; 等 */
  static decodeHtml(input) {
    return String(input == null ? '' : input)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&#x([0-9a-f]+);/gi, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (match, code) => String.fromCharCode(Number(code)))
      .replace(/&amp;/gi, '&')
  }

  /** 标准化单首歌曲 */
  static buildSong({ name, artist, album } = {}) {
    const clean = (value) => this.decodeHtml(value).replace(/\s+/g, ' ').trim()

    return {
      name: clean(name),
      artist: clean(artist),
      album: clean(album)
    }
  }

  /** 过滤空歌名并统一字段 */
  static normalizeSongs(list) {
    return (Array.isArray(list) ? list : [])
      .map((song) => this.buildSong(song || {}))
      .filter((song) => song.name)
  }

  /** 标准输出结构 */
  static buildResult({ playlistId, title, coverUrl, songs }) {
    const cleanTitle = this.decodeHtml(title || '')
      .replace(/\s+/g, ' ')
      .trim()

    return {
      platform: this.platform,
      playlistId: String(playlistId || ''),
      title: cleanTitle || '未命名歌单',
      coverUrl: String(coverUrl || ''),
      songs: this.normalizeSongs(songs)
    }
  }

  /* -------------------------- 页面 JSON 提取 -------------------------- */

  /**
   * 从 startIndex 开始按括号配对截取一段 JSON 文本（正确处理字符串与转义）
   * @returns {string} 截取失败返回空串
   */
  static sliceJson(text, startIndex) {
    if (!text || startIndex < 0 || startIndex >= text.length) return ''

    const open = text[startIndex]
    if (open !== '{' && open !== '[') return ''

    const close = open === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    let escaped = false

    for (let index = startIndex; index < text.length; index += 1) {
      const char = text[index]

      if (inString) {
        if (escaped) {
          escaped = false
        } else if (char === '\\') {
          escaped = true
        } else if (char === '"') {
          inString = false
        }
        continue
      }

      if (char === '"') {
        inString = true
        continue
      }

      if (char === open) {
        depth += 1
      } else if (char === close) {
        depth -= 1
        if (depth === 0) {
          return text.slice(startIndex, index + 1)
        }
      }
    }

    return ''
  }

  /** 从 startIndex（指向引号）开始截取 JS 字符串字面量 */
  static sliceStringLiteral(text, startIndex) {
    if (!text || text[startIndex] !== '"') return ''

    let escaped = false
    for (let index = startIndex + 1; index < text.length; index += 1) {
      const char = text[index]
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        return text.slice(startIndex, index + 1)
      }
    }

    return ''
  }

  /**
   * 从 fromIndex 之后尝试提取 JSON：
   *   1. window.__INITIAL_DATA__ = JSON.parse("...") 形式
   *   2. window.__INITIAL_DATA__ = {...} 形式
   */
  static extractJsonFrom(text, fromIndex) {
    if (!text || fromIndex < 0 || fromIndex >= text.length) return null

    const searchWindow = text.slice(fromIndex, fromIndex + 2048)
    const parseCall = /JSON\.parse\(\s*"/.exec(searchWindow)
    const braceMatch = /[{[]/.exec(searchWindow)

    const parseOffset = parseCall ? parseCall.index : -1
    const braceOffset = braceMatch ? braceMatch.index : -1

    if (parseOffset >= 0 && (braceOffset === -1 || parseOffset <= braceOffset)) {
      const literalStart = fromIndex + parseOffset + parseCall[0].length - 1
      const literal = this.sliceStringLiteral(text, literalStart)
      if (literal) {
        try {
          const decoded = JSON.parse(literal)
          if (typeof decoded === 'string') {
            return this.parseJsonText(decoded)
          }
        } catch (error) {
          // 继续尝试后面的对象形式
        }
      }
    }

    if (braceOffset >= 0) {
      const raw = this.sliceJson(text, fromIndex + braceOffset)
      if (raw) {
        try {
          return this.parseJsonText(raw)
        } catch (error) {
          // 不是合法 JSON（如含函数），忽略
        }
      }
    }

    return null
  }

  /**
   * 按全局变量名在 HTML 中查找并解析 JSON
   * @param {string} html
   * @param {string[]} markers 例如 ['window.__INITIAL_DATA__', '__INITIAL_DATA__']
   * @returns {object|Array|null}
   */
  static extractJsonByMarkers(html, markers = []) {
    if (typeof html !== 'string' || !html) return null

    for (const marker of markers) {
      let from = 0
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const index = html.indexOf(marker, from)
        if (index < 0) break

        const parsed = this.extractJsonFrom(html, index + marker.length)
        if (parsed) return parsed

        from = index + marker.length
      }
    }

    return null
  }

  /**
   * 广度优先查找第一个满足条件的节点（对象或数组）
   * 用于各平台页面内嵌 JSON 结构不固定的场景
   */
  static findDeep(root, predicate, options = {}) {
    if (!root || typeof root !== 'object') return null
    if (typeof predicate !== 'function') return null

    const { maxDepth = 12, maxNodes = 5000 } = options
    const queue = [{ node: root, depth: 0 }]
    let visited = 0

    while (queue.length) {
      const { node, depth } = queue.shift()

      let matched = false
      try {
        matched = Boolean(predicate(node))
      } catch (error) {
        matched = false
      }
      if (matched) return node

      visited += 1
      if (visited >= maxNodes || depth >= maxDepth) continue

      const children = Array.isArray(node) ? node : Object.values(node)
      for (const child of children) {
        if (child && typeof child === 'object') {
          queue.push({ node: child, depth: depth + 1 })
        }
      }
    }

    return null
  }
}

module.exports = {
  BaseAdapter,
  ParseError,
  DEFAULT_HEADERS,
  CACHE_TTL,
  CACHE_MAX_SIZE,
  rawCache
}
