'use strict'

const cloud = require('wx-server-sdk')
const { parseShareText } = require('./adapters')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const MAX_TEXT_LENGTH = 3000
const FRIENDLY_PARSE_FAILED = '暂时无法解析该链接，请换一个歌单试试'

/** 酷狗分享页只下发 10 首预览，样本太少，返回给前端做提示 */
const KUGOU_PREVIEW_TIP =
  '酷狗当前仅支持解析前 10 首预览曲目，样本较少可能导致结果不准。建议导入其他音乐平台的完整歌单以获取更精准的人格分析～'

function buildTip(platform, songs) {
  if (platform === 'kugou' && Array.isArray(songs) && songs.length <= 10) {
    return KUGOU_PREVIEW_TIP
  }
  return ''
}

/** 这两个错误的 message 本身就是面向用户的文案，可直接展示 */
const USER_FACING_ERRORS = new Set(['ParseError', 'RouterError'])

function friendlyMessage(error) {
  if (
    error &&
    USER_FACING_ERRORS.has(error.name) &&
    typeof error.message === 'string' &&
    error.message
  ) {
    return error.message
  }
  return FRIENDLY_PARSE_FAILED
}

function fail(code, message, platform = '') {
  return { ok: false, code, platform, message }
}

/**
 * 入参：{ shareText: string }
 * 出参：{ ok: true, data: { platform, playlistId, title, coverUrl, songs } }
 *      或 { ok: false, code, platform, message }（message 为面向用户的话术，不含技术细节）
 */
exports.main = async (event = {}) => {
  const rawText = typeof event.shareText === 'string' ? event.shareText : ''
  const shareText = rawText.slice(0, MAX_TEXT_LENGTH).trim()

  if (!shareText) {
    return fail('INVALID_INPUT', '请先粘贴歌单分享链接')
  }

  console.log('[parsePlaylist] input:', shareText.slice(0, 200))

  try {
    const { url, data } = await parseShareText(shareText)
    console.log(
      '[parsePlaylist] ok:',
      data.platform,
      data.playlistId,
      `${data.songs.length} songs`,
      url
    )

    const payload = {
      ok: true,
      data: {
        platform: data.platform,
        playlistId: data.playlistId,
        title: data.title,
        coverUrl: data.coverUrl,
        songs: data.songs
      }
    }

    const tip = buildTip(data.platform, data.songs)
    if (tip) {
      payload.tip = tip
      console.log('[parsePlaylist] tip:', data.platform, data.songs.length)
    }

    return payload
  } catch (error) {
    console.error(
      '[parsePlaylist] error:',
      error && error.code,
      error && error.platform,
      error && error.message
    )

    if (error && error.code === 'NO_URL') {
      return fail('NO_URL', '没有识别到链接，请粘贴完整的歌单分享链接')
    }

    return fail(
      (error && error.code) || 'PARSE_FAILED',
      friendlyMessage(error),
      (error && error.platform) || ''
    )
  }
}
