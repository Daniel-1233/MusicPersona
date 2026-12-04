'use strict'

/**
 * 本地直连测试脚本（不经过云函数入口，方便定位 adapter 问题）
 * 运行：node test-local.js
 */

const registry = require('./adapters')

const adapterOf = {
  netease: require('./adapters/netease'),
  qq: require('./adapters/qq'),
  kugou: require('./adapters/kugou'),
  kuwo: require('./adapters/kuwo'),
  qishui: require('./adapters/qishui')
}

const targets = [
  { platform: 'netease', url: 'https://music.163.com/playlist?id=3778678' },
  { platform: 'qq', url: 'https://y.qq.com/n/ryqq/playlist/7260055256' },
  { platform: 'kuwo', url: 'https://www.kuwo.cn/playlist_detail/1082685104' },
  { platform: 'kugou', url: 'https://www.kugou.com/yy/special/single/125032.html' },
  { platform: 'kugou', url: 'https://www.kugou.com/yy/special/single/3102174.html' },
  { platform: 'kugou', url: 'https://m.kugou.com/songlist/gcid_3zjix7eyzhz09d/?src_cid=3zjix7eyzhz09d&uid=1026350849&chl=message&iszlist=1' },
  { platform: 'kugou', url: 'https://t1.kugou.com/2Rutf9G7V3' }
]

async function runOne({ platform, url }) {
  console.log('\n=========================================')
  console.log(`🚀 开始测试: ${platform}`)
  console.log(`🔗 链接: ${url}`)

  // 先验证 adapters/index.js 的字典导出是否正常
  const exported = registry[platform]
  if (!exported || typeof exported.parse !== 'function') {
    console.log(`⚠️ 跳过：adapters/index.js 未正确导出 ${platform}（缺少 parse 方法）`)
    return { platform, ok: false }
  }

  const adapter = adapterOf[platform]
  if (!adapter || typeof adapter.parse !== 'function') {
    console.log(`⚠️ 跳过：未找到 ${platform}.js`)
    return { platform, ok: false }
  }

  try {
    const start = Date.now()
    const result = await adapter.parse(url)
    const cost = Date.now() - start

    console.log(`✅ 解析成功 (耗时 ${cost}ms)`)
    console.log(`📋 歌单名: ${result.title}`)
    console.log(`🆔 playlistId: ${result.playlistId}`)
    console.log(`🎵 歌曲数: ${result.songs.length}`)

    if (result.songs.length) {
      console.log('🎧 前三首:')
      result.songs.slice(0, 3).forEach((song, index) => {
        console.log(`   ${index + 1}. ${song.name} - ${song.artist} (${song.album})`)
      })
    }

    return { platform, ok: result.songs.length > 0, count: result.songs.length }
  } catch (error) {
    console.log('❌ 解析失败')
    console.log(`错误信息: ${error.message}`)
    if (error.platform) console.log(`平台: ${error.platform}`)
    if (error.cause) console.log(`底层原因: ${error.cause.message || error.cause}`)
    return { platform, ok: false, count: 0 }
  }
}

async function main() {
  console.log('开始多平台本地测试...')
  console.log(
    'adapters/index.js 导出:',
    Object.keys(registry).filter((key) => typeof registry[key] === 'function')
  )

  const summary = []
  for (const target of targets) {
    summary.push(await runOne(target))
  }

  console.log('\n=========================================')
  console.log('📊 测试汇总:')
  summary.forEach((item) => {
    console.log(`- ${item.platform}: ${item.ok ? `成功 (${item.count} 首)` : '未拿到歌曲'}`)
  })
}

main()
