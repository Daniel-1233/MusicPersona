const { analyzePersona } = require('../../utils/request')

const MESSAGES = [
  '正在阅读你的第 1 首歌…',
  '正在整理你的音乐偏好…',
  '正在理解你的情绪偏好…',
  '正在描摹你的人格轮廓…',
  '正在为你写人格画像…',
  '最后一步，把旋律变成文字…'
]

const MESSAGE_INTERVAL = 1400
/** 保证文案轮播完整展示，最短停留约 8.4 秒 */
const MIN_DURATION = 8400
const REDIRECT_DELAY = 400

Page({
  data: {
    playlistTitle: '',
    songCount: 0,
    message: MESSAGES[0],
    messageIndex: 0,
    progress: 12
  },

  onLoad() {
    const playlist = getApp().globalData.pendingPlaylist

    if (!playlist || !Array.isArray(playlist.songs) || !playlist.songs.length) {
      wx.showToast({ title: '歌单数据丢失，请重新粘贴链接', icon: 'none' })
      setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 1400)
      return
    }

    this.playlist = playlist
    this.startedAt = Date.now()
    this.destroyed = false

    this.setData({
      playlistTitle: playlist.title || '你的歌单',
      songCount: playlist.songs.length,
      message: MESSAGES[0],
      messageIndex: 0,
      progress: 12
    })

    this.startTicker()
    this.requestPersona()
  },

  startTicker() {
    this.ticker = setInterval(() => {
      if (this.destroyed) return

      const next = this.data.messageIndex + 1
      const index = next % MESSAGES.length

      this.setData({
        messageIndex: index,
        message: MESSAGES[index],
        progress: Math.min(92, 12 + next * 13)
      })
    }, MESSAGE_INTERVAL)
  },

  async requestPersona() {
    try {
      const playlist = this.playlist
      const persona = await analyzePersona({
        platform: playlist.platform,
        playlistId: playlist.playlistId,
        songs: playlist.songs
      })

      if (!persona || !persona.mbti) {
        throw new Error('画像生成失败，请稍后再试')
      }

      this.persona = persona
      this.maybeFinish()
    } catch (error) {
      this.handleError(error)
    }
  },

  maybeFinish() {
    if (this.finishing || this.destroyed) return

    this.finishing = true
    const wait = Math.max(0, MIN_DURATION - (Date.now() - this.startedAt))

    this.finishTimer = setTimeout(() => {
      if (this.destroyed) return

      this.setData({ progress: 100, message: '你的音乐人格画像准备好了' })

      this.redirectTimer = setTimeout(() => {
        if (this.destroyed) return
        this.clearTimers()

        getApp().globalData.pendingResult = this.persona
        wx.redirectTo({ url: '/pages/result/result' })
      }, REDIRECT_DELAY)
    }, wait)
  },

  handleError(error) {
    if (this.destroyed) return

    this.clearTimers()

    if (error && error.code === 'LIMIT_EXCEEDED') {
      wx.showModal({
        title: '今日次数已用完',
        content: '今日测试次数已达上限，明天再来吧～',
        showCancel: false,
        confirmText: '返回首页',
        success: () => {
          wx.reLaunch({ url: '/pages/index/index' })
        }
      })
      return
    }

    wx.showToast({
      title: (error && error.message) || '分析失败，请稍后再试',
      icon: 'none',
      duration: 2200
    })

    this.redirectTimer = setTimeout(() => {
      wx.navigateBack({
        delta: 1,
        fail: () => wx.reLaunch({ url: '/pages/index/index' })
      })
    }, 1600)
  },

  clearTimers() {
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
    if (this.finishTimer) {
      clearTimeout(this.finishTimer)
      this.finishTimer = null
    }
    if (this.redirectTimer) {
      clearTimeout(this.redirectTimer)
      this.redirectTimer = null
    }
  },

  onUnload() {
    this.destroyed = true
    this.clearTimers()
  }
})
