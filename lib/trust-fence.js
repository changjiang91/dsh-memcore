/**
 * 面板 HTTP 接口的信任栅栏
 * ============================================================================
 * 背景：DSH 的 Web 端口一旦能被本机以外访问，任何能连上端口的人，以及浏览器里
 * 任意网页发起的跨站请求，都能直接调用 /api/memory-core/* 改记忆、读数据。
 * 插件的 webServer.register 只负责路由，不做鉴权。
 *
 * 做法：每个请求先过宿主 DSH 的 connection.requestRejection
 *   - 回环/Bind 地址/trustedHosts 之外的 Host、Origin 一律 403；
 *   - 没有有效登录态的 Peer 一律 401；
 *   - connection 服务缺失或异常时 fail-closed（拒绝），绝不 fail-open。
 * ============================================================================
 */

/**
 * @param {any} ctx 已注入 webServer + connection 的上下文
 * @param {{ reply: (res: any, code: number, obj: any) => void, tag?: string }} opts
 * @returns {(req: any, res: any) => boolean} 返回 true 表示已被拦下（调用方直接 return）
 */
export function createTrustFence(ctx, { reply, tag = 'memory-core' } = {}) {
  const send = reply ?? ((res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  })
  let warned = false

  const connectionOf = () => {
    try {
      return ctx?.get?.('connection') ?? ctx?.connection
    } catch {
      return undefined
    }
  }

  /** 回环快速通道：Host 是 127.0.0.1 / localhost / [::1] 时直接算可信。 */
  function isLoopbackReq(req) {
    const host = String(req?.headers?.host ?? '').toLowerCase()
    const h = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1'
  }

  /** 非回环交给宿主判断（DSH 允许绑定局域网地址部署，合法浏览器访问时 Host 必然非回环）。 */
  function isTrustedReq(req) {
    if (isLoopbackReq(req)) return true
    const conn = connectionOf()
    if (conn && typeof conn.isTrusted === 'function') {
      try {
        return conn.isTrusted(req) === true
      } catch {
        return false
      }
    }
    return false
  }

  return function rejected(req, res) {
    if (!isTrustedReq(req)) {
      send(res, 403, { error: 'untrusted origin' })
      return true
    }
    const conn = connectionOf()
    if (!conn || typeof conn.requestRejection !== 'function') {
      if (!warned) {
        warned = true
        ctx?.logger?.warn?.(`[${tag}] connection 服务不可用：面板接口按 fail-closed 拒绝访问`)
      }
      send(res, 503, { error: 'trust fence unavailable' })
      return true
    }
    try {
      const code = conn.requestRejection(req)
      if (code === undefined || code === null || code === false) return false
      res.writeHead(typeof code === 'number' ? code : 403)
      res.end()
      return true
    } catch (error) {
      if (!warned) {
        warned = true
        ctx?.logger?.warn?.(`[${tag}] 信任栅栏异常：${error?.message ?? error}`)
      }
      send(res, 503, { error: 'trust fence error' })
      return true
    }
  }
}
