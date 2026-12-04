'use strict'

const { BaseAdapter, ParseError } = require('./base')

/** 单页请求歌曲数上限（接口支持 song_num，取较大值减少请求次数） */
const PAGE_SIZE = 500
const MAX_PAGES = 20
/** 分页请求间隔，避免触发风控 */
const PAGE_DELAY = 200

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 分享页里可能出现的全局数据变量名 */
const HTML_MARKERS = [
  'window.__INITIAL_DATA__',
  '__INITIAL_DATA__',
  'window.__INITIAL_STATE__',
  '__INITIAL_STATE__',
  'window.__TOAOGE_DATA__',
  '__TOAOGE_DATA__'
]

class QQAdapter extends BaseAdapter {
  static platform = 'qq'
  static platformName = 'QQ音乐'
  static domains = ['y.qq.com', 'c.y.qq.com']
  static headers = {
    Referer: 'https://y.qq.com/'
  }

  /** 支持 /playlist/123、taoge.html?id=123、?disstid=123 等形态 */
  static extractPlaylistId(url) {
    const text = String(url || '')

    let parsed = null
    try {
      parsed = new URL(text)
    } catch (error) {
      parsed = null
    }

    if (parsed) {
      for (const key of ['disstid', 'dissid', 'playlistId', 'playlistid', 'id']) {
        const value = parsed.searchParams.get(key)
        if (value && /^\d+$/.test(value)) return value
      }

      const pathMatch = parsed.pathname.match(
        /(?:playlist|taoge|diss|details|songlist)\/(\d+)/
      )
      if (pathMatch) return pathMatch[1]
    }

    const fallback = text.match(/(?:disstid|dissid|playlistId|playlistid|id)=(\d+)/)
    return fallback ? fallback[1] : ''
  }

  static async parse(url) {
    try {
      const playlistId = this.extractPlaylistId(url)
      if (!playlistId) {
        throw new ParseError('未能从链接中识别歌单 ID', this.platform)
      }

      const { rawData, fromCache } = await this.fetchWithCache(playlistId, () =>
        this.loadRawPlaylist(playlistId, url)
      )
      if (fromCache) {
        console.log('[qq] 命中缓存:', playlistId)
      }

      const songs = this.normalizeSongs(rawData.songs)
      if (!songs.length) {
        throw new ParseError('歌单内容为空或无法访问', this.platform)
      }

      return this.buildResult({
        playlistId,
        title: rawData.title || `QQ音乐歌单 ${playlistId}`,
        coverUrl: rawData.coverUrl || '',
        songs
      })
    } catch (error) {
      if (error instanceof ParseError) throw error
      throw new ParseError('歌单详情获取失败', this.platform, error)
    }
  }

  static async loadRawPlaylist(playlistId, sourceUrl) {
    // 优先方案：直接请求公开歌单接口（static headers 中已带 Referer: https://y.qq.com/）
    try {
      const raw = await this.loadFromApi(playlistId)
      if (raw && raw.songs.length) {
        console.log('[qq] 接口解析成功:', playlistId)
        return raw
      }
    } catch (error) {
      console.warn('[qq] 接口解析失败:', error.message)
    }

    // 兜底方案：分享页 HTML 内嵌 JSON
    const targets = [
      sourceUrl,
      `https://i.y.qq.com/n2/m/share/details/taoge.html?id=${playlistId}`,
      `https://y.qq.com/n/ryqq/playlist/${playlistId}`
    ].filter((item) => item && /^https?:/i.test(item))

    for (const target of new Set(targets)) {
      try {
        const raw = await this.loadFromHtml(target)
        if (raw) {
          console.log('[qq] 页面解析成功:', target)
          return raw
        }
      } catch (error) {
        console.warn('[qq] 页面解析失败:', target, error.message)
      }
    }

    throw new ParseError('歌单详情获取失败', this.platform)
  }

  /** 优先方案：分享页 HTML 内嵌的 __INITIAL_DATA__ 等 JSON */
  static async loadFromHtml(target) {
    const html = await this.requestHtml(target)
    const data = this.extractJsonByMarkers(html, HTML_MARKERS)
    if (!data) return null

    const node = this.findDeep(
      data,
      (value) => this.isPlaylistNode(value),
      { maxDepth: 10 }
    )
    if (!node) return null

    const songlist = this.songListOf(node)
    const songs = this.toSongs(songlist)
    if (!songs.length) return null

    return {
      title: node.dissname || node.dissName || node.name || '',
      coverUrl: node.logo || node.pic || node.cover || '',
      songs
    }
  }

  static isPlaylistNode(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const songlist = this.songListOf(value)
    return Array.isArray(songlist) && songlist.length > 0
  }

  static songListOf(value) {
    if (!value || typeof value !== 'object') return null
    return value.songlist || value.songList || value.song_list || null
  }

  /** 公开的歌单详情接口（Referer 必须为 https://y.qq.com/），按 total_song_num 循环分页 */
  static async loadFromApi(playlistId) {
    const songs = []
    let title = ''
    let coverUrl = ''
    let total = 0

    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (page > 0) await sleep(PAGE_DELAY)

      let json = null
      const begin = page * PAGE_SIZE

      try {
        json = await this.requestJson(this.apiUrl(playlistId, begin, PAGE_SIZE))
      } catch (error) {
        // 第一页失败时换成不带分页参数的兼容地址再试一次
        if (page === 0) {
          try {
            json = await this.requestJson(this.legacyApiUrl(playlistId))
          } catch (legacyError) {
            throw new ParseError('歌单详情获取失败', this.platform, legacyError)
          }
        } else {
          console.warn('[qq] 分页请求失败:', begin, error.message)
          break
        }
      }

      const node = this.playlistNodeOf(json)
      if (!node) {
        if (page === 0) throw new ParseError('歌单详情获取失败', this.platform)
        break
      }

      const list = this.songListOf(node) || []
      if (!total) total = Number(node.total_song_num || node.songnum || 0)
      if (!title && (node.dissname || node.dissName || node.name)) {
        title = node.dissname || node.dissName || node.name
        coverUrl = node.logo || node.pic || node.cover || ''
      }

      songs.push(...list)

      // 最后一页 / 已取满总数 / 接口不再返回数据
      if (list.length < PAGE_SIZE) break
      if (total && songs.length >= total) break
      if (!list.length) break
    }

    const uniqueSongs = this.uniqueSongs(songs)
    console.log(`[qq] 分页完成: ${uniqueSongs.length}${total ? `/${total}` : ''}`)

    if (!uniqueSongs.length) {
      throw new ParseError('歌单内容为空或无法访问', this.platform)
    }

    return {
      title,
      coverUrl,
      songs: this.toSongs(uniqueSongs)
    }
  }

  static playlistNodeOf(json) {
    const cdlist = (json && (json.cdlist || (json.data && json.data.cdlist))) || []
    return Array.isArray(cdlist) && cdlist.length ? cdlist[0] : null
  }

  static apiUrl(playlistId, begin, num) {
    return (
      'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg' +
      `?type=1&json=1&utf8=1&onlysong=0&disstid=${playlistId}` +
      `&song_begin=${begin}&song_num=${num}&format=json`
    )
  }

  static legacyApiUrl(playlistId) {
    return (
      'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg' +
      `?type=1&json=1&utf8=1&onlysong=0&disstid=${playlistId}&format=json`
    )
  }

  static uniqueSongs(list) {
    const seen = new Set()
    return (Array.isArray(list) ? list : []).filter((song) => {
      if (!song || typeof song !== 'object') return false
      const key = song.songmid || song.songMid || song.mid || song.songid || song.id
      if (!key) return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  static toSongs(songlist) {
    return this.normalizeSongs(
      (Array.isArray(songlist) ? songlist : []).map((song) => ({
        name: song.songname || song.songName || song.name || song.title,
        artist: this.artistOf(song),
        album:
          song.albumname ||
          song.albumName ||
          (song.album && (song.album.name || song.album.title)) ||
          ''
      }))
    )
  }

  static artistOf(song) {
    const singer = song.singer || song.singers || song.artist
    if (Array.isArray(singer)) {
      return singer
        .map((item) => (item && (item.name || item.title)) || '')
        .filter(Boolean)
        .join(' / ')
    }
    return singer || ''
  }
}

module.exports = QQAdapter
