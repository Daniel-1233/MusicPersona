const adapters = require('./adapters');

// 这里放了网易云、QQ、酷我的真实测试链接
const testUrls = {
  netease: 'https://music.163.com/playlist?id=3778678', // 网易云热歌榜
  qq: 'https://y.qq.com/n/ryqq/playlist/7260055256', // QQ音乐公开歌单
  kuwo: 'https://www.kuwo.cn/playlist_detail/2863015135' // 酷我音乐公开歌单
};

async function testAll() {
  for (const platform in testUrls) {
    console.log(`\n=========================================`);
    console.log(`🚀 开始测试: ${platform}`);
    
    if (!adapters[platform]) {
      console.log(`⚠️ 跳过：没有找到 ${platform} 的 adapter`);
      continue;
    }

    try {
      const startTime = Date.now();
      const result = await adapters[platform].parse(testUrls[platform]);
      const cost = Date.now() - startTime;

      console.log(`✅ 解析成功 (耗时 ${cost}ms)`);
      console.log(`📋 歌单名: ${result.title}`);
      console.log(`🎵 歌曲数: ${result.songs.length}`);
      console.log(`前两首:`, result.songs.slice(0, 2));
    } catch (error) {
      console.log(`❌ 解析失败`);
      console.log(`错误信息: ${error.message}`);
      if (error.cause) console.log(`底层原因: ${error.cause.message || error.cause}`);
    }
  }
}

console.log('开始多平台测试...');
testAll();