const { CLOUD_ENV } = require('./config')

App({
  onLaunch() {
    if (!wx.cloud) {
      console.error('当前基础库不支持云开发，请使用 2.2.3 及以上版本')
      return
    }

    const options = { traceUser: true }
    if (CLOUD_ENV) {
      options.env = CLOUD_ENV
    }
    console.log('[cloud] init 环境:', options.env || '默认环境')
    wx.cloud.init(options)
  },

  globalData: {
    // 页面之间传递的临时数据（避免把几百首歌塞进 URL）
    pendingPlaylist: null,
    pendingResult: null
  }
})
