'use strict'

/**
 * analyzePersona 差异对比测试
 *
 * 验证新版 Prompt（temperature=0.3 + 强流派人格绑定）是否解决
 * "不同歌单输出相同结果" 的 Bug。
 *
 * 测试会打印两组极端数据集（全摇滚 / 全民谣）的：
 *   1) User Prompt（发给大模型的完整消息）
 *   2) 返回的 JSON（MBTI、personaTitle、dimensions 等）
 * 若大模型 Key 未配置，两组都会走 fallback；fallback 本身也按流派动态推导。
 */

const { main, extractFeatures } = require('./index')

/* ==================== 数据集 A：全摇滚歌单 ==================== */
const ROCK_SONGS = [
  { name: '海阔天空', artist: 'Beyond', album: '乐与怒' },
  { name: '光辉岁月', artist: 'Beyond', album: '命运派对' },
  { name: '不再犹豫', artist: 'Beyond', album: '犹豫' },
  { name: '挪威的森林', artist: '伍佰 & China Blue', album: '爱情的尽头' },
  { name: '突然的自我', artist: '伍佰 & China Blue', album: '泪桥' },
  { name: '蓝莲花', artist: '许巍', album: '时光·漫步' },
  { name: '曾经的你', artist: '许巍', album: '每一刻都是崭新的' },
  { name: '倔强', artist: '五月天', album: '神的孩子都在跳舞' },
  { name: '温柔', artist: '五月天', album: '爱情万岁' },
  { name: '夜空中最亮的星', artist: '逃跑计划', album: '世界' },
  { name: '追梦赤子心', artist: 'GALA', album: '追梦赤子心' },
  { name: '一万次悲伤', artist: '逃跑计划', album: '世界' },
  { name: '公路之歌', artist: '痛仰乐队', album: '不要停止我的音乐' },
  { name: '西湖', artist: '痛仰乐队', album: '不要停止我的音乐' },
  { name: '没有理想的人不伤心', artist: '新裤子', album: '生命因你而火热' },
  { name: '生活因你而火热', artist: '新裤子', album: '生命因你而火热' },
  { name: '山海', artist: '草东没有派对', album: '丑奴儿' },
  { name: '烂泥', artist: '草东没有派对', album: '丑奴儿' },
  { name: '杀死那个石家庄人', artist: '万能青年旅店', album: '万能青年旅店' },
  { name: '秦皇岛', artist: '万能青年旅店', album: '万能青年旅店' }
]

/* ==================== 数据集 B：全民谣歌单 ==================== */
const FOLK_SONGS = [
  { name: '成都', artist: '赵雷', album: '无法长大' },
  { name: '理想', artist: '赵雷', album: '吉姆餐厅' },
  { name: '南山南', artist: '马頔', album: '孤岛' },
  { name: '傲寒', artist: '马頔', album: '孤岛' },
  { name: '平凡之路', artist: '朴树', album: '猎户星座' },
  { name: '那些花儿', artist: '朴树', album: '我去2000年' },
  { name: '消愁', artist: '毛不易', album: '平凡的一天' },
  { name: '像我这样的人', artist: '毛不易', album: '平凡的一天' },
  { name: '安和桥', artist: '宋冬野', album: '安和桥北' },
  { name: '董小姐', artist: '宋冬野', album: '安和桥北' },
  { name: '理想三旬', artist: '陈鸿宇', album: '浓烟下的诗歌电台' },
  { name: '途中', artist: '陈鸿宇', album: '浓烟下的诗歌电台' },
  { name: '故乡', artist: '许巍', album: '那一年' },
  { name: '丁香花', artist: '唐磊', album: '丁香花' },
  { name: '同桌的你', artist: '老狼', album: '校园民谣1' },
  { name: '睡在我上铺的兄弟', artist: '老狼', album: '校园民谣1' },
  { name: '春风十里', artist: '鹿先森乐队', album: '所有的酒都不如你' },
  { name: '晚风', artist: '好妹妹', album: '春生' },
  { name: '七月上', artist: 'Jam', album: '七月上' },
  { name: '遥不可及的你', artist: '花粥', album: '遥不可及的你' }
]

/* ==================== 辅助函数 ==================== */

function printJson(label, value) {
  console.log(`${label}:`)
  console.log(JSON.stringify(value, null, 2))
}

function printFeatures(label, features) {
  console.log(`\n--- ${label} ---`)
  console.log(`歌曲数: ${features.songCount}`)
  console.log(
    '流派占比:',
    features.genreRatio.map((item) => `${item.genre} ${item.ratio}%`).join(' / ')
  )
  console.log(
    'Top 5 艺人:',
    features.topArtists.slice(0, 5).map((item) => `${item.name}(${item.count}首)`).join(' / ')
  )
  console.log(
    'Top 主题词:',
    features.themeWords.map((item) => `${item.word}(${item.count}次)`).join(' / ')
  )
}

/** 用内联方式拼出 Prompt 结构供对比 */
function printPrompt(label, features, context) {
  const artistLines =
    features.topArtists
      .map((item, index) => `${index + 1}. ${item.name}（${item.count} 首，${item.ratio}%）`)
      .join('\n') || '暂无'
  const genreLines =
    features.genreRatio
      .map((item) => `${item.genre} ${item.count} 首（${item.ratio}%）`)
      .join('、') || '暂无'
  const themeLines =
    features.themeWords
      .map((item) => `${item.word}（${item.count} 次）`)
      .join('、') || '暂无'

  const message = `平台：${context.platform || '未知'}\n歌单 ID：${context.playlistId || '未知'}\n歌曲总数：${features.songCount}\n\n【Top 10 艺人】\n${artistLines}\n\n【流派占比】\n${genreLines}\n\n【歌名主题词频】\n${themeLines}\n\n...歌曲列表省略...`

  console.log(`\n--- ${label} (User Prompt 前 600 字) ---`)
  console.log(message.slice(0, 600))
  if (message.length > 600) {
    console.log('...(truncated) 完整长度:', message.length, '字')
  }
}

/* ==================== 测试执行 ==================== */

async function runTest(dataset, label) {
  console.log(`\n${'='.repeat(60)}`)
  console.log(`🎵 ${label}`)
  console.log(`${'='.repeat(60)}`)

  const features = extractFeatures(dataset)
  printFeatures('特征提取', features)
  printPrompt('发给大模型的 User Prompt', features, { platform: label, playlistId: `mock-${label}` })

  const startedAt = Date.now()
  const result = await main({
    platform: label,
    playlistId: `mock-${label}`,
    songs: dataset
  })
  const cost = Date.now() - startedAt

  console.log(`\n耗时: ${cost}ms`)
  console.log(`数据来源: ${result.meta && result.meta.source}`)
  if (result.meta && result.meta.fallbackReason) {
    console.log(`降级原因: ${result.meta.fallbackReason}`)
  }

  const data = result.data || {}
  console.log(`MBTI: ${data.mbti}`)
  console.log(`personaTitle: ${data.personaTitle}`)
  console.log(`summary 字数: ${data.summary ? data.summary.length : 0}`)
  console.log(`goldenLine: ${data.goldenLine}`)

  if (data.dimensions && data.dimensions.length) {
    data.dimensions.forEach((dim) => {
      console.log(`  ${dim.name}: ${dim.score} 分`)
    })
  }

  const scores = (data.dimensions || []).map((dim) => dim.score)
  const scoreSpread =
    scores.length >= 4 ? Math.max(...scores) - Math.min(...scores) : 0
  console.log(`分数跨度（最大-最小）: ${scoreSpread}（越大说明差异化越好）`)

  return { label, features, result, scoreSpread }
}

async function mainTest() {
  const apiKey = String(process.env.SILICONFLOW_API_KEY || '').trim()
  console.log('analyzePersona 差异对比测试')
  console.log(`日期: ${new Date().toISOString()}`)
  console.log(
    `API Key: ${apiKey ? apiKey.slice(0, 6) + '***' + apiKey.slice(-4) : '未配置（将走降级）'}`
  )

  const rockResult = await runTest(ROCK_SONGS, '全摇滚歌单')
  const folkResult = await runTest(FOLK_SONGS, '全民谣歌单')

  console.log(`\n${'='.repeat(60)}`)
  console.log('📊 差异化验证结论')
  console.log(`${'='.repeat(60)}`)

  const rockMbti = rockResult.result.data.mbti
  const folkMbti = folkResult.result.data.mbti
  const rockTitle = rockResult.result.data.personaTitle
  const folkTitle = folkResult.result.data.personaTitle

  console.log(`摇滚 MBTI: ${rockMbti}   |   民谣 MBTI: ${folkMbti}`)
  console.log(`摇滚标题: ${rockTitle}`)
  console.log(`民谣标题: ${folkTitle}`)

  const mbtiDifferent = rockMbti !== folkMbti
  const titleDifferent = rockTitle !== folkTitle

  console.log(
    `\nMBTI 不同: ${mbtiDifferent ? '✅ PASS' : '❌ FAIL — 两次输出相同 MBTI！'}`
  )
  console.log(
    `personaTitle 不同: ${titleDifferent ? '✅ PASS' : '❌ FAIL — 两次输出相同标题！'}`
  )

  const rockSpread = rockResult.scoreSpread
  const folkSpread = folkResult.scoreSpread
  console.log(
    `摇滚分数跨度: ${rockSpread}  |  民谣分数跨度: ${folkSpread}` +
      `  ${rockSpread >= 15 && folkSpread >= 15 ? '✅' : '⚠️ 分数过于集中'}`
  )

  console.log(
    `\n综合判定: ${mbtiDifferent && titleDifferent ? '✅ 全部通过 — Prompt 重构有效' : '❌ 存在问题，请检查 Prompt'}`
  )
}

mainTest().catch((error) => {
  console.error('测试脚本执行失败:', error)
  process.exitCode = 1
})
