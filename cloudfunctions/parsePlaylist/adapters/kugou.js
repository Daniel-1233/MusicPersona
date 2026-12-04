'use strict'

const { BaseAdapter, ParseError } = require('./base')

const PAGE_SIZE = 300
const MAX_PAGES = 20
/** 分页请求间隔，避免触发风控 */
const PAGE_DELAY = 200

/** 公开接口镜像，主域名偶发 ECONNRESET 时自动切换 */
const API_HOSTS = [
  'http://mobilecdn.kugou.com',
  'http://mobilecdnbj.kugou.com',
  'https://mobileservice.kugou.com'
]

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 酷狗 m 站页面需要移动端 UA 才会返回内嵌数据（window.$output） */
const MOBILE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  Referer: 'https://m.kugou.com/',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
}

const HTML_MARKERS = [
  'window.$output',
  '$output',
  'window.$CONFIG',
  '$CONFIG',
  'window.__INITIAL_DATA__',
  '__INITIAL_DATA__',
  'window.__INITIAL_STATE__',
  '__INITIAL_STATE__'
]

/** 无效 / 占位用的 specialid（酷狗用户收藏夹会回填 -2147483648） */
const INVALID_SPECIAL_IDS = new Set(['-2147483648', '2147483648', '0'])

class KugouAdapter extends BaseAdapter {
  static platform = 'kugou'
  static platformName = '酷狗音乐'
  static domains = ['kugou.com']
  static headers = {
    Referer: 'https://www.kugou.com/'
  }

  /** 支持 /special/single/123、/plist/list/123、?specialid=123 等数字 ID 形态 */
  static extractPlaylistId(url) {
    const text = String(url || '')

    let parsed = null
    try {
      parsed = new URL(text)
    } catch (error) {
      parsed = null
    }

    if (parsed) {
      for (const key of ['specialid', 'specialId', 'listid', 'listId', 'id']) {
        const value = parsed.searchParams.get(key)
        const valid = this.validId(value)
        if (valid) return valid
      }

      const pathMatch = parsed.pathname.match(
        /(?:special\/single|special\/list|share\/special|special|plist\/list|list)\/(\d+)/i
      )
      if (pathMatch) return this.validId(pathMatch[1])
    }

    const fallback = text.match(/(?:specialid|specialId|listid|listId)=(-?\d+)/)
    return fallback ? this.validId(fallback[1]) : ''
  }

  /** 过滤 0 / -2147483648 等占位 ID */
  static validId(value) {
    const text = String(value == null ? '' : value).trim()
    if (!/^\d+$/.test(text)) return ''
    if (INVALID_SPECIAL_IDS.has(text)) return ''
    return text
  }

  /** 从链接中识别 gcid（m.kugou.com/songlist/gcid_xxx） */
  static extractGcid(url) {
    const matched = /gcid_[a-z0-9]+/i.exec(String(url || ''))
    return matched ? matched[0].toLowerCase() : ''
  }

  static async parse(url) {
    try {
      const original = String(url || '').trim()
      const target = await this.resolveTarget(original)
      const gcid = this.extractGcid(original) || this.extractGcid(target)

      let playlistId = this.extractPlaylistId(target) || this.extractPlaylistId(original)

      // gcid 页面没有可用的数字 specialid，直接解析页面内嵌歌曲数据
      if (!playlistId && gcid) {
        const { rawData, fromCache } = await this.fetchWithCache(gcid, () =>
          this.loadFromGcid(gcid)
        )
        if (fromCache) console.log('[kugou] 命中缓存:', gcid)

        return this.finalize(gcid, rawData)
      }

      if (!playlistId) {
        playlistId = await this.extractIdFromHtml(target)
      }
      if (!playlistId) {
        throw new ParseError('该分享链接暂不支持解析，请改用酷狗歌单链接', this.platform)
      }

      const { rawData, fromCache } = await this.fetchWithCache(playlistId, () =>
        this.loadRawPlaylist(playlistId, target)
      )
      if (fromCache) console.log('[kugou] 命中缓存:', playlistId)

      return this.finalize(playlistId, rawData)
    } catch (error) {
      if (error instanceof ParseError) throw error
      throw new ParseError('歌单详情获取失败', this.platform, error)
    }
  }

  static finalize(playlistId, rawData) {
    const songs = this.normalizeSongs(rawData.songs)
    if (!songs.length) {
      throw new ParseError('歌单内容为空或无法访问', this.platform)
    }

    return this.buildResult({
      playlistId,
      title: rawData.title || `酷狗歌单 ${playlistId}`,
      coverUrl: rawData.coverUrl || '',
      songs
    })
  }

  /**
   * 短链（t1.kugou.com / 无 www 的 kugou.com 短码）需要手动跟随 302
   * 已经是明确的歌单页则直接返回原链接
   */
  static async resolveTarget(url) {
    const host = this.hostnameOf(url)
    const isShortHost =
      host === 't1.kugou.com' ||
      host === 'kugou.com' ||
      (host.endsWith('.kugou.com') && !/^www\.|^m\./.test(host))

    if (!isShortHost) return url

    try {
      const resolved = await this.resolveShortUrl(url, 5)
      console.log('[kugou] 短链解析:', url, '->', resolved)
      return resolved
    } catch (error) {
      console.warn('[kugou] 短链解析失败:', url, error.message)
      return url
    }
  }

  static async extractIdFromHtml(target) {
    try {
      const html = await this.requestHtml(target)
      const matched = html.match(
        /(?:special\/single\/|special\/list\/|specialid["']?\s*[:=]\s*["']?)(\d{4,})/
      )
      return matched ? this.validId(matched[1]) : ''
    } catch (error) {
      console.warn('[kugou] 从页面提取歌单 ID 失败:', error.message)
      return ''
    }
  }

  static async loadRawPlaylist(playlistId, target) {
    try {
      const raw = await this.loadFromApi(playlistId)
      if (raw && raw.songs.length) {
        console.log('[kugou] 接口解析成功:', playlistId)
        return raw
      }
    } catch (error) {
      console.warn('[kugou] 接口解析失败:', error.message)
    }

    const targets = [
      target,
      `https://www.kugou.com/yy/special/single/${playlistId}.html`,
      `https://m.kugou.com/plist/list/${playlistId}?json=true`
    ].filter((item) => item && /^https?:/i.test(item))

    for (const item of targets) {
      try {
        const raw = await this.loadFromHtml(item)
        if (raw) {
          console.log('[kugou] 页面解析成功:', item)
          return raw
        }
      } catch (error) {
        console.warn('[kugou] 页面解析失败:', item, error.message)
      }
    }

    throw new ParseError('歌单详情获取失败', this.platform)
  }

  /** 公开接口：mobilecdn 歌单歌曲列表（按 total 循环分页，单页 300 首） */
  static async loadFromApi(specialId) {
    const songs = []
    let title = ''
    let total = 0

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      if (page > 1) await sleep(PAGE_DELAY)

      const json = await this.requestApiPage(specialId, page)
      const data = (json && (json.data || json)) || {}
      const info = Array.isArray(data.info)
        ? data.info
        : Array.isArray(data.songs)
          ? data.songs
          : []

      if (!info.length) break

      if (!total) total = Number(data.total || 0)
      if (!title) title = data.specialname || data.special_name || ''
      songs.push(...info)

      if (info.length < PAGE_SIZE) break
      if (total && songs.length >= total) break
    }

    const uniqueSongs = this.uniqueSongs(songs)
    console.log(`[kugou] 分页完成: ${uniqueSongs.length}${total ? `/${total}` : ''}`)

    if (!uniqueSongs.length) return null

    return {
      title,
      coverUrl: '',
      songs: this.toSongs(uniqueSongs)
    }
  }

  /** 依次尝试多个接口镜像 */
  static async requestApiPage(specialId, page) {
    let lastError = null

    for (const host of API_HOSTS) {
      try {
        return await this.requestJson(
          `${host}/api/v3/special/song?specialid=${specialId}` +
            `&page=${page}&pagesize=${PAGE_SIZE}&version=8000&plat=0`
        )
      } catch (error) {
        lastError = error
        console.warn('[kugou] 接口镜像失败:', host, error.message)
      }
    }

    throw lastError || new Error('接口请求失败')
  }

  static uniqueSongs(list) {
    const seen = new Set()
    return (Array.isArray(list) ? list : []).filter((song) => {
      if (!song || typeof song !== 'object') return false
      const key = song.hash || song.id || song.audio_id || song.mixsongid
      if (!key) return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  /**
   * gcid 分享页：用移动端 UA 请求 m.kugou.com，页面内嵌 window.$output，
   * 其中 info.songs 已包含歌名/歌手/专辑，直接映射即可。
   */
  static async loadFromGcid(gcid) {
    const html = await this.requestHtml(`https://m.kugou.com/songlist/${gcid}/`, {
      headers: MOBILE_HEADERS,
      redirect: 'follow'
    })

    const data = this.extractJsonByMarkers(html, HTML_MARKERS)
    if (!data) {
      throw new ParseError('歌单详情获取失败', this.platform)
    }

    // 少数页面会带回有效的数字 specialid，优先走公开接口拿全量歌曲
    const specialId = this.pickSpecialId(data)
    if (specialId) {
      try {
        const raw = await this.loadFromApi(specialId)
        if (raw && raw.songs.length) return raw
      } catch (error) {
        console.warn('[kugou] gcid 转接口失败:', error.message)
      }
    }

    const info = (data && data.info) || {}
    const songs = Array.isArray(info.songs) ? info.songs : []
    const mapped = this.gcidToSongs(songs)
    if (!mapped.length) {
      throw new ParseError('歌单内容为空或无法访问', this.platform)
    }

    const listinfo = info.listinfo || {}

    return {
      title: listinfo.name || '',
      coverUrl: listinfo.pic || '',
      songs: mapped
    }
  }

  /** 从 $output 中找出有效数字 specialid（listinfo.specialid 常为 0） */
  static pickSpecialId(data) {
    const candidates = [
      data && data.info && data.info.listinfo && data.info.listinfo.specialid,
      data && data.info && data.info.specialid,
      data && data.specialid
    ]

    for (const value of candidates) {
      const valid = this.validId(value)
      if (valid) return valid
    }

    return ''
  }

  /** gcid 歌曲字段：name 可能是 "歌手 - 歌名"，另有 singerinfo / albuminfo */
  static gcidToSongs(list) {
    return this.normalizeSongs(
      (Array.isArray(list) ? list : []).map((item) => this.gcidSong(item))
    )
  }

  static gcidSong(item) {
    const singers = (item.singerinfo || item.singer_info || [])
      .map((singer) => (singer && (singer.name || singer.singername)) || '')
      .filter(Boolean)
      .join(' / ')

    const album = item.albuminfo
      ? item.albuminfo.name || ''
      : item.albumnm || item.album_name || ''

    let name = item.name || item.songname || item.song_name || ''
    let artist = singers || item.singername || ''

    // "赵雷 - 我记得" 形式：有歌手信息时去掉重复前缀
    const splitted = this.splitNameAndArtist(name)
    if (splitted) {
      if (!artist) artist = splitted.artist
      if (splitted.artist === artist.split(' / ')[0]) name = splitted.name
    }

    return { name, artist, album }
  }

  static splitNameAndArtist(name) {
    const text = String(name || '').trim()
    const matched = /^(.{1,20})\s*-\s*(.+)$/.exec(text)
    if (!matched) return null
    return { artist: matched[1].trim(), name: matched[2].trim() }
  }

  /** 兜底方案：页面内嵌 JSON */
  static async loadFromHtml(target) {
    // m 站歌单页需要移动端 UA
    const isMobileSite = this.hostnameOf(target) === 'm.kugou.com'
    const html = await this.requestHtml(target, {
      headers: isMobileSite ? MOBILE_HEADERS : {}
    })

    // m.kugou.com/plist/list/xxx?json=true 直接返回 JSON
    if (isMobileSite && /json=true/i.test(target)) {
      try {
        const json = this.parseJsonText(html)
        const songs = this.songsFromJson(json)
        if (songs.length) {
          const meta = this.findDeep(
            json,
            (value) =>
              Boolean(
                value &&
                  typeof value === 'object' &&
                  !Array.isArray(value) &&
                  (value.specialname || value.special_name || value.name)
              ),
            { maxDepth: 6 }
          )
          return {
            title: (meta && (meta.specialname || meta.special_name || meta.name)) || '',
            coverUrl: (meta && (meta.pic || meta.cover)) || '',
            songs
          }
        }
      } catch (error) {
        console.warn('[kugou] json=true 解析失败:', error.message)
      }
    }

    const data = this.extractJsonByMarkers(html, HTML_MARKERS)
    if (!data) return null

    const songs = this.songsFromJson(data)
    if (!songs.length) return null

    const meta = this.findDeep(
      data,
      (value) =>
        Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            (value.specialname || value.special_name || value.listinfo)
        ),
      { maxDepth: 8 }
    )

    return {
      title:
        (meta && (meta.specialname || meta.special_name || (meta.listinfo && meta.listinfo.name))) ||
        '',
      coverUrl: (meta && (meta.pic || (meta.listinfo && meta.listinfo.pic))) || '',
      songs
    }
  }

  static songsFromJson(data) {
    const infoSongs = data && data.info && Array.isArray(data.info.songs) ? data.info.songs : null
    if (infoSongs && infoSongs.length) return this.gcidToSongs(infoSongs)

    const list = this.findDeep(
      data,
      (value) => Array.isArray(value) && value.some((item) => this.looksLikeSong(item)),
      { maxDepth: 10 }
    )
    if (!list) return []

    return this.toSongs(list)
  }

  static looksLikeSong(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    return Boolean(
      item.songname ||
        item.song_name ||
        item.filename ||
        item.singername ||
        item.singerinfo ||
        (item.name && item.hash)
    )
  }

  static toSongs(list) {
    return this.normalizeSongs(
      (Array.isArray(list) ? list : []).map((item) => {
        if (item.singerinfo || item.albuminfo) {
          return this.gcidSong(item)
        }

        const parsed = this.parseFilename(item.filename)

        return {
          name: item.songname || item.song_name || parsed.name,
          artist: item.singername || item.singer_name || parsed.artist,
          album: item.album_name || item.albumname || item.albumnm || ''
        }
      })
    )
  }

  /** 酷狗常用 "歌手 - 歌名.mp3" 形式的 filename */
  static parseFilename(filename) {
    const base = String(filename || '')
      .replace(/\.(mp3|flac|m4a|aac|ogg|wav)$/i, '')
      .trim()

    if (!base) return { name: '', artist: '' }

    const parts = base.split(/\s*-\s*/)
    if (parts.length >= 2) {
      return {
        artist: parts[0].trim(),
        name: parts.slice(1).join(' - ').trim()
      }
    }

    return { name: base, artist: '' }
  }
}

module.exports = KugouAdapter
