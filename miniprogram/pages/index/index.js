const { extractUrl, detectPlatform } = require('../../utils/link')
const { parsePlaylist } = require('../../utils/request')

Page({
  data: {
    shareText: '',
    platformKey: '',
    platformLabel: '粘贴后自动识别平台',
    loading: false,
    canAnalyze: false
  },

  onInput(event) {
    this.refreshText(event.detail.value)
  },

  onPaste() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim()
        if (!text) {
          wx.showToast({ title: '剪贴板里没有内容', icon: 'none' })
          return
        }
        this.refreshText(text)
      },
      fail: () => {
        wx.showToast({ title: '读取剪贴板失败，请长按输入框粘贴', icon: 'none' })
      }
    })
  },

  refreshText(text) {
    const url = extractUrl(text)
    const rule = url ? detectPlatform(url) : null

    let platformLabel = '粘贴后自动识别平台'
    if (url && !rule) platformLabel = '暂时无法识别这个链接'
    if (rule) platformLabel = rule.name

    this.setData({
      shareText: text,
      platformKey: rule ? rule.key : '',
      platformLabel,
      canAnalyze: Boolean(url) && Boolean(rule) && !this.data.loading
    })
  },

  async onAnalyze() {
    if (this.data.loading) return

    const text = this.data.shareText.trim()
    const url = extractUrl(text)
    const rule = url ? detectPlatform(url) : null

    if (!url) {
      wx.showToast({ title: '请先粘贴歌单分享链接', icon: 'none' })
      return
    }

    if (!rule) {
      wx.showToast({
        title: '暂不支持该链接，试试网易云 / QQ / 酷狗 / 酷我 / 汽水',
        icon: 'none',
        duration: 2500
      })
      return
    }

    // 前端粗识别：先告诉用户识别到了哪个平台，再去云端解析
    wx.showToast({
      title: `已识别到${rule.name}链接`,
      icon: 'none',
      duration: 1600
    })

    this.setData({ loading: true, canAnalyze: false, platformKey: rule.key, platformLabel: rule.name })

    try {
      const playlist = await parsePlaylist(text)
      const songs = (playlist && playlist.songs) || []

      if (!songs.length) {
        wx.showToast({ title: '这个歌单里还没有歌曲', icon: 'none' })
        return
      }

      if (playlist.tip) {
        wx.showModal({
          title: '温馨提示',
          content: playlist.tip,
          showCancel: false,
          confirmText: '我知道了',
          confirmColor: '#2C3E50',
          success: (modalRes) => {
            if (modalRes.confirm) {
              this.goAnalyze(playlist, rule)
            }
          }
        })
        return
      }

      this.goAnalyze(playlist, rule)
    } catch (error) {
      wx.showToast({
        title: error.message || '解析失败，请稍后再试',
        icon: 'none',
        duration: 2500
      })
    } finally {
      this.setData({
        loading: false,
        canAnalyze: Boolean(this.data.platformKey)
      })
    }
  },

  goAnalyze(playlist, rule) {
    const app = getApp()
    app.globalData.pendingPlaylist = {
      platform: playlist.platform || rule.key,
      playlistId: playlist.playlistId || '',
      title: playlist.title || '未命名歌单',
      coverUrl: playlist.coverUrl || '',
      songs: playlist.songs || []
    }
    app.globalData.pendingResult = null

    wx.navigateTo({ url: '/pages/loading/loading' })
  },

  onShareAppMessage() {
    return {
      title: '测测你的歌单人格，看看你是哪种乐器？',
      path: '/pages/index/index'
    }
  },

  onShareTimeline() {
    return {
      title: '测测你的歌单人格，看看你是哪种乐器？'
    }
  }
})
