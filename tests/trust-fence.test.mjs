import test from 'node:test'
import assert from 'node:assert/strict'
import { createTrustFence } from '../lib/trust-fence.js'

function res() {
  return {
    statusCode: 200,
    body: '',
    writeHead(code) { this.statusCode = code },
    end(body) { this.body = body ?? '' },
  }
}

function ctxWith(connection) {
  return {
    get: (name) => (name === 'connection' ? connection : undefined),
    logger: { warn() {} },
  }
}

const req = (host) => ({ headers: { host }, socket: {} })

test('回环 Host 视为可信，未认证返回 401', () => {
  const fence = createTrustFence(ctxWith({ isTrusted: () => false, requestRejection: () => 401 }))
  const r = res()
  assert.equal(fence(req('127.0.0.1:3080'), r), true)
  assert.equal(r.statusCode, 401)
})

test('回环 Host + 已认证通过', () => {
  const fence = createTrustFence(ctxWith({ isTrusted: () => false, requestRejection: () => undefined }))
  const r = res()
  assert.equal(fence(req('localhost:3080'), r), false)
  assert.equal(r.statusCode, 200)
})

test('非回环且宿主不信任 → 403', () => {
  const fence = createTrustFence(ctxWith({ isTrusted: () => false, requestRejection: () => undefined }))
  const r = res()
  assert.equal(fence(req('192.168.0.101:3080'), r), true)
  assert.equal(r.statusCode, 403)
})

test('非回环但宿主信任，仍要过登录态', () => {
  const fence = createTrustFence(ctxWith({ isTrusted: () => true, requestRejection: () => 401 }))
  const r = res()
  assert.equal(fence(req('192.168.0.101:3080'), r), true)
  assert.equal(r.statusCode, 401)
})

test('IPv6 回环 Host 也放行', () => {
  const fence = createTrustFence(ctxWith({ isTrusted: () => false, requestRejection: () => undefined }))
  assert.equal(fence(req('[::1]:3080'), res()), false)
})

test('connection 服务缺失 → fail-closed 503', () => {
  const fence = createTrustFence(ctxWith(undefined))
  const r = res()
  assert.equal(fence(req('127.0.0.1:3080'), r), true)
  assert.equal(r.statusCode, 503)
})

test('requestRejection 抛错 → fail-closed 503', () => {
  const fence = createTrustFence(ctxWith({
    isTrusted: () => true,
    requestRejection: () => { throw new Error('boom') },
  }))
  const r = res()
  assert.equal(fence(req('192.168.0.101:3080'), r), true)
  assert.equal(r.statusCode, 503)
})
