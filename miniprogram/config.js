// 云开发环境 ID。留空时使用当前小程序绑定的默认环境。
// 注意：任何第三方 API Key 都不要放在这里，密钥只允许存放在云函数环境变量中。
const CLOUD_ENV = 'musicpersona-d2g643mg6fc83686d'

// 云存储 FileID 前缀：取任一文件 FileID 中 cloud:// 与第一个 / 之间的部分。
// 真实 FileID 形如 cloud://musicpersona-xxx.6d75-musicpersona-xxx-1522649215/enfj.png
const CLOUD_FILE_PREFIX =
  'musicpersona-d2g643mg6fc83686d.6d75-musicpersona-d2g643mg6fc83686d-1522649215'

module.exports = {
  CLOUD_ENV,
  CLOUD_FILE_PREFIX
}
