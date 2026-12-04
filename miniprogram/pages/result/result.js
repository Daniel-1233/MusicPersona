const { CLOUD_FILE_PREFIX } = require('../../config')

const DEFAULT_DIMENSION_NAMES = ['社交能量', '情绪浓度', '审美个性', '精神共鸣']
const PLATFORM_NAMES = {
  netease: '网易云音乐',
  qq: 'QQ 音乐',
  kugou: '酷狗音乐',
  kuwo: '酷我音乐',
  qishui: '汽水音乐'
}

const POSTER_WIDTH = 750
const POSTER_HEIGHT = 1000

/* ------------------------------ 通用工具 ------------------------------ */

function clampScore(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.max(0, Math.min(100, Math.round(num)))
}

function normalizeCoverUrl(url) {
  const text = String(url || '').trim()
  if (!text) return ''
  // 开发者工具的本地临时文件（http://tmp/、http://usr/）不能改成 https
  if (/^https?:\/\/(tmp|usr)\//i.test(text)) return text
  // 小程序真机不支持 http 图片，网易云等封面可直接换成 https
  return text.replace(/^http:\/\//i, 'https://')
}

/** 拼接云存储根目录下的人格插画地址，文件名统一小写 */
function buildPersonaImage(mbti) {
  const letters = String(mbti || '').trim().toLowerCase()
  if (!letters || !CLOUD_FILE_PREFIX) return ''
  return `cloud://${CLOUD_FILE_PREFIX}/${letters}.png`
}

/** 云存储根目录下的小程序码 */
function buildWxcodeImage() {
  if (!CLOUD_FILE_PREFIX) return ''
  return `cloud://${CLOUD_FILE_PREFIX}/wxcode.png`
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.arcTo(x + width, y, x + width, y + r, r)
  ctx.lineTo(x + width, y + height - r)
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r)
  ctx.lineTo(x + r, y + height)
  ctx.arcTo(x, y + height, x, y + height - r, r)
  ctx.lineTo(x, y + r)
  ctx.arcTo(x, y, x + r, y, r)
  ctx.closePath()
}

function fitText(ctx, text, maxWidth) {
  const value = String(text || '')
  if (ctx.measureText(value).width <= maxWidth) return value

  let result = value
  while (result.length > 1 && ctx.measureText(result + '…').width > maxWidth) {
    result = result.slice(0, -1)
  }
  return result + '…'
}

function wrapText(ctx, text, maxWidth, maxLines) {
  const chars = Array.from(String(text || ''))
  const lines = []
  let line = ''

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]

    if (char === '\n') {
      lines.push(line)
      line = ''
      if (lines.length >= maxLines) break
      continue
    }

    const testLine = line + char
    if (ctx.measureText(testLine).width > maxWidth && line) {
      lines.push(line)
      line = char
      if (lines.length >= maxLines) break
    } else {
      line = testLine
    }
  }

  if (lines.length < maxLines && line) {
    lines.push(line)
  }

  if (!lines.length) lines.push('')
  return lines
}

/** 云文件先下载成本地路径，https 图片用 getImageInfo 拿本地路径 */
function getLocalImagePath(src) {
  return new Promise((resolve) => {
    const text = String(src || '').trim()
    if (!text) {
      resolve('')
      return
    }

    // 兜底超时，避免云文件下载既无 success 也无 fail 时一直卡住加载状态
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    setTimeout(() => finish(''), 4000)

    if (text.indexOf('cloud://') === 0) {
      wx.cloud.downloadFile({
        fileID: text,
        success: (res) => finish((res && res.tempFilePath) || ''),
        fail: () => finish('')
      })
      return
    }

    wx.getImageInfo({
      src: text,
      success: (res) => finish((res && res.path) || text),
      fail: () => finish(text)
    })
  })
}

function loadImage(canvas, src) {
  const url = normalizeCoverUrl(src)
  if (!url) return Promise.resolve(null)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    try {
      const image = canvas.createImage()
      image.onload = () => finish(image)
      image.onerror = () => finish(null)
      setTimeout(() => finish(null), 3000)
      image.src = url
    } catch (error) {
      finish(null)
    }
  })
}

/* ------------------------------ 海报绘制 ------------------------------ */

async function drawPoster(canvas, payload) {
  const { persona, dimensions, playlistTitle, coverUrl, songCount, personaImage, wxcodeImage } =
    payload
  const width = POSTER_WIDTH
  const height = POSTER_HEIGHT

  canvas.width = width
  canvas.height = height

  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, width, height)

  // 图片必须全部就绪后再开始绘制，否则海报会缺图
  const [coverPath, figurePath, wxcodePath] = await Promise.all([
    getLocalImagePath(coverUrl),
    getLocalImagePath(personaImage),
    getLocalImagePath(wxcodeImage)
  ])
  const [cover, figure, wxcode] = await Promise.all([
    loadImage(canvas, coverPath),
    loadImage(canvas, figurePath),
    loadImage(canvas, wxcodePath)
  ])

  // 背景
  ctx.fillStyle = '#EBF0F2'
  ctx.fillRect(0, 0, width, height)

  /* ------------------------------ 1. 顶部信息 ------------------------------ */

  // 歌单封面
  ctx.save()
  roundRect(ctx, 40, 40, 120, 120, 16)
  ctx.clip()

  if (cover) {
    ctx.drawImage(cover, 40, 40, 120, 120)
  } else {
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(40, 40, 120, 120)

    ctx.fillStyle = '#C3CDD3'
    ctx.font = '48px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('♪', 100, 104)
  }
  ctx.restore()

  // 歌单名称
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillStyle = '#2C3E50'
  ctx.font = '700 32px "PingFang SC", sans-serif'
  ctx.fillText(fitText(ctx, playlistTitle || '我的歌单', 190), 180, 60)

  // 歌曲数
  ctx.fillStyle = '#6B7280'
  ctx.font = '24px "PingFang SC", sans-serif'
  ctx.fillText(`共 ${songCount || 0} 首歌`, 180, 110)

  // 扫码引导：靠右靠近小程序码，留出呼吸感
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'

  // 旋律线：与下方文案等宽的柔和波浪，波峰波谷点缀醒目音符
  const melodyLeft = 375
  const melodyRight = 537
  const melodyY = 86
  const melodyStep = (melodyRight - melodyLeft) / 4

  ctx.beginPath()
  ctx.moveTo(melodyLeft, melodyY)
  ctx.bezierCurveTo(
    melodyLeft + melodyStep * 0.33,
    melodyY - 11,
    melodyLeft + melodyStep * 0.67,
    melodyY - 11,
    melodyLeft + melodyStep,
    melodyY
  )
  ctx.bezierCurveTo(
    melodyLeft + melodyStep * 1.33,
    melodyY + 13,
    melodyLeft + melodyStep * 1.67,
    melodyY + 13,
    melodyLeft + melodyStep * 2,
    melodyY
  )
  ctx.bezierCurveTo(
    melodyLeft + melodyStep * 2.33,
    melodyY - 13,
    melodyLeft + melodyStep * 2.67,
    melodyY - 13,
    melodyLeft + melodyStep * 3,
    melodyY
  )
  ctx.bezierCurveTo(
    melodyLeft + melodyStep * 3.33,
    melodyY + 13,
    melodyLeft + melodyStep * 3.67,
    melodyY + 13,
    melodyRight,
    melodyY
  )
  ctx.strokeStyle = '#C4CBD6'
  ctx.lineWidth = 2
  ctx.stroke()

  // 5 个音符自由散落：位置与大小都刻意不规则，像被风吹散的乐谱
  const melodyNotes = [
    { text: '♪', x: 382, y: 62, size: 34 },
    { text: '♫', x: 418, y: 97, size: 27 },
    { text: '♩', x: 455, y: 72, size: 31 },
    { text: '♪', x: 498, y: 104, size: 25 },
    { text: '♫', x: 533, y: 78, size: 29 }
  ]

  ctx.fillStyle = '#3A4753'
  ctx.textBaseline = 'middle'
  melodyNotes.forEach((note) => {
    ctx.font = `${note.size}px "PingFang SC", sans-serif`
    ctx.fillText(note.text, note.x, note.y)
  })

  ctx.textBaseline = 'top'
  ctx.fillStyle = '#8A94A6'
  ctx.font = '18px "PingFang SC", sans-serif'
  ctx.fillText('扫码解锁专属音乐人格', 456, 138)

  // 小程序码：白色圆角框内居中绘制
  roundRect(ctx, 590, 40, 120, 120, 16)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()

  if (wxcode) {
    // 四周留 6px 呼吸位，保证码完整且居中
    const wxcodeSize = 108
    const wxcodeX = 590 + (120 - wxcodeSize) / 2
    const wxcodeY = 40 + (120 - wxcodeSize) / 2

    ctx.save()
    roundRect(ctx, 590, 40, 120, 120, 16)
    ctx.clip()
    ctx.drawImage(wxcode, wxcodeX, wxcodeY, wxcodeSize, wxcodeSize)
    ctx.restore()
  } else {
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#9AA5AD'
    ctx.font = '18px "PingFang SC", sans-serif'
    ctx.fillText('小程序码', 650, 100)
  }

  /* ------------------------------ 2. 核心形象 ------------------------------ */

  // MBTI 字母（超宽时等比缩小，避免压到右侧插画）
  const mbtiText = String(persona.mbti || 'INFP').toUpperCase()
  // 左侧区域的垂直中心线：X 40 到插画左侧留白 410 的中点
  const leftCenterX = 225
  const leftMaxWidth = 370
  let mbtiSize = 160
  ctx.font = `800 ${mbtiSize}px "PingFang SC", sans-serif`
  const mbtiWidth = ctx.measureText(mbtiText).width
  if (mbtiWidth > leftMaxWidth) {
    mbtiSize = Math.floor((mbtiSize * leftMaxWidth) / mbtiWidth)
  }

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#2C3E50'
  ctx.font = `800 ${mbtiSize}px "PingFang SC", sans-serif`
  ctx.fillText(mbtiText, leftCenterX, 360)

  // 人格头衔：与 MBTI 共用同一条垂直中心线
  const personaTitle = String(persona.personaTitle || '').trim()
  let titleSize = 38
  ctx.textBaseline = 'top'
  ctx.fillStyle = '#2C3E50'
  ctx.font = `bold ${titleSize}px "PingFang SC", sans-serif`

  if (ctx.measureText(personaTitle).width > leftMaxWidth) {
    titleSize = 32
    ctx.font = `bold ${titleSize}px "PingFang SC", sans-serif`
  }

  ctx.fillText(fitText(ctx, personaTitle, leftMaxWidth), leftCenterX, 388)

  // 恢复默认左对齐，避免影响后续文字
  ctx.textAlign = 'left'

  // 形象图：固定 290×290 相框，Cover 模式等比缩放 + 居中裁剪
  const frameX = 420
  const frameY = 180
  const frameSize = 290

  roundRect(ctx, frameX, frameY, frameSize, frameSize, 24)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()

  if (figure) {
    const imgW = figure.width || frameSize
    const imgH = figure.height || frameSize
    // 取宽高缩放比中较大的一个，保证图片完全填满相框、不留白边
    const scale = Math.max(frameSize / imgW, frameSize / imgH)
    const drawWidth = imgW * scale
    const drawHeight = imgH * scale
    const offsetX = frameX + (frameSize - drawWidth) / 2
    const offsetY = frameY + (frameSize - drawHeight) / 2

    ctx.save()
    roundRect(ctx, frameX, frameY, frameSize, frameSize, 24)
    ctx.clip()
    ctx.drawImage(figure, offsetX, offsetY, drawWidth, drawHeight)
    ctx.restore()
  }

  /* ------------------------------ 3. 四维分析 ------------------------------ */

  roundRect(ctx, 40, 520, 670, 280, 24)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()

  dimensions.forEach((item, index) => {
    const rowY = 560 + index * 60
    const score = clampScore(item.score)

    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#2C3E50'
    ctx.font = '500 26px "PingFang SC", sans-serif'
    ctx.fillText(item.name || DEFAULT_DIMENSION_NAMES[index], 70, rowY)

    const barX = 250
    const barY = rowY - 7
    const barWidth = 340
    const barHeight = 14

    roundRect(ctx, barX, barY, barWidth, barHeight, 7)
    ctx.fillStyle = '#E5E7EB'
    ctx.fill()

    const fillWidth = Math.max((barWidth * score) / 100, score > 0 ? 14 : 0)
    if (fillWidth > 0) {
      roundRect(ctx, barX, barY, fillWidth, barHeight, 7)
      ctx.fillStyle = '#84A59D'
      ctx.fill()
    }

    ctx.textAlign = 'right'
    ctx.fillStyle = '#6B7280'
    ctx.font = '600 26px "PingFang SC", sans-serif'
    ctx.fillText(String(score), 670, rowY)
  })

  /* ------------------------------ 4. 底部个性语 ------------------------------ */

  roundRect(ctx, 40, 820, 670, 120, 24)
  ctx.fillStyle = '#FFFFFF'
  ctx.fill()

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  // 左右双色引号
  ctx.textAlign = 'left'
  ctx.fillStyle = '#84A59D'
  ctx.font = 'bold 60px "PingFang SC", sans-serif'
  ctx.fillText('“', 70, 876)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#a1c9bfff'
  ctx.font = 'bold 60px "PingFang SC", sans-serif'
  ctx.fillText('”', 680, 876)

  // 金句正文：单行不折行，超宽自动降字号
  const quoteText = String(persona.goldenLine || '').trim()
  const quoteMaxWidth = 500
  let quoteSize = 32
  ctx.font = `600 ${quoteSize}px "PingFang SC", sans-serif`
  while (quoteSize > 22 && ctx.measureText(quoteText).width > quoteMaxWidth) {
    quoteSize -= 1
    ctx.font = `600 ${quoteSize}px "PingFang SC", sans-serif`
  }

  ctx.textAlign = 'center'
  ctx.fillStyle = '#1A2530'
  ctx.fillText(fitText(ctx, quoteText, quoteMaxWidth), 375, 885)

  // 极细装饰线，分隔内容区与底部
  ctx.beginPath()
  ctx.moveTo(40, 940)
  ctx.lineTo(710, 940)
  ctx.strokeStyle = 'rgba(138, 148, 166, 0.22)'
  ctx.lineWidth = 1
  ctx.stroke()

  // 免责声明
  ctx.fillStyle = '#9AA5AD'
  ctx.font = '20px "PingFang SC", sans-serif'
  ctx.fillText('生成你的专属音乐人格 · 仅供娱乐', 375, 964)
}

/* -------------------------------- 页面 -------------------------------- */

Page({
  data: {
    persona: null,
    dimensions: [],
    personaImage: '',
    imageFailed: false,
    playlistTitle: '',
    coverUrl: '',
    songCount: 0,
    platformName: '',
    showPoster: false,
    posterReady: false,
    saving: false
  },

  onLoad() {
    const app = getApp()
    const persona = app.globalData.pendingResult
    const playlist = app.globalData.pendingPlaylist || {}

    if (!persona || !persona.mbti) {
      return
    }

    const sourceDimensions = Array.isArray(persona.dimensions) ? persona.dimensions : []
    const dimensions = sourceDimensions.slice(0, 4).map((item, index) => ({
      name: (item && item.name) || DEFAULT_DIMENSION_NAMES[index],
      score: clampScore(item && item.score),
      description: (item && item.description) || ''
    }))

    while (dimensions.length < 4) {
      const index = dimensions.length
      dimensions.push({
        name: DEFAULT_DIMENSION_NAMES[index],
        score: 60,
        description: '音乐里的你，正在慢慢展开。'
      })
    }

    // 插画地址由前端按云存储 FileID 前缀拼接（文件名统一小写）
    const personaImage = buildPersonaImage(persona.mbti)
    console.log('最终拿到的图片路径:', personaImage)

    this.setData({
      persona,
      dimensions,
      personaImage,
      imageFailed: false,
      playlistTitle: playlist.title || '',
      coverUrl: normalizeCoverUrl(playlist.coverUrl),
      songCount: playlist.songs ? playlist.songs.length : 0,
      platformName: PLATFORM_NAMES[playlist.platform] || ''
    })

    wx.setNavigationBarTitle({ title: '我的音乐人格' })
  },

  /** 图片渲染失败时只打日志，不清空数据，避免卡片闪一下变空白 */
  imgError(e) {
    console.error('图片渲染失败了：', e && e.detail)
    console.log('失败的图片路径:', this.data.personaImage)
    this.setData({ imageFailed: true })
  },

  openPoster() {
    if (!this.data.persona) return

    this.setData({ showPoster: true, posterReady: false }, () => {
      setTimeout(() => this.drawPoster(), 100)
    })
  },

  drawPoster(retried) {
    if (!this.data.showPoster) return

    const query = this.createSelectorQuery()
    query
      .select('#posterCanvas')
      .fields({ node: true, size: true })
      .exec(async (res) => {
        const result = res && res[0]
        const canvas = result && result.node

        if (!canvas) {
          if (!retried) {
            setTimeout(() => this.drawPoster(true), 200)
            return
          }
          wx.showToast({ title: '海报画布初始化失败', icon: 'none' })
          return
        }

        this.canvasNode = canvas

        try {
          await drawPoster(canvas, {
            persona: this.data.persona,
            dimensions: this.data.dimensions,
            playlistTitle: this.data.playlistTitle,
            coverUrl: this.data.coverUrl,
            songCount: this.data.songCount,
            personaImage: this.data.personaImage,
            wxcodeImage: buildWxcodeImage()
          })

          if (this.data.showPoster) {
            this.setData({ posterReady: true })
          }
        } catch (error) {
          console.error('海报绘制失败:', error)
          wx.showToast({ title: '海报绘制失败，请重试', icon: 'none' })
          // 出错也要结束加载态，避免一直转圈
          this.setData({ posterReady: true })
        }
      })
  },

  async savePoster() {
    if (this.data.saving || !this.canvasNode) return

    this.setData({ saving: true })

    try {
      const tempFilePath = await new Promise((resolve, reject) => {
        wx.canvasToTempFilePath({
          canvas: this.canvasNode,
          x: 0,
          y: 0,
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          destWidth: POSTER_WIDTH,
          destHeight: POSTER_HEIGHT,
          fileType: 'png',
          quality: 1,
          success: (result) => resolve(result.tempFilePath),
          fail: (error) => reject(error)
        })
      })

      await new Promise((resolve, reject) => {
        wx.saveImageToPhotosAlbum({
          filePath: tempFilePath,
          success: resolve,
          fail: reject
        })
      })

      wx.showToast({ title: '已保存到相册', icon: 'success' })
    } catch (error) {
      const message = String((error && error.errMsg) || '')

      if (/auth deny|authorize|scope.writePhotosAlbum/i.test(message)) {
        wx.showModal({
          title: '需要相册权限',
          content: '保存海报需要允许访问相册，请在设置中开启后重试。',
          confirmText: '去设置',
          success: (res) => {
            if (res.confirm) wx.openSetting({})
          }
        })
      } else if (/cancel/i.test(message)) {
        // 用户主动取消，不打扰
      } else {
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
      }
    } finally {
      this.setData({ saving: false })
    }
  },

  closePoster() {
    this.setData({ showPoster: false, posterReady: false })
  },

  backHome() {
    getApp().globalData.pendingPlaylist = null
    getApp().globalData.pendingResult = null
    wx.reLaunch({ url: '/pages/index/index' })
  },

  onShareAppMessage() {
    return {
      title: '测测你的歌单人格，看看你像哪种乐器？',
      path: '/pages/index/index'
    }
  },

  onShareTimeline() {
    return {
      title: '测测你的歌单人格，看看你像哪种乐器？'
    }
  },

  noop() {}
})
