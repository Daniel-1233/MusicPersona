'use strict'

const { BaseAdapter, ParseError } = require('./base')

const HTML_MARKERS = [
  'window._ROUTER_DATA',
  '_ROUTER_DATA',
  'window.__INITIAL_STATE__',
  '__INITIAL_STATE__',
  'window.__INITIAL_DATA__',
  '__INITIAL_DATA__',
  'window.__SSR_DATA__',
  '__SSR_DATA__'
]

class QishuiAdapter extends BaseAdapter {
  static platform = 'qishui'
  static platformName = '汽水音乐'
  static domains = ['qishui.douyin.com']
  static headers = {
    Referer: 'https://qishui.douyin.com/'
  }

  /** 支持 /playlist/123、/share/playlist/123、?playlist_id=123 */
  static extractPlaylistId(url) {
    const text = String(url || '')

    let parsed = null
    try {
      parsed = new URL(text)
    } catch (error) {
      parsed = null
    }

    if (parsed) {
      for (const key of ['playlist_id', 'playlistId', 'playlistid', 'id']) {
        const value = parsed.searchParams.get(key)
        if (value && /^\d+$/.test(value)) return value
      }

      const pathMatch = parsed.pathname.match(
        /(?:playlist|songlist|share\/playlist|collection|p)\/(\d+)/i
      )
      if (pathMatch) return pathMatch[1]
    }

    const fallback = text.match(/(?:playlist_id|playlistId|playlistid)=(\d+)/)
    return fallback ? fallback[1] : ''
  }

  static async parse(url) {
    try {
      const target = await this.resolveShortUrl(url, 5)
      const playlistId = this.extractPlaylistId(target) || this.extractPlaylistId(url)
      if (!playlistId) {
        throw new ParseError('暂不支持该链接', this.platform)
      }

      const { rawData, fromCache } = await this.fetchWithCache(playlistId, () =>
        this.loadRawPlaylist(playlistId, target)
      )
      if (fromCache) {
        console.log('[qishui] 命中缓存:', playlistId)
      }

      const songs = this.normalizeSongs(rawData.songs)
      if (!songs.length) {
        throw new ParseError('暂不支持该链接', this.platform)
      }

      return this.buildResult({
        playlistId,
        title: rawData.title || `汽水音乐歌单 ${playlistId}`,
        coverUrl: rawData.coverUrl || '',
        songs
      })
    } catch (error) {
      if (error instanceof ParseError) throw error
      throw new ParseError('暂不支持该链接', this.platform, error)
    }
  }

  static async loadRawPlaylist(playlistId, target) {
    // 1. 先尝试公开接口
    for (const endpoint of this.apiCandidates(playlistId)) {
      try {
        const json = await this.requestJson(endpoint)
        const raw = this.extractPlaylistFromJson(json)
        if (raw) {
          console.log('[qishui] 接口解析成功:', endpoint)
          return raw
        }
      } catch (error) {
        console.warn('[qishui] 接口解析失败:', endpoint, error.message)
      }
    }

    // 2. 再做页面内嵌 JSON 抽取
    const targets = [
      `https://qishui.douyin.com/playlist/${playlistId}/`,
      target
    ].filter((item) => item && /^https?:/i.test(item))

    for (const htmlTarget of targets) {
      try {
        const html = await this.requestHtml(htmlTarget)
        const raw = this.extractPlaylistFromHtml(html)
        if (raw) {
          console.log('[qishui] 页面解析成功:', htmlTarget)
          return raw
        }
      } catch (error) {
        console.warn('[qishui] 页面解析失败:', htmlTarget, error.message)
      }
    }

    throw new ParseError('暂不支持该链接', this.platform)
  }

  static apiCandidates(playlistId) {
    return [
      `https://api.qishui.com/luna/playlist/detail?playlist_id=${playlistId}&media_type=playlist`,
      `https://qishui.douyin.com/api/playlist/detail?playlist_id=${playlistId}`
    ]
  }

  static extractPlaylistFromHtml(html) {
    const candidates = [
      this.extractRenderData(html),
      this.extractJsonByMarkers(html, HTML_MARKERS)
    ]

    for (const candidate of candidates) {
      const raw = this.extractPlaylistFromJson(candidate)
      if (raw) return raw
    }

    return null
  }

  /** 抖音系 SSR 常用 <script id="RENDER_DATA"> 承载 URL 编码后的 JSON */
  static extractRenderData(html) {
    if (typeof html !== 'string' || !html) return null

    const matched = /<script[^>]*id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)
    if (!matched) return null

    const raw = matched[1].trim()
    const attempts = [raw]
    try {
      attempts.push(decodeURIComponent(raw))
    } catch (error) {
      // 原文不是 URI 编码，忽略
    }

    for (const content of attempts) {
      try {
        return this.parseJsonText(content)
      } catch (error) {
        // 尝试下一种
      }
    }

    return null
  }

  static extractPlaylistFromJson(root) {
    if (!root || typeof root !== 'object') return null

    const list = this.findDeep(
      root,
      (value) => Array.isArray(value) && value.some((item) => this.looksLikeSong(item)),
      { maxDepth: 12 }
    )
    if (!list) return null

    const songs = this.toSongs(list)
    if (!songs.length) return null

    const meta = this.findDeep(
      root,
      (value) =>
        Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            (value.playlist_id || value.playlistId || value.playlist_name || value.playlistName)
        ),
      { maxDepth: 10 }
    )

    return {
      title: meta
        ? meta.playlist_name || meta.playlistName || meta.playlist_title || meta.name || ''
        : '',
      coverUrl: meta ? this.coverOf(meta) : '',
      songs
    }
  }

  static coverOf(node) {
    const cover = node.cover_url || node.coverUrl || node.cover || node.pic
    if (typeof cover === 'string') return cover
    if (cover && Array.isArray(cover.url_list) && cover.url_list.length) return cover.url_list[0]
    if (cover && typeof cover.url === 'string') return cover.url
    return ''
  }

  static unwrapSong(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const nested = item.track || item.song || item.music || item.track_info
    return nested && typeof nested === 'object' && !Array.isArray(nested) ? nested : item
  }

  static looksLikeSong(item) {
    const song = this.unwrapSong(item)
    if (!song || typeof song !== 'object' || Array.isArray(song)) return false

    const name = song.name || song.title || song.song_name || song.track_name
    const artist = song.artists || song.artist || song.singers || song.author
    return Boolean(name && artist)
  }

  static toSongs(list) {
    return this.normalizeSongs(
      (Array.isArray(list) ? list : []).map((item) => {
        const song = this.unwrapSong(item)
        const artists = song.artists || song.artist_list || song.singers

        let artist = ''
        if (Array.isArray(artists)) {
          artist = artists
            .map((value) => (value && (value.name || value.nickname || value.title)) || '')
            .filter(Boolean)
            .join(' / ')
        } else {
          artist = song.artist || song.singername || song.author || ''
        }

        return {
          name: song.name || song.title || song.song_name || song.track_name,
          artist,
          album:
            (song.album && (song.album.name || song.album.title)) ||
            song.album_name ||
            song.albumName ||
            song.album_title ||
            ''
        }
      })
    )
  }
}

module.exports = QishuiAdapter
