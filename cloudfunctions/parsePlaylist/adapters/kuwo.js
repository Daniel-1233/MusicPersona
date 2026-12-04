'use strict'

const { BaseAdapter, ParseError } = require('./base')

const PAGE_SIZE = 1000
const MAX_PAGES = 20
/** 分页请求间隔，避免触发风控 */
const PAGE_DELAY = 200

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const HTML_MARKERS = [
  'window.__NUXT__',
  '__NUXT__',
  'window.__INITIAL_STATE__',
  '__INITIAL_STATE__',
  'window.__INITIAL_DATA__',
  '__INITIAL_DATA__'
]

class KuwoAdapter extends BaseAdapter {
  static platform = 'kuwo'
  static platformName = '酷我音乐'
  static domains = ['kuwo.cn']
  static headers = {
    Referer: 'https://www.kuwo.cn/'
  }

  /** 支持 /playlist_detail/123、/playlist/123、?pid=123 */
  static extractPlaylistId(url) {
    const text = String(url || '')

    let parsed = null
    try {
      parsed = new URL(text)
    } catch (error) {
      parsed = null
    }

    if (parsed) {
      for (const key of ['pid', 'playlistId', 'playlistid', 'id']) {
        const value = parsed.searchParams.get(key)
        if (value && /^\d+$/.test(value)) return value
      }

      const pathMatch = parsed.pathname.match(
        /(?:playlist_detail|playlist|playlistId)\/(\d+)/i
      )
      if (pathMatch) return pathMatch[1]
    }

    const fallback = text.match(/(?:pid|playlistId|playlistid)=(\d+)/)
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
        console.log('[kuwo] 命中缓存:', playlistId)
      }

      const songs = this.normalizeSongs(rawData.songs)
      if (!songs.length) {
        throw new ParseError('歌单内容为空或无法访问', this.platform)
      }

      return this.buildResult({
        playlistId,
        title: rawData.title || `酷我歌单 ${playlistId}`,
        coverUrl: rawData.coverUrl || '',
        songs
      })
    } catch (error) {
      if (error instanceof ParseError) throw error
      throw new ParseError('歌单详情获取失败', this.platform, error)
    }
  }

  static async loadRawPlaylist(playlistId, sourceUrl) {
    try {
      const raw = await this.loadFromApi(playlistId)
      if (raw && raw.songs.length) {
        console.log('[kuwo] 接口解析成功:', playlistId)
        return raw
      }
    } catch (error) {
      console.warn('[kuwo] 接口解析失败:', error.message)
    }

    try {
      const raw = await this.loadFromHtml(sourceUrl)
      if (raw) {
        console.log('[kuwo] 页面解析成功:', sourceUrl)
        return raw
      }
    } catch (error) {
      console.warn('[kuwo] 页面解析失败:', error.message)
    }

    throw new ParseError('歌单详情获取失败', this.platform)
  }

  /** 公开接口：nplserver 歌单信息（按 total 循环分页，单页 1000 首） */
  static async loadFromApi(pid) {
    const songs = []
    let title = ''
    let coverUrl = ''
    let total = 0

    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (page > 0) await sleep(PAGE_DELAY)

      const json = await this.requestJson(this.apiUrl(pid, page))
      const list =
        (json && (json.musiclist || (json.data && json.data.musiclist))) || []

      if (!Array.isArray(list) || !list.length) break

      if (!total) total = Number(json.total || json.num || 0)
      if (!title) title = json.name || json.title || ''
      if (!coverUrl) coverUrl = json.pic || json.cover || ''

      songs.push(...list)

      if (list.length < PAGE_SIZE) break
      if (total && songs.length >= total) break
    }

    const uniqueSongs = this.uniqueSongs(songs)
    console.log(`[kuwo] 分页完成: ${uniqueSongs.length}${total ? `/${total}` : ''}`)

    if (!uniqueSongs.length) return null

    return {
      title,
      coverUrl,
      songs: this.toSongs(uniqueSongs)
    }
  }

  static uniqueSongs(list) {
    const seen = new Set()
    return (Array.isArray(list) ? list : []).filter((song) => {
      if (!song || typeof song !== 'object') return false
      const key = song.id || song.rid || song.musicrid
      if (!key) return true
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  static apiUrl(pid, page) {
    return (
      'http://nplserver.kuwo.cn/pl.svc?op=getlistinfo' +
      `&pid=${pid}&pn=${page}&rn=${PAGE_SIZE}` +
      '&k=1&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1' +
      '&vipver=MUSIC_9.1.1.1&newver=1'
    )
  }

  /** 兜底方案：页面内嵌 JSON */
  static async loadFromHtml(target) {
    if (!target) return null

    const html = await this.requestHtml(target)
    const data = this.extractJsonByMarkers(html, HTML_MARKERS)
    if (!data) return null

    const list = this.findDeep(
      data,
      (value) => Array.isArray(value) && value.some((item) => this.looksLikeSong(item)),
      { maxDepth: 10 }
    )
    if (!list) return null

    const songs = this.toSongs(list)
    if (!songs.length) return null

    const meta = this.findDeep(
      data,
      (value) =>
        Boolean(
          value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            (value.playlistName || value.playlist_name)
        ),
      { maxDepth: 8 }
    )

    return {
      title: meta ? meta.playlistName || meta.playlist_name || meta.name : '',
      coverUrl: meta ? meta.pic || meta.cover || '' : '',
      songs
    }
  }

  static looksLikeSong(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    return Boolean(
      (item.name || item.songname) && (item.artist || item.singer || item.singername)
    )
  }

  static toSongs(list) {
    return this.normalizeSongs(
      (Array.isArray(list) ? list : []).map((item) => ({
        name: item.name || item.songname || item.song_name,
        artist: item.artist || item.singer || item.singername || '',
        album: item.album || item.albumname || item.album_name || ''
      }))
    )
  }
}

module.exports = KuwoAdapter
