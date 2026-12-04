'use strict'

/**
 * 歌单人格分析云函数
 *
 * 入参：{ platform, playlistId, songs: [{ name, artist, album }] }
 * 出参：{ ok, data: { mbti, personaTitle, summary, dimensions, goldenLine }, meta }
 *
 * 流程：本地特征提取 -> 调用硅基流动大模型 -> 严格 JSON 解析 -> 失败则模板降级
 */

const https = require('https')

// 云开发数据库：结果缓存 + 每日限次
let cloud = null
let db = null
let _ = null

try {
  cloud = require('wx-server-sdk')
  cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
  db = cloud.database()
  _ = db.command
} catch (error) {
  console.warn('[analyzePersona] 云开发数据库未初始化:', error && error.message)
}

const CACHE_COLLECTION = 'persona_cache'
const LIMIT_COLLECTION = 'user_limits'
const DAILY_LIMIT = 3

const API_URL = 'https://api.siliconflow.cn/v1/chat/completions'
const API_KEY_ENV = 'SILICONFLOW_API_KEY'
const MODEL = 'Qwen/Qwen2.5-72B-Instruct'
const REQUEST_TIMEOUT = 20000

const MBTI_TYPES = new Set([
  'INFP', 'INFJ', 'INTP', 'INTJ',
  'ENFP', 'ENFJ', 'ENTP', 'ENTJ',
  'ISFP', 'ISFJ', 'ISTP', 'ISTJ',
  'ESFP', 'ESFJ', 'ESTP', 'ESTJ'
])

const MBTI_LABELS = {
  INFP: '温柔理想家',
  INFJ: '深海观察家',
  INTP: '脑内探险家',
  INTJ: '秩序建筑师',
  ENFP: '自由发光体',
  ENFJ: '温暖领航员',
  ENTP: '灵感碰撞家',
  ENTJ: '目标掌舵手',
  ISFP: '松弛生活家',
  ISFJ: '细水长流家',
  ISTP: '冷静节奏家',
  ISTJ: '稳健收藏家',
  ESFP: '热烈能量体',
  ESFJ: '氛围营造家',
  ESTP: '现场行动派',
  ESTJ: '行动组织者'
}

/** 固定 16 型人格乐器头衔：由 MBTI 字母直接映射，不交给大模型自由生成 */
const FIXED_MBTI_TITLES = {
  INFP: '深情低语的宽厚大提琴',
  ENFP: '阳光烂漫的轻快小尤克',
  INFJ: '空灵觉醒的神圣天使琴',
  ENFJ: '温暖包容的优雅小提琴',
  INTP: '理性漫游的科幻合成器',
  ENTP: '锋芒毕露的狂飙电吉他',
  INTJ: '洞察秩序的黑白三角琴',
  ENTJ: '雷霆指挥的交响定音鼓',
  ISFP: '慵懒随性的古朴小陶笛',
  ESFP: '华丽闪耀的沉醉萨克斯',
  ISTJ: '沉稳严谨的厚重低音号',
  ISFJ: '温润治愈的温柔木吉他',
  ISTP: '冷静精准的爆裂架子鼓',
  ESTP: '纵情燃烧的嘹亮冲锋号',
  ESFJ: '优雅共情的悠扬银长笛',
  ESTJ: '昂扬奋进的金色法国号'
}

const DEFAULT_DIMENSION_NAMES = ['社交能量', '情绪浓度', '审美个性', '精神共鸣']

/** 大模型输出中绝对不允许出现的疾病 / 负面词汇 */
const BANNED_WORDS = [
  '抑郁',
  '焦虑',
  '自闭',
  '躁郁',
  '双相',
  '精神病',
  '心理疾病',
  '抑郁症',
  '焦虑症',
  '自杀',
  '自残',
  '社恐'
]

/** 本地流派词典：按歌名 + 艺人 + 专辑关键词命中，未命中的默认归为流行 */
const GENRE_RULES = [
  {
    genre: '摇滚',
    keywords: [
      '摇滚', 'rock', '乐队', 'band', 'beyond', '五月天', '伍佰', '许巍',
      '逃跑计划', '痛仰', '新裤子', '万能青年旅店', '草东', '刺猬', 'live',
      '演唱会', '吉他', '鼓点'
    ]
  },
  {
    genre: '民谣',
    keywords: [
      '民谣', 'folk', '赵雷', '朴树', '毛不易', '柳爽', '房东的猫',
      '好妹妹', '马頔', '宋冬野', '成都', '故乡', '远方'
    ]
  },
  {
    genre: '电子',
    keywords: ['电子', 'electronic', 'edm', 'dj', 'remix', '电音', '舞曲', '合成器', 'beat']
  },
  {
    genre: '说唱',
    keywords: ['说唱', 'rap', 'hip-hop', 'hiphop', '嘻哈', 'flow', 'gai']
  },
  {
    genre: 'R&B',
    keywords: ['r&b', 'rnb', '灵魂', 'soul', 'neo soul', '律动','王力宏']
  },
  {
    genre: '爵士',
    keywords: ['爵士', 'jazz', '蓝调', 'blues', 'swing', 'bossa']
  },
  {
    genre: '古典',
    keywords: [
      '古典', 'classical', '交响', '协奏', '奏鸣', '弦乐', '贝多芬',
      '莫扎特', '巴赫', '肖邦'
    ]
  },
  {
    genre: '古风',
    keywords: ['古风', '国风', '戏腔', '琵琶', '古筝', '江湖', '长安', '烟雨', '红尘', '青花', '兰亭']
  },
  {
    genre: '流行',
    keywords: ['流行', 'pop', '情歌', '金曲', '热歌', '单曲']
  }
]

/** 歌名情感主题词典（全部使用正向标签） */
const THEME_RULES = [
  {
    word: '爱情',
    keywords: ['爱', '恋', '情', '心动', '告白', '吻', '婚礼', '喜欢', '想你', '念你']
  },
  {
    word: '青春',
    keywords: ['青春', '少年', '校园', '夏天', '毕业', '同桌', '操场', '十七', '十八']
  },
  {
    word: '梦想',
    keywords: ['梦', '理想', '追光', '远方', '天空', '星', '勇敢', '倔强', '坚持', '未来']
  },
  {
    word: '自由',
    keywords: ['自由', '飞', '流浪', '旅行', '海', '风', '路上']
  },
  {
    word: '回忆',
    keywords: ['回忆', '从前', '过去', '时间', '岁月', '旧', '曾经', '十年', '后来']
  },
  {
    word: '城市夜色',
    keywords: ['城市', '夜', '街', '灯', '地铁', '雨', '霓虹', '北京', '上海', '成都']
  },
  {
    word: '治愈',
    keywords: ['治愈', '温暖', '拥抱', '阳光', '安稳', '陪', '家', '平凡', '安']
  },
  {
    word: '成长',
    keywords: ['成长', '长大', '告别', '离开', '重逢', '改变', '故事']
  },
  {
    word: '热血',
    keywords: ['勇', '战', '英雄', '光', '燃烧', '怒', '不屈', '江湖']
  }
]

const THEME_SENTENCES = {
  爱情: '重视细腻的情感连接，也愿意认真表达在意',
  青春: '珍惜成长里的闪光片段，对明天保持期待',
  梦想: '愿意为热爱持续投入，把目标一步步变成日常',
  自由: '向往辽阔和不被定义的生活，心里始终留着一阵风',
  回忆: '擅长把经历沉淀成温柔的力量，也懂得向前看',
  城市夜色: '在忙碌日常里保留感受力，能发现平凡场景里的浪漫',
  治愈: '懂得照顾自己，也不吝惜把温暖分给别人',
  成长: '把变化看作新的可能，在每一次告别后重新出发',
  热血: '面对挑战时有一股不服输的劲，也愿意为热爱站台'
}

const SYSTEM_PROMPT = `你是一位专业的音乐心理分析师。你的任务是评估用户歌单的音乐特征，并严格按照以下四个维度的定义，输出 20-85 的分数（50为中间值）。

【分数硬性限制】所有维度分数必须限制在 20-85 之间，严禁出现 1 或 100 这样的极值。

【评分维度定义】
1. E_I（社交能量）：
   - 偏向 E（高分 60-100）：快歌、舞曲、电音、摇滚、包含大量“Live现场版”。
   - 偏向 I（低分 0-40）：慢歌、纯音乐、民谣、原声吉他、极其私人的情感。

2. S_N（认知方式）：
   - 偏向 S（低分 0-40）：极其写实（包含具体地名、人名、日常物件），偏口语化、大众流行。
   - 偏向 N（高分 60-100）：充满隐喻、抽象（包含星辰、宇宙、时间、梦境），追求深意。

3. T_F（决策依据）：
   - 偏向 T（低分 0-40）：说唱、重摇滚、批判现实、强调客观与逻辑。
   - 偏向 F（高分 60-100）：情歌、OST、伤感抒情、强调共情与感性。

4. J_P（生活态度）：
   - 偏向 J（低分 0-40）：歌单风格极其统一（如全是古典或全是某歌手），有秩序感。
   - 偏向 P（高分 60-100）：流派极度混杂（大杂烩），风格跳跃。

【输出格式】
你不需要输出 personaTitle，系统会自动配置。请把精力全部放在撰写高质量、无 AI 味的 summary 和 goldenLine 上。
仅输出纯 JSON，不要任何多余解释，严格按照以下结构：
{
  "scores": {
    "E_I": 20到85的整数,
    "S_N": 20到85的整数,
    "T_F": 20到85的整数,
    "J_P": 20到85的整数
  },
  "summary": 【文案规则（极度重要）】
1. summary 必须控制在 80-140 字之间。
2. **严禁使用书面化的总结词**（如：不仅、还展现了、体现了、透露出、是一个...的人）。
3. **请像朋友一样对“你”说话**。句式要短，多用口语化的词（如：有点、其实、偏爱、偶尔）。
4. 必须把歌单里的【代表歌曲】自然地缝进句子里。
5. 不用面面俱到，抓住 1-2 个最突出的性格特质放大即可。

【摘要（summary）反面案例 vs 正面案例】
 反面案例（AI味重）：你的歌单中流行音乐占据了绝对主导，代表歌曲《岁月神偷》和《最后一页》展现了你的怀旧情结。你不仅充满活力，还善于思考，是一个温柔的理想主义者。
 正面案例（人话感）：你其实是个挺念旧的人，《岁月神偷》和《最后一页》这种充满画面感的歌，常常被你单曲循环。你不太喜欢太吵闹的节奏，比起去外面狂欢，你更享受戴上耳机，在自己熟悉的小世界里待着。
  
"dimensions": [
    { "name": "社交能量", "score": 等同于E_I的分数, "description": "20-40字" },
    { "name": "情绪浓度", "score": 等同于T_F的分数, "description": "20-40字" },
    { "name": "审美个性", "score": 等同于S_N的分数, "description": "20-40字" },
    { "name": "精神共鸣", "score": 等同于J_P的分数, "description": "20-40字" }
  ],
  "goldenLine": "20字以内的金句"
}`;


/* ------------------------------ 工具函数 ------------------------------ */

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
}

function clampScore(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.max(0, Math.min(100, Math.round(num)))
}

function percentOf(count, total) {
  if (!total) return 0
  return Math.round((count / total) * 1000) / 10
}

function containsBannedWord(text) {
  return BANNED_WORDS.some((word) => text.includes(word))
}

function normalizeSong(song) {
  const source = song && typeof song === 'object' ? song : {}
  return {
    name: cleanText(source.name || source.songname || source.songName),
    artist: cleanText(source.artist || source.singername || source.singer),
    album: cleanText(source.album || source.albumname || source.albumName)
  }
}

/* ---------------------------- 本地特征提取 ---------------------------- */

function classifyGenre(text) {
  const haystack = String(text || '').toLowerCase()
  let bestGenre = '流行'
  let bestHits = 0

  for (const rule of GENRE_RULES) {
    let hits = 0
    for (const keyword of rule.keywords) {
      if (haystack.includes(keyword)) hits += 1
    }
    if (hits > bestHits) {
      bestHits = hits
      bestGenre = rule.genre
    }
  }

  return bestGenre
}

function matchThemes(songName) {
  const text = String(songName || '').toLowerCase()
  const matched = []

  for (const rule of THEME_RULES) {
    if (rule.keywords.some((keyword) => text.includes(keyword))) {
      matched.push(rule.word)
    }
  }

  return matched
}

function extractFeatures(inputSongs) {
  const songs = (Array.isArray(inputSongs) ? inputSongs : [])
    .map(normalizeSong)
    .filter((song) => song.name)

  const songCount = songs.length

  const artistCounts = new Map()
  const genreCounts = new Map()
  const themeCounts = new Map()

  const decorated = songs.map((song) => {
    const genre = classifyGenre(`${song.name} ${song.artist} ${song.album}`)
    genreCounts.set(genre, (genreCounts.get(genre) || 0) + 1)

    if (song.artist) {
      artistCounts.set(song.artist, (artistCounts.get(song.artist) || 0) + 1)
    }

    const themes = matchThemes(song.name)
    themes.forEach((theme) => {
      themeCounts.set(theme, (themeCounts.get(theme) || 0) + 1)
    })

    return { ...song, genre }
  })

  const topArtists = [...artistCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 10)
    .map(([name, count]) => ({ name, count, ratio: percentOf(count, songCount) }))

  const genreRatio = [...genreCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([genre, count]) => ({ genre, count, ratio: percentOf(count, songCount) }))

  const themeWords = [...themeCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 8)
    .map(([word, count]) => ({ word, count, ratio: percentOf(count, songCount) }))

  const representativeSongs = pickRepresentativeSongs(decorated, topArtists, genreRatio, themeWords)

  return {
    songCount,
    topArtists,
    genreRatio,
    themeWords,
    representativeSongs,
    songSamples: decorated.slice(0, 50).map(({ name, artist, album }) => ({ name, artist, album }))
  }
}

function pickRepresentativeSongs(songs, topArtists, genreRatio, themeWords) {
  const picks = []
  const pickedKeys = new Set()
  const usedArtists = new Set()

  const add = (song) => {
    if (!song || picks.length >= 3) return
    const key = `${song.name}__${song.artist}`
    if (pickedKeys.has(key)) return
    picks.push({ name: song.name, artist: song.artist, album: song.album })
    pickedKeys.add(key)
    usedArtists.add(song.artist)
  }

  // 1. 最高频艺人的一首歌
  if (topArtists.length) {
    add(songs.find((song) => song.artist === topArtists[0].name))
  }

  // 2. 不同流派的代表，优先换一个艺人
  for (const item of genreRatio) {
    if (picks.length >= 3) break
    add(songs.find((song) => song.genre === item.genre && !usedArtists.has(song.artist)))
  }

  // 3. 命中核心主题的一首
  for (const theme of themeWords) {
    if (picks.length >= 3) break
    const rule = THEME_RULES.find((item) => item.word === theme.word)
    if (!rule) continue
    add(
      songs.find(
        (song) =>
          !usedArtists.has(song.artist) &&
          rule.keywords.some((keyword) => song.name.toLowerCase().includes(keyword))
      )
    )
  }

  // 4. 仍不足 3 首时，用不同艺人补足
  for (const song of songs) {
    if (picks.length >= 3) break
    if (!usedArtists.has(song.artist)) add(song)
  }

  for (const song of songs) {
    if (picks.length >= 3) break
    add(song)
  }

  return picks
}

/* ------------------------------ Prompt ------------------------------ */

function buildUserPrompt(features, context = {}) {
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

  const representativeLines =
    features.representativeSongs
      .map((song, index) => `${index + 1}. ${song.name} - ${song.artist}`)
      .join('\n') || '暂无'

  const sampleLines =
    features.songSamples
      .map(
        (song, index) =>
          `${index + 1}. ${song.name} - ${song.artist}${song.album ? `（专辑：${song.album}）` : ''}`
      )
      .join('\n') || '暂无'

  return `平台：${context.platform || '未知'}
歌单 ID：${context.playlistId || '未知'}
歌曲总数：${features.songCount}
（以下歌曲列表最多展示 50 首，请以整体特征为主）

【Top 10 艺人】
${artistLines}

【流派占比】
${genreLines}

【歌名主题词频】
${themeLines}

【代表性歌曲】
${representativeLines}

【歌曲列表】
${sampleLines}

请严格按系统要求输出 JSON。`
}

/* --------------------------- 大模型请求与解析 --------------------------- */

function callSiliconFlow(apiKey, messages) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      model: MODEL,
      messages,
      temperature: 0.3,
      top_p: 0.9,
      max_tokens: 1200,
      stream: false
    })

    const request = https.request(
      API_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      (response) => {
        let raw = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          raw += chunk
        })
        response.on('end', () => {
          const status = response.statusCode || 0

          if (status < 200 || status >= 300) {
            reject(new Error(`API 请求失败: HTTP ${status} ${raw.slice(0, 180)}`))
            return
          }

          try {
            const json = JSON.parse(raw)
            const message = json && json.choices && json.choices[0] && json.choices[0].message
            let content = message && message.content

            if (Array.isArray(content)) {
              content = content.map((part) => (part && part.text) || '').join('')
            }

            if (!content) {
              reject(new Error('API 返回内容为空'))
              return
            }

            resolve(String(content))
          } catch (error) {
            reject(new Error('API 响应不是合法 JSON'))
          }
        })
      }
    )

    request.setTimeout(REQUEST_TIMEOUT, () => {
      request.destroy(new Error(`API 请求超时（${REQUEST_TIMEOUT}ms）`))
    })
    request.on('error', reject)
    request.write(payload)
    request.end()
  })
}

/** 剥离 Markdown 代码块与前后废话，截取第一个 { 到最后一个 } */
function parseModelJson(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim()
  const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim()

  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')

  if (start < 0 || end <= start) {
    throw new Error('模型输出中没有完整 JSON')
  }

  return JSON.parse(cleaned.slice(start, end + 1))
}

function dimensionArrayOf(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') return Object.values(value)
  return []
}

function normalizePersona(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模型输出不是 JSON 对象')
  }

  // ==========================================
  // 新增逻辑：根据大模型返回的 scores 自己算 MBTI
  // ==========================================
  const scores = raw.scores || {};
  
  // 强制转换一下分数为数字，防止大模型返回字符串
  const scoreEI = Number(scores.E_I) || 50;
  const scoreSN = Number(scores.S_N) || 50;
  const scoreTF = Number(scores.T_F) || 50;
  const scoreJP = Number(scores.J_P) || 50;

  // 核心判定逻辑：> 50 取后一个字母，否则取前一个
  const mbtiE = scoreEI > 50 ? 'E' : 'I';
  const mbtiN = scoreSN > 50 ? 'N' : 'S';
  const mbtiF = scoreTF > 50 ? 'F' : 'T';
  const mbtiP = scoreJP > 50 ? 'P' : 'J';

  // 组合出最终的 MBTI
  const mbti = mbtiE + mbtiN + mbtiF + mbtiP;

  // 检查一下算出来的字母是否合法（保险起见）
  if (!MBTI_TYPES.has(mbti)) {
    throw new Error('推导出的 MBTI 不合法');
  }

  // 固定头衔：按 MBTI 直接读取本地字典，不再使用大模型生成的值
  const personaTitle = FIXED_MBTI_TITLES[mbti] || '充满未知的音乐探索者'
  const summary = cleanText(raw.summary)
  const goldenLine = cleanText(raw.goldenLine)

  if (!personaTitle || !summary || !goldenLine) {
    throw new Error('模型输出缺少必要文案字段')
  }

  // 提取并校验四个维度
  const rawDimensions = dimensionArrayOf(raw.dimensions)
  if (rawDimensions.length < 4) {
    throw new Error('dimensions 数量不足 4 项')
  }

  const dimensions = rawDimensions.slice(0, 4).map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new Error('dimensions 结构不合法')
    }

    const name = cleanText(item.name) || DEFAULT_DIMENSION_NAMES[index]
    const score = clampScore(item.score)
    const description = cleanText(item.description)

    if (score === null || !description) {
      throw new Error('dimensions 缺少 score 或 description')
    }

    return { name, score, description }
  })

  const persona = { mbti, personaTitle, summary, dimensions, goldenLine }

  if (containsBannedWord(JSON.stringify(persona))) {
    throw new Error('模型输出包含禁止词汇')
  }

  return persona
}
/* ------------------------------ 模板降级 ------------------------------ */

function ratioOfGenres(features, genres) {
  if (!features.songCount) return 0
  const counts = features.genreRatio
    .filter((item) => genres.includes(item.genre))
    .reduce((sum, item) => sum + item.count, 0)
  return counts / features.songCount
}

function chooseMbti(features) {
  const energetic = ratioOfGenres(features, ['摇滚', '电子', '说唱'])
  const soft = ratioOfGenres(features, ['民谣', '古风', '古典', '爵士'])
  const structured = ratioOfGenres(features, ['古典', '爵士'])

  const energy = energetic >= 0.28 ? 'E' : 'I'
  const mind = soft >= 0.3 ? 'N' : 'S'
  const feeling = 'F'
  const pace = structured >= 0.3 ? 'J' : 'P'

  const mbti = `${energy}${mind}${feeling}${pace}`
  return MBTI_TYPES.has(mbti) ? mbti : 'INFP'
}

function describeEnergy(score) {
  return score >= 70
    ? '节奏一响你就能进入状态，热闹场合里也能自在表达。'
    : '你更偏爱安静专注的聆听，把能量留给真正重要的时刻。'
}

function describeEmotion(score) {
  return score >= 70
    ? '你会认真接住旋律里的情绪，也很容易被一句歌词打动。'
    : '你用轻快的音乐给生活留白，情绪表达松弛而自然。'
}

function describeAesthetic(score) {
  return score >= 70
    ? '你不追逐单一流行，偏爱有辨识度的声音和叙事感。'
    : '你拥抱熟悉好听的旋律，在通俗熟悉的表达里找到稳定快乐。'
}

function describeResonance(score) {
  return score >= 70
    ? '音乐是你理解世界、安放想法的方式，常常听见自己。'
    : '音乐更像日常陪伴，你在轻快旋律里获得直接的好心情。'
}

function buildFallbackPersona(features) {
  const mbti = chooseMbti(features)

  const topGenre = features.genreRatio[0] || { genre: '流行', ratio: 100 }
  const topArtist = features.topArtists[0] || { name: '你喜欢的音乐人', count: 0 }
  const topTheme = features.themeWords[0] || { word: '旋律', count: 0 }

  const energetic = ratioOfGenres(features, ['摇滚', '电子', '说唱'])
  const soft = ratioOfGenres(features, ['民谣', '古风', '古典', '爵士'])
  const nonPop =
    features.songCount > 0
      ? 1 - (features.genreRatio.find((item) => item.genre === '流行') || { count: 0 }).count / features.songCount
      : 0

  const themeCoverage = features.songCount
    ? Math.min(
        1,
        features.themeWords.reduce((sum, item) => sum + item.count, 0) / features.songCount
      )
    : 0

  const scores = {
    energy: clampScore(35 + energetic * 100),
    emotion: clampScore(50 + themeCoverage * 45),
    aesthetic: clampScore(40 + nonPop * 90),
    resonance: clampScore(55 + soft * 80)
  }

  const themeText =
    features.themeWords.slice(0, 3).map((item) => `「${item.word}」`).join('、') || '「旋律」'

  const themeSentence =
    THEME_SENTENCES[topTheme.word] || '对喜欢的声音保持认真，也愿意在音乐里慢慢认识自己'

  const summary =
    `这份歌单共 ${features.songCount} 首歌，${topGenre.genre}占比 ${topGenre.ratio}%，` +
    `${topArtist.name}出现 ${topArtist.count} 次，是你稳定的偏好。` +
    `歌名主题集中在 ${themeText}，能看出你${themeSentence}。` +
    `整体听感兼具热度与柔软，和 ${mbti} 的你很贴合。`

  return {
    mbti,
    personaTitle: FIXED_MBTI_TITLES[mbti] || '充满未知的音乐探索者',
    summary,
    dimensions: [
      {
        name: DEFAULT_DIMENSION_NAMES[0],
        score: scores.energy,
        description: describeEnergy(scores.energy)
      },
      {
        name: DEFAULT_DIMENSION_NAMES[1],
        score: scores.emotion,
        description: describeEmotion(scores.emotion)
      },
      {
        name: DEFAULT_DIMENSION_NAMES[2],
        score: scores.aesthetic,
        description: describeAesthetic(scores.aesthetic)
      },
      {
        name: DEFAULT_DIMENSION_NAMES[3],
        score: scores.resonance,
        description: describeResonance(scores.resonance)
      }
    ],
    goldenLine: '愿你在每一段旋律里，都能遇见更舒展、更明亮的自己。'
  }
}

/* ------------------------------- 数据库 ------------------------------- */

/** 按东八区计算日期，云函数运行时是 UTC */
function todayKey() {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return now.toISOString().slice(0, 10)
}

function buildCacheKey(platform, playlistId) {
  const p = cleanText(platform) || 'unknown'
  const id = cleanText(playlistId) || 'unknown'
  return `${p}_${id}`
}

function getWxContextSafe() {
  try {
    return (cloud && cloud.getWXContext()) || {}
  } catch (error) {
    return {}
  }
}

/** 读取今日已用次数；数据库不可用时按 0 处理（不阻断主流程） */
async function readUsage(openid) {
  if (!db || !openid) return 0

  try {
    const res = await db
      .collection(LIMIT_COLLECTION)
      .where({ openid, date: todayKey() })
      .limit(1)
      .get()

    const doc = res && res.data && res.data[0]
    return doc ? Number(doc.count) || 0 : 0
  } catch (error) {
    console.warn('[analyzePersona] 读取限次失败:', error && error.message)
    return 0
  }
}

/** 生成成功后计数 +1，按 openid + 日期 独立累加 */
async function increaseUsage(openid) {
  if (!db || !openid) return

  const date = todayKey()
  const collection = db.collection(LIMIT_COLLECTION)

  try {
    const res = await collection.where({ openid, date }).limit(1).get()
    const doc = res && res.data && res.data[0]

    if (doc) {
      await collection.doc(doc._id).update({ data: { count: _.inc(1) } })
    } else {
      await collection.add({ data: { openid, date, count: 1, createdAt: new Date() } })
    }
  } catch (error) {
    console.warn('[analyzePersona] 更新限次失败:', error && error.message)
  }
}

async function readCache(cacheKey) {
  if (!db) return null

  try {
    const res = await db
      .collection(CACHE_COLLECTION)
      .where({ cacheKey })
      .limit(1)
      .get()

    const doc = res && res.data && res.data[0]
    if (doc && doc.result) {
      console.log('[analyzePersona] 命中缓存:', cacheKey)
      return doc.result
    }
    return null
  } catch (error) {
    console.warn('[analyzePersona] 读取缓存失败:', error && error.message)
    return null
  }
}

async function writeCache(cacheKey, result, extra) {
  if (!db) return

  const collection = db.collection(CACHE_COLLECTION)

  try {
    const res = await collection.where({ cacheKey }).limit(1).get()
    const doc = res && res.data && res.data[0]

    if (doc) {
      await collection.doc(doc._id).update({
        data: { result, createdAt: new Date() }
      })
      return
    }

    await collection.add({
      data: {
        cacheKey,
        platform: (extra && extra.platform) || '',
        playlistId: (extra && extra.playlistId) || '',
        songCount: (extra && extra.songCount) || 0,
        result,
        createdAt: new Date()
      }
    })
  } catch (error) {
    console.warn('[analyzePersona] 写入缓存失败:', error && error.message)
  }
}

/* ------------------------------- 入口 ------------------------------- */

exports.main = async (event = {}) => {
  const platform = cleanText(event.platform)
  const playlistId = cleanText(event.playlistId)
  const songs = Array.isArray(event.songs) ? event.songs : []

  if (!songs.length) {
    return { ok: false, code: 'INVALID_INPUT', message: '歌曲列表为空' }
  }

  let features
  try {
    features = extractFeatures(songs)
  } catch (error) {
    return { ok: false, code: 'INVALID_INPUT', message: '歌曲数据格式不正确' }
  }

  if (!features.songCount) {
    return { ok: false, code: 'INVALID_INPUT', message: '歌曲名称不能为空' }
  }

  const apiKey = cleanText(process.env[API_KEY_ENV])
  const meta = { source: 'ai', model: MODEL }

  const openid = cleanText(getWxContextSafe().OPENID)
  const cacheKey = buildCacheKey(platform, playlistId)

  // 1. 每日限次：超限直接拦截，不再消耗模型额度
  if (openid && db) {
    const used = await readUsage(openid)
    if (used >= DAILY_LIMIT) {
      return {
        ok: false,
        code: 'LIMIT_EXCEEDED',
        message: '今日测试次数已用完，明天再来吧～'
      }
    }
  }

  // 2. 歌单缓存：命中直接返回，不再请求大模型
  const cached = await readCache(cacheKey)
  if (cached) {
    return { ok: true, data: cached, meta: { source: 'cache', model: MODEL } }
  }

  // 3. 正常分析
  let data

  try {
    if (!apiKey) {
      throw new Error(`未配置环境变量 ${API_KEY_ENV}`)
    }

    const content = await callSiliconFlow(apiKey, [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(features, { platform, playlistId }) }
    ])

    data = normalizePersona(parseModelJson(content))
  } catch (error) {
    meta.source = 'fallback'
    meta.fallbackReason = cleanText(error && error.message) || '未知错误'
    data = buildFallbackPersona(features)
  }

  // 只有真正调用成功的结果才计入次数并写缓存，避免降级结果被永久固化
  if (meta.source === 'ai') {
    await increaseUsage(openid)
    await writeCache(cacheKey, data, {
      platform,
      playlistId,
      songCount: features.songCount
    })
  }

  return { ok: true, data, meta }
}

exports.extractFeatures = extractFeatures
exports.buildFallbackPersona = buildFallbackPersona
exports.parseModelJson = parseModelJson
exports.normalizePersona = normalizePersona
