'use strict'

const { BaseAdapter, ParseError } = require('./base')

const SONG_CHUNK_SIZE = 100
/** 分页/分批请求之间的间隔，避免触发平台风控 */
const PAGE_DELAY = 200

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class NeteaseAdapter extends BaseAdapter {
  static platform = 'netease'
  static platformName = '网易云音乐'
  static domains = ['music.163.com', '163cn.tv']
  static headers = {
    Referer: 'https://music.163.com/',
    Cookie: 'os=pc; appver=2.9.7; channel=netease;'
  }

  /** 支持 playlist?id=xxx、#/playlist?id=xxx、/playlist/xxx 等形态 */
  static extractPlaylistId(url) {
    let parsed
    try {
      parsed = new URL(url)
    } catch (error) {
      return ''
    }

    const queryId = parsed.searchParams.get('id')
    if (queryId && /^\d+$/.test(queryId)) return queryId

    if (parsed.hash) {
      const hashText = parsed.hash.replace(/^#/, '')
      const hashId = new URLSearchParams(hashText.split('?')[1] || '').get('id')
      if (hashId && /^\d+$/.test(hashId)) return hashId
    }

    const pathMatch = parsed.pathname.match(/\/playlist\/(\d+)/)
    if (pathMatch) return pathMatch[1]

    return ''
  }

  static async parse(url) {
    let target = url
    if (this.hostnameOf(url) === '163cn.tv') {
      target = await this.resolveShortUrl(url)
    }

    const playlistId = this.extractPlaylistId(target)
    if (!playlistId) {
      throw new ParseError('未能从链接中识别歌单 ID', this.platform)
    }

    const detail = await this.fetchPlaylistDetail(playlistId)
    const playlist = detail.playlist || {}
    let tracks = detail.tracks || []

    // v6 接口的 tracks 可能被截断，用 trackIds 补齐缺失部分（每批 100 个）
    const trackIds = (playlist.trackIds || [])
      .map((item) => item && item.id)
      .filter(Boolean)

    if (trackIds.length) {
      const known = new Set(tracks.map((track) => track && track.id).filter(Boolean))
      const missing = trackIds.filter((id) => !known.has(id))
      if (missing.length) {
        tracks = tracks.concat(await this.fetchTracksByIds(missing))
      }
    }

    tracks = this.uniqueTracks(tracks)
    const total = Number(playlist.trackCount || 0)
    if (total && tracks.length < total) {
      console.warn(`[netease] 歌曲数量不足: ${tracks.length}/${total}`)
    }

    const songs = this.toSongs(tracks)
    if (!songs.length) {
      throw new ParseError('歌单内容为空或无法访问', this.platform)
    }

    return this.buildResult({
      playlistId,
      title: playlist.name || `网易云歌单 ${playlistId}`,
      coverUrl: playlist.coverImgUrl || '',
      songs
    })
  }

  static async fetchPlaylistDetail(playlistId) {
    const endpoints = [
      `https://music.163.com/api/v6/playlist/detail?id=${playlistId}&n=1000&s=8`,
      `https://music.163.com/api/playlist/detail?id=${playlistId}`
    ]

    let candidate = null
    let lastError = null

    for (const endpoint of endpoints) {
      try {
        const json = await this.requestJson(endpoint)
        const playlist = json && json.playlist
        if (!playlist) {
          lastError = new Error('接口未返回 playlist 字段')
          continue
        }

        const tracks = (playlist.tracks || []).concat(json.songs || [])
        if (tracks.length) {
          return { playlist, tracks }
        }

        if (!candidate && Array.isArray(playlist.trackIds) && playlist.trackIds.length) {
          candidate = { playlist, tracks: [] }
        }
        lastError = new Error('接口未返回歌曲数据')
      } catch (error) {
        lastError = error
      }
    }

    if (candidate) return candidate

    throw new ParseError('歌单详情获取失败', this.platform, lastError)
  }

  static async fetchTracksByIds(ids) {
    const songs = []

    for (let index = 0; index < ids.length; index += SONG_CHUNK_SIZE) {
      if (index > 0) await sleep(PAGE_DELAY)

      const chunk = ids.slice(index, index + SONG_CHUNK_SIZE)
      try {
        const json = await this.requestJson(
          `https://music.163.com/api/song/detail?ids=[${chunk.join(',')}]`
        )
        if (json && Array.isArray(json.songs)) {
          songs.push(...json.songs)
        } else {
          console.warn('[netease] 歌曲详情分片无数据:', chunk.length)
        }
      } catch (error) {
        console.warn('[netease] 歌曲详情分片失败:', error.message)
      }
    }

    return songs
  }

  static uniqueTracks(tracks) {
    const seen = new Set()
    return (Array.isArray(tracks) ? tracks : []).filter((track) => {
      const id = track && track.id
      if (!id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  }

  static toSongs(tracks) {
    return this.normalizeSongs(
      (Array.isArray(tracks) ? tracks : []).map((track) => {
        const artists = track.ar || track.artists || []
        const album = track.al || track.album || {}

        return {
          name: track.name,
          artist: artists
            .map((item) => (item && item.name) || '')
            .filter(Boolean)
            .join(' / '),
          album: typeof album === 'string' ? album : album.name || ''
        }
      })
    )
  }
}

module.exports = NeteaseAdapter
