/**
 * 云函数调用封装
 * 小程序端不存放任何第三方 API Key，所有敏感调用都在云函数内完成。
 */

function callFunction(name, data) {
  return new Promise((resolve, reject) => {
    wx.cloud.callFunction({
      name,
      data: data || {},
      success: (res) => resolve(res.result),
      fail: (error) => reject(error)
    })
  })
}

/**
 * 解析歌单分享文本
 * @param {string} shareText
 * @returns {Promise<{platform:string, playlistId:string, title:string, coverUrl:string, songs:Array}>}
 */
async function parsePlaylist(shareText) {
  let result
  try {
    result = await callFunction('parsePlaylist', { shareText })
  } catch (error) {
    const wrapped = new Error('网络开小差了，请稍后再试')
    wrapped.code = 'NETWORK_ERROR'
    throw wrapped
  }

  if (!result || !result.ok) {
    const failed = new Error(
      (result && result.message) || '暂时无法解析该链接，请换一个歌单试试'
    )
    failed.code = (result && result.code) || 'PARSE_FAILED'
    throw failed
  }

  const data = result.data || {}
  // 云端可能下发酷狗样本不足的提示，透传给页面
  if (result.tip) data.tip = result.tip

  return data
}

/**
 * 根据歌单生成音乐人格画像
 * @param {{platform:string, playlistId:string, songs:Array}} payload
 * @returns {Promise<{mbti:string, personaTitle:string, summary:string, dimensions:Array, goldenLine:string}>}
 */
async function analyzePersona(payload) {
  let result
  try {
    result = await callFunction('analyzePersona', payload || {})
  } catch (error) {
    const wrapped = new Error('网络开小差了，请稍后再试')
    wrapped.code = 'NETWORK_ERROR'
    throw wrapped
  }

  if (!result || !result.ok) {
    const failed = new Error((result && result.message) || '分析失败，请稍后再试')
    failed.code = (result && result.code) || 'ANALYZE_FAILED'
    throw failed
  }

  return result.data
}

module.exports = {
  callFunction,
  parsePlaylist,
  analyzePersona
}
