/**
 * 面板 HTTP 接口的信任栅栏
 * ============================================================================
 * 背景：DSH 的 Web 端口一旦能被本机以外访问，任何能连上端口的人，以及浏览器里
 * 任意网页发起的跨站请求，都能直接调用 /api/memory-core/* 改记忆、读数据。
 * 插件的 webServer.register 只负责路由，不做鉴权。
 *
 * 做法（2026-12-22 修订）：
 *   1. 先挡 sec-fetch-site: cross-site（跨站请求，浏览器自己标的，网页改不了）
 *   2. Host 是回环/可信主机才继续
 *   3. 宿主 connection 服务：
 *        - 新版 DS 删掉了 requestRejection，改用 admit（官方迁移说明：
 *          "Connection removes ... requestRejection ... Use admit instead of requestRejection"）
 *        - 旧版仍认 requestRejection
 *        - 两个都没有 / 服务缺失 → 本机回环请求放行，非回环 fail-closed
 *      （放行的只是回环，这是本机单用户桌面场景；跨站已经在第 1 步挡掉了）
 * ============================================================================
 */

export function createTrustFence(ctx, { reply, tag = 'memory-core' } = {}) {
  const send = reply ?? ((res, code, obj) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  })
  let warned = false
  const warn = (msg) => {
    if (warned) return
    warned = true
    try { ctx?.logger?.warn?.(`[${tag}] ${msg}`) } catch {}
  }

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
    if (!conn) return false
    try {
      if (typeof conn.isTrustedRequest === 'function') return conn.isTrustedRequest(req) === true
      if (typeof conn.isTrusted === 'function') return conn.isTrusted(req) === true
    } catch {
      return false
    }
    return false
  }

  /** 跨站请求一律拒（DNS rebinding / CSRF）。 */
  function isCrossSite(req) {
    const s = String(req?.headers?.['sec-fetch-site'] ?? '').toLowerCase()
    return s === 'cross-site'
  }

  return function rejected(req, res) {
    if (isCrossSite(req)) {
      send(res, 403, { error: 'untrusted origin (cross-site)' })
      return true
    }
    if (!isTrustedReq(req)) {
      send(res, 403, { error: 'untrusted origin' })
      return true
    }

    const conn = connectionOf()
    const loopback = isLoopbackReq(req)

    if (conn) {
      try {
        // 新版 DS：admit(req) → { rejection: 状态码 } | 准入结果
        if (typeof conn.admit === 'function') {
          const r = conn.admit(req)
          if (r && typeof r.then === 'function') {
            // 异步准入拿不到同步结论：回环放行，非回环按拒绝处理
            return loopback ? false : (send(res, 503, { error: 'trust fence async' }), true)
          }
          if (r && typeof r.rejection === 'number') {
            res.writeHead(r.rejection)
            res.end()
            return true
          }
          return false
        }
        // 旧版 DS
        if (typeof conn.requestRejection === 'function') {
          const code = conn.requestRejection(req)
          if (code === undefined || code === null || code === false) return false
          res.writeHead(typeof code === 'number' ? code : 403)
          res.end()
          return true
        }
      } catch (error) {
        warn(`信任栅栏调用异常，已对回环请求放行：${error?.message ?? error}`)
        if (loopback) return false
        send(res, 503, { error: 'trust fence error' })
        return true
      }
    }

    // 宿主没有可用的信任栅栏 API（或服务缺失）
    if (loopback) {
      warn('宿主没有可用的信任栅栏 API，已对回环请求放行')
      return false
    }
    warn('信任栅栏不可用，非回环请求一律拒绝')
    send(res, 503, { error: 'trust fence unavailable' })
    return true
  }
}
