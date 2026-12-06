# MusicPersona · 歌单人格

> “你循环的那些歌，也许比你先读懂自己。”

![Platform](https://img.shields.io/badge/Platform-WeChat_Mini_Program-4A4A4A?style=flat-square&logo=wechat&logoColor=white) ![Backend](https://img.shields.io/badge/Backend-CloudBase-5B7DB1?style=flat-square&logo=cloud&logoColor=white) ![LLM](https://img.shields.io/badge/LLM-Qwen_72B-84A59D?style=flat-square&logo=openai&logoColor=white) ![License](https://img.shields.io/badge/License-MIT-84A59D?style=flat-square) ![Status](https://img.shields.io/badge/Status-Online_Success-84A59D?style=flat-square)

**MusicPersona** 是一款基于微信小程序与 AI 大语言模型（LLM）的音乐性格测试工具。用户只需粘贴公开分享的歌单链接，系统即可自动抓取曲风、流派与高频词汇，生成极具深度的“音乐人格画像”（包含 MBTI、专属乐器头衔、四维分析），并支持 Canvas 渲染专属分享海报。

_(注：本项目目前已在微信正式上线，搜索 **「歌单人格」** 即可体验)_

## 核心特征
-  **多平台解析**：利用 Adapter 模式，支持解析网易云、QQ音乐等主流平台的公开歌单链接。
    
-  **大模型深度分析**：接入国产大模型（Qwen-72B），精准提取音乐特征，并由纯代码逻辑强制推导 16 型 MBTI。
    
-  **高定视觉设计**：为 16 种人格定制了低多边形（Low-Poly）专属乐器插画，告别廉价的“AI塑料感”。
    
-  **海报自裂变闭环**：采用 Canvas 2D 绘制高清海报，完美嵌入真实小程序码，实现自然的社交裂变。
    
-  **防刷与成本控制**：基于云数据库构建了完整的歌单缓存与用户限流机制，保护个人 API 余额。
    

##  技术架构

- **前端**：微信小程序原生框架
    
- **后端**：微信云开发（云函数 + 云数据库 + 云存储）
    
- **AI 引擎**：硅基流动 (SiliconFlow) - Qwen/Qwen2.5-72B-Instruct
    
- **UI 风格**：莫兰迪色系（雾霾蓝 + 鼠尾草绿）
    

##  核心实现与踩坑复盘

在开发过程中，遇到了许多真实的技术挑战，以下是核心的解决方案总结：

#### 1. 破解大模型的“讨好型人格”

- **痛点**：让大模型直接输出 MBTI 时，它极其偏爱给用户“和稀泥”，全部输出 INFP 等温和人格。
    
- **解法**：在 Prompt 中限定大模型只输出四个维度（E/I, S/N, T/F, J/P）的 0-100 打分，并将 `temperature` 压至 0.3。拿到分数后，由纯 JS 代码 `>50` 强制推导出四个字母，夺回定夺权。
    

#### 2. Canvas 海报绘制的裁剪与排版

- **痛点**：不同插画原图长宽比不同，导致绘制时排版错位；不同 MBTI 字母（如 INFJ 窄，ENFJ 宽）导致文字重心不稳。
    
- **解法**：利用 `ctx.save()` + `ctx.clip()` 锁死裁剪框，采用 **Cover 模式** 绘制图片；强制设置 `ctx.textAlign = 'center'` 保证文字垂直居中。
    

#### 3. 商业防线：缓存与限流

- **`persona_cache`**：以 `平台_歌单ID` 为键做缓存。命中缓存直接返回，**不消耗任何 AI Token**。
    
- **`user_limits`**：基于 `OPENID` 限制每日 3 次。但**命中缓存不扣次数**，兼顾了防刷与用户体验。
    

##  目录结构

text

MusicPersona
├── cloudfunctions/          # 云函数目录
│   ├── analyzePersona/      # 核心 AI 分析云函数 (调用大模型)
│   └── parsePlaylist/       # 歌单解析云函数 (适配多平台)
│       └── adapters/        # 各平台解析适配器 (Base/QQ/Kugou等)
├── miniprogram/             # 小程序前端源码
│   ├── pages/               # 页面 (index/loading/result)
│   ├── utils/               # 工具类 (request 封装)
│   ├── app.js               # 全局逻辑
│   └── app.json             # 页面路由配置
├── .gitignore               # Git 忽略文件
└── README.md                # 项目说明文档

##  本地运行指南

1. 克隆本项目到本地，使用 **微信开发者工具** 导入。
    
2. 在微信开发者工具中开通 **云开发** 环境。
    
3. 在云开发控制台创建两个集合：`persona_cache` 和 `user_limits`。
    
4. 在 `cloudfunctions/analyzePersona` 中配置环境变量：`SILICONFLOW_API_KEY`（填入你的硅基流动 API Key）。
    
5. 右键上传并部署 `cloudfunctions` 目录下的两个云函数（云端安装依赖）。
    
6. 编译运行。
    

##  License

本项目基于 MIT License 开源，仅供学习交流使用。**请勿将本项目直接用于商业盈利或贩卖，小程序归主体人所有。**