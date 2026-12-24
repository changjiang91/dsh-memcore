/**
 * dsh-memcore 浏览器半（零构建的 __ModuleLoader__ bundle）。
 *
 * 在「设置 → 记忆内核」注册一个区块，含五个页签：
 *   概览 / 事实 / 关系图 / 梗词典 / 设置
 *
 * 数据全部走同源 HTTP（/api/memory-core/*），不碰 RPC；宿主插件挂了也只会
 * 看到一个红字提示，不会把整个设置面板带崩。
 */
window.__ModuleLoader__.load({
  id: 'dsh-memcore',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var React = require('react')
    var h = React.createElement
    var Component = React.Component
    var useEffect = React.useEffect
    var useState = React.useState
    var useCallback = React.useCallback

    var API = '/api/memory-core'

    function readJson(res) {
      return res.text().then(function (text) {
        var data = null
        try {
          data = text === '' ? null : JSON.parse(text)
        } catch (e) {
          data = null
        }
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status)
        return data
      })
    }
    function apiGet(path) {
      return fetch(API + path, { cache: 'no-store' }).then(readJson)
    }
    function apiPost(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson)
    }

    var CSS = [
      '.mc-root{display:flex;flex-direction:column;gap:12px;padding:4px 2px 24px;font-size:13px;min-width:0}',
      '.mc-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid rgba(127,127,127,.22);padding-bottom:8px}',
      '.mc-tab{padding:6px 12px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;font:inherit;cursor:pointer}',
      '.mc-tab:hover{background:rgba(127,127,127,.12)}',
      '.mc-tab.on{border-color:rgba(120,170,255,.75);background:rgba(120,170,255,.16)}',
      '.mc-hint{opacity:.62;font-size:12px;line-height:1.6;white-space:pre-wrap}',
      '.mc-card{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px}',
      '.mc-row{display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border-bottom:1px solid rgba(127,127,127,.14)}',
      '.mc-row:last-child{border-bottom:none}',
      '.mc-list{display:flex;flex-direction:column;border:1px solid rgba(127,127,127,.22);border-radius:10px;max-height:46vh;overflow-y:auto}',
      '.mc-input,.mc-area{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit;outline:none}',
      // 2026-12-22 修：.mc-input 本体是 background:transparent，用在 <select> 上时
      //   原生下拉弹层会跟着透明，选项只有鼠标悬停那一行才有底色才看得见。
      //   这里只给 select 补不透明底色，input/textarea 外观不变。
      'select.mc-input{background-color:#f4f4f5;color:#17181a}',
      'select.mc-input option{background-color:#fff;color:#17181a}',
      '.mc-area{min-height:64px;resize:vertical}',
      '.mc-btn{padding:6px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.34);background:transparent;color:inherit;font:inherit;cursor:pointer}',
      '.mc-btn:hover{background:rgba(127,127,127,.12)}',
      '.mc-btn.primary{border-color:rgba(120,170,255,.75);background:rgba(120,170,255,.16)}',
      '.mc-btn.danger{border-color:rgba(255,110,110,.5);color:rgba(255,130,130,.95)}',
      '.mc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px}',
      '.mc-kpi{border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:10px}',
      '.mc-kpi b{display:block;font-size:20px;margin-top:2px}',
      '.mc-tag{display:inline-block;padding:1px 6px;margin:0 4px 4px 0;border-radius:6px;background:rgba(127,127,127,.16);font-size:11px}',
      '.mc-err{color:rgba(255,120,120,.95);white-space:pre-wrap}',
      '.mc-svg{width:100%;height:420px;border:1px solid rgba(127,127,127,.22);border-radius:10px;background:rgba(127,127,127,.06)}',
      '.mc-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px}',
      '.mc-field{display:flex;flex-direction:column;gap:4px}',
      '.mc-field label{opacity:.75;font-size:12px}',
      '.mc-mood-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}',
      '.mc-mood-big{font-size:22px;font-weight:600;letter-spacing:1px}',
      '.mc-bar{position:relative;height:8px;border-radius:5px;background:rgba(127,127,127,.18);overflow:hidden}',
      '.mc-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:5px;background:linear-gradient(90deg,rgba(90,160,255,.9),rgba(143,123,255,.9))}',
      '.mc-dims{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px 18px}',
      '.mc-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}',
      '.mc-pill:hover{background:rgba(127,127,127,.12)}',
      '.mc-pill.on{border-color:rgba(120,170,255,.75);background:rgba(120,170,255,.16)}',
    ].join('\n')

    function Chip(props) {
      return h('span', { className: 'mc-tag' }, props.text)
    }

    // ------------------------------------------------------------ 概览
    function Overview() {
      var s = useState({ data: null, error: '' })
      var st = s[0]
      var set = s[1]
      useEffect(function () {
        apiGet('/state')
          .then(function (d) {
            set({ data: d, error: '' })
          })
          .catch(function (e) {
            set({ data: null, error: String(e.message || e) })
          })
      }, [])
      if (st.error) return h('div', { className: 'mc-err' }, '读不到状态：' + st.error)
      if (!st.data) return h('div', { className: 'mc-hint' }, '加载中…')
      var data = st.data
      var st2 = data.stats || {}
      var pack = function () {
        apiPost('/consolidate', {})
          .then(function (d) {
            set(Object.assign({}, st, { msg: d.text || '整理完成' }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { msg: '整理失败：' + String(e.message || e) }))
          })
      }
      var sync = function () {
        apiPost('/sync', {})
          .then(function (d) {
            set(Object.assign({}, st, { msg: d.text || '汇入完成' }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { msg: '汇入失败：' + String(e.message || e) }))
          })
      }
      var dump = function () {
        apiGet('/export')
          .then(function (d) {
            var blob = new Blob([d.markdown || ''], { type: 'text/markdown;charset=utf-8' })
            var a = document.createElement('a')
            a.href = URL.createObjectURL(blob)
            a.download = 'memory-export.md'
            a.click()
            URL.revokeObjectURL(a.href)
          })
          .catch(function (e) {
            alert('导出失败：' + String(e.message || e))
          })
      }
      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-grid' },
          h('div', { className: 'mc-kpi' }, '事实', h('b', null, String(st2.facts || 0))),
          h('div', { className: 'mc-kpi' }, '日记', h('b', null, String(st2.diary || 0))),
          h('div', { className: 'mc-kpi' }, '人格', h('b', null, String(st2.persona || 0))),
          h('div', { className: 'mc-kpi' }, '梗词典', h('b', null, String((data.memes && data.memes.count) || 0))),
        ),
        h('div', { className: 'mc-card' }, h('div', { className: 'mc-hint' }, data.insights || '')),
        h('div', { className: 'mc-card' }, h('b', null, '体检'), h('div', { className: 'mc-hint' }, data.checkup || '')),
        data.logs && data.logs.length
          ? h('div', { className: 'mc-card' }, h('b', null, '最近任务'), h('div', { className: 'mc-hint' }, data.logs.join('\n')))
          : null,
        h(
          'div',
          { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', { className: 'mc-btn primary', onClick: dump }, '导出 Markdown'),
          h('button', { className: 'mc-btn', onClick: pack }, '整理记忆'),
          h('button', { className: 'mc-btn', onClick: sync }, '汇入外部 md'),
          h('span', { className: 'mc-hint' }, '整理 = 重新生成 memory.md 并报统计；汇入 = 把 soul-md / .memory / 鲸日记新写的收进库'),
        ),
        st.msg ? h('div', { className: 'mc-card' }, h('div', { className: 'mc-hint' }, st.msg)) : null,
        h('div', { className: 'mc-hint' }, '库文件：' + ((data.settings && data.settings.dataDir) || '')),
      )
    }

    // ------------------------------------------------------------ 日记
    function Diary() {
      var s = useState({ rows: [], error: '', busy: false })
      var st = s[0]
      var set = s[1]
      var load = function () {
        set(Object.assign({}, st, { busy: true }))
        apiGet('/diary?limit=100')
          .then(function (d) {
            set({ rows: d.rows || [], error: '', busy: false })
          })
          .catch(function (e) {
            set({ rows: [], error: String(e.message || e), busy: false })
          })
      }
      useEffect(load, [])
      if (st.error) return h('div', { className: 'mc-err' }, '读不到日记：' + st.error)
      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { style: { display: 'flex', gap: 10, alignItems: 'center' } },
          h('button', { className: 'mc-btn', onClick: load, disabled: st.busy }, st.busy ? '刷新中…' : '刷新'),
          h('span', { className: 'mc-hint' }, '共 ' + st.rows.length + ' 条（按时间倒序）'),
        ),
        st.rows.length === 0
          ? h('div', { className: 'mc-hint' }, '还没有日记。半夜到点会提醒模型自己写，也可以让它直接调 memory_diary。')
          : st.rows.map(function (r, i) {
              return h(
                'div',
                { className: 'mc-card', key: i },
                h('div', { className: 'mc-hint' }, (r.day || '') + '  ' + (r.tags || '')),
                h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 6 } }, r.text),
              )
            }),
      )
    }

    // ------------------------------------------------------------ 人格
    // 这里的写操作直接落到 persona 表：buildPersona 注入的就是这张表，
    // 保存后下一条消息就会按新人设说话，不需要重启。
    function Persona() {
      var s = useState({ rows: [], error: '', msg: '', busy: '' })
      var st = s[0]
      var set = s[1]
      var nw = useState({ key: '', value: '' })
      var add = nw[0]
      var setAdd = nw[1]

      var load = function () {
        apiGet('/persona?limit=50')
          .then(function (d) {
            set(Object.assign({}, st, { rows: d.rows || [], error: '', busy: '' }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { error: String(e.message || e), busy: '' }))
          })
      }

      useEffect(function () {
        load()
      }, [])

      var edit = function (key, value) {
        set(
          Object.assign({}, st, {
            rows: (st.rows || []).map(function (r) {
              return r.key === key ? Object.assign({}, r, { value: value }) : r
            }),
            msg: '',
          }),
        )
      }

      var save = function (row) {
        set(Object.assign({}, st, { busy: row.key, msg: '' }))
        apiPost('/persona', { key: row.key, action: 'set', value: row.value })
          .then(function (d) {
            set(Object.assign({}, st, { busy: '', msg: '已写入「' + row.key + '」' + (d.chars ? '（' + d.chars + ' 字）' : '') + '，下一条消息就按它说话' }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { busy: '', error: String(e.message || e) }))
          })
      }

      var remove = function (row) {
        set(Object.assign({}, st, { busy: row.key, msg: '' }))
        apiPost('/persona', { key: row.key, action: 'delete' })
          .then(function () {
            load()
          })
          .catch(function (e) {
            set(Object.assign({}, st, { busy: '', error: String(e.message || e) }))
          })
      }

      var create = function () {
        if (!add.key.trim() || !add.value.trim()) return
        apiPost('/persona', { key: add.key.trim(), action: 'set', value: add.value })
          .then(function () {
            setAdd({ key: '', value: '' })
            load()
          })
          .catch(function (e) {
            set(Object.assign({}, st, { error: String(e.message || e) }))
          })
      }

      var rows = st.rows || []
      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-hint' },
          '这里就是大肥鱼的人设本体：保存后写进记忆库，下一次组装提示词时生效，不用重启。',
          '注入规则：key 以 soul: 开头的当整张人设卡（取最新一张），其余按「key：内容」列表附在人设后面。',
        ),
        st.error ? h('div', { className: 'mc-err' }, st.error) : null,
        st.msg ? h('div', { className: 'mc-hint', style: { color: '#0a7' } }, st.msg) : null,
        rows.map(function (r, i) {
          return h(
            'div',
            { className: 'mc-card', key: r.key || i },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } }, h('b', null, r.key)),
            h('textarea', {
              className: 'mc-input',
              style: { width: '100%', minHeight: 120, marginTop: 6, fontFamily: 'inherit' },
              value: r.value || '',
              onChange: function (e) {
                edit(r.key, e.target.value)
              },
            }),
            h(
              'div',
              { style: { marginTop: 6, display: 'flex', gap: 8 } },
              h('button', { className: 'mc-btn', onClick: function () { save(r) } }, st.busy === r.key ? '存着…' : '保存'),
              h('button', { className: 'mc-btn danger', onClick: function () { remove(r) } }, '删掉'),
            ),
          )
        }),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '新增一条'),
          h('input', {
            className: 'mc-input',
            style: { width: '100%', marginTop: 6 },
            placeholder: 'key，例如 soul:大肥鱼 / owner / style',
            value: add.key,
            onChange: function (e) {
              setAdd({ key: e.target.value, value: add.value })
            },
          }),
          h('textarea', {
            className: 'mc-input',
            style: { width: '100%', minHeight: 100, marginTop: 6, fontFamily: 'inherit' },
            placeholder: '内容',
            value: add.value,
            onChange: function (e) {
              setAdd({ key: add.key, value: e.target.value })
            },
          }),
          h(
            'div',
            { style: { marginTop: 6 } },
            h('button', { className: 'mc-btn', onClick: create }, '写入'),
          ),
        ),
      )
    }

    // ------------------------------------------------------------ 事实
    function Facts() {
      var s = useState({ q: '', rows: [], error: '', busy: false })
      var st = s[0]
      var set = s[1]
      var add = useState({ text: '', kind: 'fact', tags: '', importance: '0.6' })
      var a = add[0]
      var setA = add[1]

      var load = useCallback(function (q) {
        set(Object.assign({}, st, { busy: true }))
        apiGet('/facts?limit=60&q=' + encodeURIComponent(q || ''))
          .then(function (d) {
            set({ q: q, rows: d.rows || [], error: '', busy: false })
          })
          .catch(function (e) {
            set({ q: q, rows: [], error: String(e.message || e), busy: false })
          })
      }, [st])

      useEffect(function () {
        load('')
      }, [])

      var remember = function () {
        if (!a.text.trim()) return
        apiPost('/remember', {
          text: a.text,
          kind: a.kind,
          tags: a.tags,
          importance: Number(a.importance) || 0.6,
        })
          .then(function () {
            setA({ text: '', kind: a.kind, tags: '', importance: a.importance })
            load(st.q)
          })
          .catch(function (e) {
            set(Object.assign({}, st, { error: String(e.message || e) }))
          })
      }

      var forget = function (id) {
        apiPost('/forget', { id: id })
          .then(function () {
            load(st.q)
          })
          .catch(function (e) {
            set(Object.assign({}, st, { error: String(e.message || e) }))
          })
      }

      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-fields' },
          h('input', {
            className: 'mc-input',
            placeholder: '搜关键词（空着就是最近 60 条）',
            value: st.q,
            onChange: function (e) {
              set(Object.assign({}, st, { q: e.target.value }))
            },
            onKeyDown: function (e) {
              if (e.key === 'Enter') load(st.q)
            },
          }),
          h('button', { className: 'mc-btn', onClick: function () { load(st.q) } }, st.busy ? '查着…' : '搜索'),
        ),
        st.error ? h('div', { className: 'mc-err' }, st.error) : null,
        h(
          'div',
          { className: 'mc-list' },
          (st.rows || []).map(function (r) {
            return h(
              'div',
              { className: 'mc-row', key: r.id },
              h(
                'div',
                { style: { flex: '1 1 auto', minWidth: 0 } },
                h('div', { className: 'mc-hint' }, r.day + ' · ' + r.kind + ' · 重要度 ' + Number(r.importance).toFixed(2) + (r.used ? ' · 命中 ' + r.used : '')),
                h('div', { style: { wordBreak: 'break-word' } }, r.text),
                (r.tags || r.subject)
                  ? h('div', { style: { marginTop: 4 } }, (r.tags || '').split(/[,，]/).filter(Boolean).map(function (t, i) { return h(Chip, { key: i, text: t }) }))
                  : null,
              ),
              h('button', { className: 'mc-btn danger', onClick: function () { forget(r.id) } }, '删'),
            )
          }),
        ),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '手动记一条'),
          h('textarea', {
            className: 'mc-area',
            placeholder: '一句话说清要记的事，别带“用户说”这类前缀',
            value: a.text,
            onChange: function (e) {
              setA(Object.assign({}, a, { text: e.target.value }))
            },
          }),
          h(
            'div',
            { className: 'mc-fields' },
            h('select', {
              className: 'mc-input',
              value: a.kind,
              onChange: function (e) {
                setA(Object.assign({}, a, { kind: e.target.value }))
              },
            }, ['fact', 'pref', 'rule', 'event', 'insight'].map(function (k) { return h('option', { key: k, value: k }, k) })),
            h('input', {
              className: 'mc-input',
              placeholder: '标签，逗号分隔',
              value: a.tags,
              onChange: function (e) {
                setA(Object.assign({}, a, { tags: e.target.value }))
              },
            }),
            h('input', {
              className: 'mc-input',
              placeholder: '重要度 0~1',
              value: a.importance,
              onChange: function (e) {
                setA(Object.assign({}, a, { importance: e.target.value }))
              },
            }),
          ),
          h('button', { className: 'mc-btn primary', onClick: remember }, '记住'),
        ),
      )
    }

    // ------------------------------------------------------------ 心情（只读 dsh-dfy-mood 的数据）
    var MOOD_DIMS = [
      { k: 'valence', label: '愉悦' },
      { k: 'arousal', label: '活跃' },
      { k: 'energy', label: '精力' },
      { k: 'intimacy', label: '亲密' },
      { k: 'jealousy', label: '嫉妒' },
    ]

    function agoText(ts) {
      if (!ts) return '没有记录'
      var diff = Date.now() - Number(ts) * 1000
      if (!isFinite(diff) || diff < 0) return '刚刚'
      if (diff < 60000) return '刚刚'
      var m = Math.floor(diff / 60000)
      if (m < 60) return m + ' 分钟前'
      var hr = Math.floor(m / 60)
      if (hr < 24) return hr + ' 小时前'
      return Math.floor(hr / 24) + ' 天前'
    }

    function Mood() {
      var s = useState({ data: null, error: '', pick: '' })
      var st = s[0]
      var set = s[1]
      useEffect(function () {
        apiGet('/mood')
          .then(function (d) {
            set({ data: d, error: '', pick: '' })
          })
          .catch(function (e) {
            set({ data: null, error: String(e.message || e), pick: '' })
          })
      }, [])
      if (st.error) return h('div', { className: 'mc-err' }, '读不到心情数据：' + st.error)
      if (!st.data) return h('div', { className: 'mc-hint' }, '加载中…')
      var d = st.data
      if (d.ok === false) {
        return h(
          'div',
          { className: 'mc-card' },
          h('div', null, d.reason || '还没有心情数据'),
          h('div', { className: 'mc-hint' }, '情绪插件收到第一条 QQ 消息后，这里就会出现数值。'),
        )
      }
      var list = d.sessions || []
      if (!list.length) return h('div', { className: 'mc-hint' }, '心情记录是空的。')

      function pickOf(key) {
        set({ data: d, error: '', pick: key })
      }
      var cur = list.filter(function (x) { return x.key === (st.pick || (d.owner ? 'qq:' + d.owner : '')) })[0] || list[0]
      var dims = MOOD_DIMS.map(function (dim) {
        var v = Math.max(0, Math.min(100, Number(cur[dim.k]) || 0))
        return h(
          'div',
          { key: dim.k, style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px' } },
            h('span', null, dim.label),
            h('span', { style: { opacity: 0.7 } }, v.toFixed(1)),
          ),
          h('div', { className: 'mc-bar' }, h('i', { style: { width: v + '%' } })),
        )
      })

      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-card' },
          h(
            'div',
            { className: 'mc-mood-head' },
            h('div', { className: 'mc-mood-big' }, cur.label || '未知'),
            h('div', { className: 'mc-hint' }, 'QQ ' + cur.qq + ' · 最后更新 ' + agoText(cur.updated_at)),
          ),
          cur.last_reason
            ? h('div', { className: 'mc-hint' }, '原因：' + cur.last_reason + (cur.last_kind ? '（' + cur.last_kind + '）' : ''))
            : null,
          h('div', { className: 'mc-dims' }, dims),
        ),
        h('div', { className: 'mc-hint' }, '换个会话看：'),
        h(
          'div',
          { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          [cur].concat(list.filter(function (x) { return x.key !== cur.key })).slice(0, 24).map(function (x) {
            return h(
              'button',
              {
                key: x.key,
                className: 'mc-pill' + (x.key === cur.key ? ' on' : ''),
                onClick: function () { pickOf(x.key) },
              },
              (x.qq || x.key) +
                (d.owner && x.qq === d.owner ? '（主人）' : '') +
                (x.label ? ' · ' + x.label : ''),
            )
          }),
        ),
        h(
          'div',
          { className: 'mc-hint' },
          '共 ' + list.length + ' 个会话有记录，数据保存于 ' + agoText(d.saved_at) + '。\n' +
            '这条心情只由 QQ 通道的消息驱动：在网页/豆包这边聊天不会让它变化。',
        ),
      )
    }

    // ------------------------------------------------------------ 关系图
    function Graph() {
      var state = useState({ data: null, error: '' })
      var st = state[0]
      var set = state[1]
      useEffect(function () {
        apiGet('/graph')
          .then(function (d) {
            set({ data: d, error: '' })
          })
          .catch(function (e) {
            set({ data: null, error: String(e.message || e) })
          })
      }, [])
      if (st.error) return h('div', { className: 'mc-err' }, '读不到关系图：' + st.error)
      if (!st.data) return h('div', { className: 'mc-hint' }, '加载中…')
      var data = st.data
      var subs = (data.nodes || []).filter(function (n) { return n.type === 'subject' }).slice(0, 12)
      var tags = (data.nodes || []).filter(function (n) { return n.type === 'tag' }).slice(0, 40)
      var pos = {}
      subs.forEach(function (n, i) {
        var ang = (i / Math.max(1, subs.length)) * Math.PI * 2
        pos[n.id] = { x: 400 + Math.cos(ang) * 120, y: 280 + Math.sin(ang) * 110, r: 13 }
      })
      if (subs.length === 1) pos[subs[0].id] = { x: 400, y: 280, r: 13 }
      tags.forEach(function (n, i) {
        var ang = (i / Math.max(1, tags.length)) * Math.PI * 2
        pos[n.id] = { x: 400 + Math.cos(ang) * 260, y: 280 + Math.sin(ang) * 200, r: 6 }
      })
      return h(
        'div',
        { className: 'mc-root' },
        h('div', { className: 'mc-hint' }, '蓝点=主体，灰点=标签，线越粗=一起出现的次数越多。共 ' + (data.facts || 0) + ' 条事实。'),
        h(
          'svg',
          { className: 'mc-svg', viewBox: '0 0 800 560', preserveAspectRatio: 'xMidYMid meet' },
          (data.edges || []).map(function (e, i) {
            var a = pos[e.a]
            var b = pos[e.b]
            if (!a || !b) return null
            return h('line', {
              key: 'e' + i,
              x1: a.x,
              y1: a.y,
              x2: b.x,
              y2: b.y,
              stroke: 'rgba(90,170,120,.8)',
              strokeOpacity: Math.min(1, 0.2 + e.weight / 20),
              strokeWidth: Math.min(4, 1 + e.weight / 8),
            })
          }),
          Object.keys(pos).map(function (k) {
            var p = pos[k]
            var isSub = k.indexOf('sub:') === 0
            return h(
              'g',
              { key: k },
              h('circle', { cx: p.x, cy: p.y, r: p.r, fill: isSub ? '#2b6cb0' : '#9aa5b1' }),
              h(
                'text',
                {
                  x: p.x,
                  y: p.y - p.r - 4,
                  textAnchor: 'middle',
                  fontSize: isSub ? 12 : 10,
                  fill: 'currentColor',
                },
                k.replace(/^(sub|tag):/, ''),
              ),
            )
          }),
        ),
      )
    }

    // ------------------------------------------------------------ 梗词典
    function Memes() {
      var s = useState({ q: '', rows: [], count: 0, error: '', busy: false, notes: {}, fb: [], msg: '', site: null, contact: '', siteMsg: '', syncMsg: '', edit: null })
      var st = s[0]
      var set = s[1]
      var loadFb = function (patch) {
        apiGet('/memes/feedback')
          .then(function (d) {
            set(Object.assign({}, patch || st, { fb: d.rows || [] }))
          })
          .catch(function () {
            /* 反馈读不到不影响主流程 */
          })
      }
      useEffect(function () {
        apiGet('/memes')
          .then(function (d) {
            set(Object.assign({}, st, { count: d.count || 0 }))
          })
          .catch(function () {})
        loadFb(st)
        apiGet('/memes/site')
          .then(function (d) {
            set(Object.assign({}, st, { site: d, contact: d.contact || '' }))
          })
          .catch(function () {})
      }, [])
      var search = function (q) {
        set(Object.assign({}, st, { busy: true }))
        apiGet('/memes?q=' + encodeURIComponent(q || ''))
          .then(function (d) {
            set(Object.assign({}, st, { q: q, rows: d.rows || [], count: d.count || st.count, error: '', busy: false }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { q: q, rows: [], error: String(e.message || e), busy: false }))
          })
      }
      var vote = function (title, verdict) {
        var note = (st.notes && st.notes[title]) || ''
        apiPost('/memes/feedback', { title: title, verdict: verdict, note: note })
          .then(function () {
            var next = Object.assign({}, st, { msg: '已记下：' + title + ' → ' + verdict })
            set(next)
            loadFb(next)
          })
          .catch(function (e) {
            set(Object.assign({}, st, { msg: '反馈失败：' + String(e.message || e) }))
          })
      }
      var connectSite = function () {
        set(Object.assign({}, st, { siteMsg: '连接中（站点慢，可能要半分钟）…' }))
        apiPost('/memes/connect', { contact: st.contact || '', nickname: '大肥鱼' })
          .then(function (d) {
            set(Object.assign({}, st, { siteMsg: d.ok ? '连上了，有效期到 ' + (d.expiresAt || '未知') : '没连上：' + (d.error || '未知原因'), site: Object.assign({}, st.site || {}, { connected: Boolean(d.ok), expiresAt: d.expiresAt }) }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { siteMsg: '没连上：' + String(e.message || e) }))
          })
      }
      var syncSite = function () {
        set(Object.assign({}, st, { syncMsg: '开始同步…' }))
        apiPost('/memes/sync', {})
          .then(function (d) {
            set(Object.assign({}, st, { syncMsg: d.ok ? d.text : '没开始：' + (d.error || '未知原因') }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { syncMsg: '没开始：' + String(e.message || e) }))
          })
      }
      var saveEdit = function () {
        if (!st.edit) return
        apiPost('/memes/update', { title: st.edit.title, summary: st.edit.summary, usage: st.edit.usage })
          .then(function (d) {
            if (!d.ok) {
              set(Object.assign({}, st, { msg: '没保存：' + (d.error || '未知原因') }))
              return
            }
            var title = st.edit.title
            set(Object.assign({}, st, { edit: null, msg: '已保存到本地词库：' + title + '（立刻生效，不用等社区审核）' }))
            if (st.q) search(st.q)
          })
          .catch(function (e) {
            set(Object.assign({}, st, { msg: '没保存：' + String(e.message || e) }))
          })
      }
      var editField = function (k) {
        return h('textarea', {
          className: 'mc-input',
          rows: 4,
          style: { width: '100%', marginTop: 4 },
          value: (st.edit && st.edit[k]) || '',
          onChange: function (e) {
            var next = Object.assign({}, st.edit)
            next[k] = e.target.value
            set(Object.assign({}, st, { edit: next }))
          },
        })
      }
      return h(
        'div',
        { className: 'mc-root' },
        h('div', { className: 'mc-hint' }, '词库共 ' + (st.count || '…') + ' 条，输入梗名或关键词搜。'),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '梗维基社区'),
          h('div', { className: 'mc-hint' }, '下载社区最新词库，或把一条纠正提交上去。站点在国内容易慢，单次请求可能二三十秒。'),
          h(
            'div',
            { className: 'mc-fields' },
            h('input', {
              className: 'mc-input',
              placeholder: '联系方式（只用于领凭证，不公开）',
              value: st.contact,
              onChange: function (e) { set(Object.assign({}, st, { contact: e.target.value })) },
            }),
            h('button', { className: 'mc-btn', onClick: connectSite }, (st.site && st.site.connected) ? '重新连接' : '连接梗维基'),
            h('button', { className: 'mc-btn primary', onClick: syncSite }, '同步社区词库'),
          ),
          h('div', { className: 'mc-hint' }, st.site && st.site.connected ? '已连接，凭证到 ' + (st.site.expiresAt || '未知') : '还没连接（提交纠错要用；下载词库不用）'),
          st.siteMsg ? h('div', { className: 'mc-hint' }, st.siteMsg) : null,
          st.syncMsg ? h('div', { className: 'mc-hint' }, st.syncMsg) : null,
        ),
        h(
          'div',
          { className: 'mc-fields' },
          h('input', {
            className: 'mc-input',
            placeholder: '例如：尼罗河二圣 / 抽象',
            value: st.q,
            onChange: function (e) {
              set(Object.assign({}, st, { q: e.target.value }))
            },
            onKeyDown: function (e) {
              if (e.key === 'Enter') search(st.q)
            },
          }),
          h('button', { className: 'mc-btn', onClick: function () { search(st.q) } }, st.busy ? '查着…' : '查'),
        ),
        st.msg ? h('div', { className: 'mc-hint' }, st.msg) : null,
        st.error ? h('div', { className: 'mc-err' }, st.error) : null,
        (st.rows || []).map(function (r, i) {
          return h(
            'div',
            { className: 'mc-card', key: i },
            h('b', null, r.title),
            st.edit && st.edit.title === r.title
              ? h(
                  'div',
                  null,
                  h('div', { className: 'mc-hint' }, '摘要'),
                  editField('summary'),
                  h('div', { className: 'mc-hint' }, '用法 / 怎么接'),
                  editField('usage'),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 8, marginTop: 6 } },
                    h('button', { className: 'mc-btn primary', onClick: saveEdit }, '保存到本地'),
                    h('button', { className: 'mc-btn', onClick: function () { set(Object.assign({}, st, { edit: null })) } }, '取消'),
                  ),
                )
              : h('div', null,
                  h('div', { className: 'mc-hint' }, r.summary || ''),
                  r.usage ? h('div', { style: { whiteSpace: 'pre-wrap', marginTop: 4 } }, r.usage) : null,
                  h('button', {
                    className: 'mc-btn',
                    style: { marginTop: 6 },
                    onClick: function () {
                      set(Object.assign({}, st, { edit: { title: r.title, summary: r.summary || '', usage: r.usage || '' } }))
                    },
                  }, '编辑'),
                ),
            r.tags ? h('div', null, r.tags.split(/[、,，]/).filter(Boolean).map(function (t, j) { return h(Chip, { key: j, text: t }) })) : null,
            h(
              'div',
              { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' } },
              h('input', {
                className: 'mc-input',
                style: { flex: '1 1 180px' },
                placeholder: '补充/修正说明（可空）',
                value: (st.notes && st.notes[r.title]) || '',
                onChange: function (e) {
                  var notes = Object.assign({}, st.notes || {})
                  notes[r.title] = e.target.value
                  set(Object.assign({}, st, { notes: notes }))
                },
              }),
              h('button', { className: 'mc-btn', onClick: function () { vote(r.title, 'good') } }, '这条准'),
              h('button', { className: 'mc-btn danger', onClick: function () { vote(r.title, 'bad') } }, '这条不准'),
              h('button', { className: 'mc-btn primary', onClick: function () { vote(r.title, 'refine') } }, '补充'),
            ),
          )
        }),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '我标过的反馈'),
          (st.fb || []).length === 0
            ? h('div', { className: 'mc-hint' }, '还没有。上面每张卡片下面就能点。')
            : st.fb.map(function (r, i) {
                return h(
                  'div',
                  { key: i, className: 'mc-hint' },
                  new Date(Number(r.ts || 0)).toLocaleString() + '  ' + r.title + ' → ' + r.verdict + (r.note ? '（' + r.note + '）' : ''),
                )
              }),
        ),
      )
    }

    // ------------------------------------------------------------ 设置
    function Settings() {
      var s = useState({ cfg: null, error: '', msg: '', busy: false })
      var st = s[0]
      var set = s[1]
      useEffect(function () {
        apiGet('/config')
          .then(function (d) {
            set(Object.assign({}, st, { cfg: d }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { error: String(e.message || e) }))
          })
      }, [])
      if (st.error) return h('div', { className: 'mc-err' }, '读不到设置：' + st.error)
      if (!st.cfg) return h('div', { className: 'mc-hint' }, '加载中…')

      var patch = function (k, v) {
        var cfg = Object.assign({}, st.cfg)
        cfg[k] = v
        set(Object.assign({}, st, { cfg: cfg, msg: '' }))
      }
      var patchJobs = function (k, v) {
        var cfg = Object.assign({}, st.cfg)
        cfg.jobs = Object.assign({}, cfg.jobs, {})
        cfg.jobs[k] = v
        set(Object.assign({}, st, { cfg: cfg, msg: '' }))
      }
      var runJob = function (job) {
        set(Object.assign({}, st, { jobMsg: '正在跑 ' + job + '…' }))
        apiPost('/jobs', { job: job })
          .then(function (d) {
            var txt = d.marked
              ? '已标记今天的' + (job === 'diary' ? '日记' : '人格蒸馏') + '待办：回到对话里说一句就会有人写'
              : '跑完了：新增 ' + (d.added ?? 0) + ' 条，写了 ' + (d.lines ?? 0) + ' 行'
            set(Object.assign({}, st, { jobMsg: txt }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { jobMsg: '没跑成：' + String(e.message || e) }))
          })
      }
      var save = function () {        set(Object.assign({}, st, { busy: true, msg: '' }))
        apiPost('/config', {
          enabled: st.cfg.enabled,
          injectCore: st.cfg.injectCore,
          injectRecall: st.cfg.injectRecall,
          injectNudge: st.cfg.injectNudge,
          injectTodo: st.cfg.injectTodo,
          injectMemes: st.cfg.injectMemes,
          injectMindGraph: st.cfg.injectMindGraph,
          memesTone: st.cfg.memesTone,
          memesToneDegree: Number(st.cfg.memesToneDegree) || 0,
          memesPick: st.cfg.memesPick === true,
          memesPickEvery: Number(st.cfg.memesPickEvery) || 5,
          memesPickCount: Number(st.cfg.memesPickCount) || 2,
          memesPickMinDegree: Number(st.cfg.memesPickMinDegree) || 0,
          memesPickFallback: st.cfg.memesPickFallback === true,
          memesPickAvoid: Number(st.cfg.memesPickAvoid) || 0,
          recallCueOnly: st.cfg.recallCueOnly,
          autoCapture: st.cfg.autoCapture,
          chatlog: st.cfg.chatlog !== false,
          chatlogMode: st.cfg.chatlogMode || 'all',
          chatlogGroups: Array.isArray(st.cfg.chatlogGroups) ? st.cfg.chatlogGroups : [],
          coreChars: Number(st.cfg.coreChars) || 2200,
          recallChars: Number(st.cfg.recallChars) || 1100,
          importantMin: Number(st.cfg.importantMin) || 0.7,
          jobs: {
            enabled: st.cfg.jobs.enabled,
            diaryAt: st.cfg.jobs.diaryAt,
            distillAt: st.cfg.jobs.distillAt,
            mode: st.cfg.jobs.mode,
          },
        })
          .then(function (d) {
            set(Object.assign({}, st, { cfg: d.settings, busy: false, msg: '已保存，立即生效' }))
          })
          .catch(function (e) {
            set(Object.assign({}, st, { busy: false, msg: '保存失败：' + String(e.message || e) }))
          })
      }
      var toggle = function (k) {
        return h('input', {
          type: 'checkbox',
          checked: Boolean(st.cfg[k]),
          onChange: function (e) {
            patch(k, e.target.checked)
          },
        })
      }
      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '注入开关'),
          h('label', null, toggle('enabled'), ' 总开关'),
          h('label', null, toggle('injectCore'), ' 长期底色（人格 + 重要事实 + 近期 + 日记）'),
          h('label', null, toggle('injectRecall'), ' 按当前消息召回'),
          h('label', null, toggle('recallCueOnly'), ' 只在提到旧事时召回（冷热分区，省预算但可能漏）'),
          h('label', null, toggle('injectNudge'), ' 允许主动提一句'),
          h('label', null, toggle('injectTodo'), ' 到点提醒“今天还没写日记/蒸馏”'),
          h('label', null, toggle('injectMemes'), ' 梗自动预查（像在问梗时先查词条塞进提示）'),
          h('label', null, toggle('injectMindGraph'), ' 识海旧事（按线索翻 mind_graph.json）'),
          h('label', null, toggle('autoCapture'), ' 用户说“记住…”时自动落一条'),
        ),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '聊天记录范围（QQ）'),
          (function () {
            var mode = st.cfg.chatlogMode || 'all'
            var pick = function (val, label, hint) {
              return h(
                'label',
                null,
                h('input', {
                  type: 'radio',
                  name: 'chatlogMode',
                  checked: mode === val,
                  onChange: function () { patch('chatlogMode', val) },
                }),
                ' ' + label,
                h('span', { className: 'mc-hint' }, hint),
              )
            }
            return h(
              'div',
              null,
              pick('all', '全都记', '群聊和私聊都进记忆'),
              pick('private', '只记私聊', '所有群聊都不记'),
              pick('exclude', '记群聊，但排除下面这些群', '名单里的群跳过'),
              pick('include', '只记下面这些群', '私聊照记，群聊只记名单里的'),
            )
          })(),
          h(
            'div',
            { className: 'mc-field' },
            h('label', null, '群名单（一行一个，填群号或群名；只有第 3、4 项会用到）'),
            h('textarea', {
              className: 'mc-input',
              rows: 4,
              value: Array.isArray(st.cfg.chatlogGroups) ? st.cfg.chatlogGroups.join('\n') : '',
              onChange: function (e) {
                patch(
                  'chatlogGroups',
                  String(e.target.value || '')
                    .split('\n')
                    .map(function (s) { return s.trim() })
                    .filter(Boolean),
                )
              },
            }),
          ),
          h('span', { className: 'mc-hint' }, '改完点下面的保存；只影响以后新同步进来的聊天，已经记进去的不会自动删。'),
        ),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '玩梗尺度'),
          h('label', null, toggle('memesTone'), ' 按下面这个程度接梗（默认关，关着就自己判断）'),
          h('div', { className: 'mc-field' }, h('label', null, '串子程度 0–100'), h('input', {
            className: 'mc-input',
            value: st.cfg.memesToneDegree,
            onChange: function (e) { patch('memesToneDegree', e.target.value) },
          })),
          h('label', { style: { marginTop: '10px', display: 'block' } }, toggle('memesPick'), ' 主动抛梗（不是等对方问，自己从梗库挑沾边的递到手边）'),
          h('div', { className: 'mc-fields' },
            h('div', { className: 'mc-field' }, h('label', null, '每几轮抛一次'), h('input', {
              className: 'mc-input',
              value: st.cfg.memesPickEvery,
              onChange: function (e) { patch('memesPickEvery', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '一次给几条备选'), h('input', {
              className: 'mc-input',
              value: st.cfg.memesPickCount,
              onChange: function (e) { patch('memesPickCount', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '串子程度低于多少就不抛'), h('input', {
              className: 'mc-input',
              value: st.cfg.memesPickMinDegree,
              onChange: function (e) { patch('memesPickMinDegree', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '多少条梗之内不重复用（0=不去重）'), h('input', {
              className: 'mc-input',
              value: st.cfg.memesPickAvoid,
              onChange: function (e) { patch('memesPickAvoid', e.target.value) },
            })),
          ),
          h('label', null, toggle('memesPickFallback'), ' 话题完全沾不上时也从氛围梗里随机兜一条（开了容易尬，默认关）'),
          h('span', { className: 'mc-hint' }, '主动抛梗靠上面的「玩梗尺度」开关一起生效：那边关着，这边开了也不会抛。挑不到沾边的就不抛，宁缺毋滥。'),
        ),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '预算'),
          h(
            'div',
            { className: 'mc-fields' },
            h('div', { className: 'mc-field' }, h('label', null, '长期底色字数'), h('input', {
              className: 'mc-input',
              value: st.cfg.coreChars,
              onChange: function (e) { patch('coreChars', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '召回字数'), h('input', {
              className: 'mc-input',
              value: st.cfg.recallChars,
              onChange: function (e) { patch('recallChars', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '高重要度门槛（0~1）'), h('input', {
              className: 'mc-input',
              value: st.cfg.importantMin,
              onChange: function (e) { patch('importantMin', e.target.value) },
            })),
          ),
        ),
        h(
          'div',
          { className: 'mc-card' },
          h('b', null, '定时任务'),
          h('label', null, h('input', {
            type: 'checkbox',
            checked: Boolean(st.cfg.jobs.enabled),
            onChange: function (e) { patchJobs('enabled', e.target.checked) },
          }), ' 每天自动写日记 / 蒸馏人格'),
          h(
            'div',
            { className: 'mc-fields' },
            h('div', { className: 'mc-field' }, h('label', null, '写日记时间 HH:MM'), h('input', {
              className: 'mc-input',
              value: st.cfg.jobs.diaryAt,
              onChange: function (e) { patchJobs('diaryAt', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '蒸馏时间 HH:MM'), h('input', {
              className: 'mc-input',
              value: st.cfg.jobs.distillAt,
              onChange: function (e) { patchJobs('distillAt', e.target.value) },
            })),
            h('div', { className: 'mc-field' }, h('label', null, '运行方式'), h('select', {
              className: 'mc-input',
              value: st.cfg.jobs.mode || 'remind',
              onChange: function (e) { patchJobs('mode', e.target.value) },
            },
              h('option', { value: 'remind' }, '到点只提醒（不用 API key，推荐）'),
              h('option', { value: 'auto' }, '后台 headless 硬跑（需要 API key）'),
            )),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 } },
            h('button', { className: 'mc-btn', onClick: function () { runJob('diary') } }, '现在写日记'),
            h('button', { className: 'mc-btn', onClick: function () { runJob('distill') } }, '现在蒸馏人格'),
            h('span', { className: 'mc-hint' }, '提醒模式下只是打个待办标记，回到对话里它会自己写'),
          ),
          st.jobMsg ? h('div', { className: 'mc-hint' }, st.jobMsg) : null,
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', { className: 'mc-btn primary', onClick: save, disabled: st.busy }, st.busy ? '保存中…' : '保存'),
          st.msg ? h('span', { className: 'mc-hint' }, st.msg) : null,
        ),
        h('div', { className: 'mc-hint' }, '保存写进 ' + (st.cfg.dataDir || '') + '\\config.json，不需要重启。'),
      )
    }

    var TABS = [
      { id: 'overview', label: '概览', view: Overview },
      { id: 'facts', label: '事实', view: Facts },
      { id: 'diary', label: '日记', view: Diary },
      { id: 'persona', label: '人格', view: Persona },
      { id: 'mood', label: '心情', view: Mood },
      { id: 'graph', label: '关系图', view: Graph },
      { id: 'memes', label: '梗词典', view: Memes },
      { id: 'settings', label: '设置', view: Settings },
    ]

    function Section() {
      var s = useState('overview')
      var tab = s[0]
      var set = s[1]
      var cur = TABS.filter(function (t) { return t.id === tab })[0] || TABS[0]
      return h(
        'div',
        { className: 'mc-root' },
        h(
          'div',
          { className: 'mc-tabs' },
          TABS.map(function (t) {
            return h(
              'button',
              {
                key: t.id,
                className: 'mc-tab' + (t.id === tab ? ' on' : ''),
                onClick: function () { set(t.id) },
              },
              t.label,
            )
          }),
        ),
        h(cur.view),
      )
    }

    class ErrorBoundary extends Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) {
        return { error: error }
      }
      componentDidCatch(error) {
        console.error('[dsh-memcore] 面板渲染失败：', error)
      }
      render() {
        if (this.state.error) {
          var msg = this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)
          return h('div', { className: 'mc-root' }, h('div', { className: 'mc-err' }, '这个面板渲染时出错了：' + msg))
        }
        return this.props.children
      }
    }

    function apply(ctx) {
      ctx.effect(function () {
        var id = 'dsh-memcore-styles'
        if (document.getElementById(id) === null) {
          var style = document.createElement('style')
          style.id = id
          style.textContent = CSS
          document.head.appendChild(style)
        }
        return function () {
          var el = document.getElementById(id)
          if (el !== null && el.parentNode !== null) el.parentNode.removeChild(el)
        }
      }, 'dsh-memcore: styles')

      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register(
          {
            name: 'settings.section',
            id: 'memory-core',
            order: 96,
            label: function () { return '记忆内核' },
          },
          function (props) {
            return h(ErrorBoundary, null, h(Section, props || {}))
          },
        )
      })
    }

    module.exports = {
      name: 'memory-core',
      inject: ['slots'],
      apply: apply,
    }
    return module.exports
  },
})


/* ==== 追加：自绘深色下拉（替换原生 select，2026-12-22） ==== */
/* ===== dscs：插件设置页的深色自绘下拉（2026-12-22） =====
   背景：DS 用的 Electron 里，原生 <select> 展开后的弹层底色固定是白的、改不动 CSS，
        只有鼠标划过那一行才有系统高亮，所以深色页面里选项等于看不见。
   做法：不动 DOM 结构（React/Preact 管理的节点一律不碰），只在 body 上盖一个
        与 select 位置大小完全重合的自绘深色按钮 + 浮层列表；原生 select 只藏起来当数据源。
   效果：深色主题、所有选项不用悬停也全部可见。
*/
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__dscsOn) return;
  window.__dscsOn = true;

  var CSS = [
    ".dscs-btn{position:fixed;box-sizing:border-box;margin:0;display:none;align-items:center;gap:6px;",
    "background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));",
    "border-radius:6px;color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px;",
    "line-height:1.2;padding:0 8px;cursor:pointer;user-select:none;text-align:left;z-index:2147482000;overflow:hidden}",
    ".dscs-btn:hover{border-color:var(--dsw-alias-border-l1,rgba(255,255,255,.3))}",
    ".dscs-btn.dscs-open{border-color:#4c8dff}",
    ".dscs-btn.dscs-dis{opacity:.45;cursor:not-allowed}",
    ".dscs-btn .dscs-t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".dscs-btn .dscs-c{flex:none;font-size:9px;opacity:.6}",
    ".dscs-pop{position:fixed;box-sizing:border-box;z-index:2147483000;padding:4px;display:none;",
    "background:var(--dsw-alias-bg-layer-2,#2c2c2e);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.16));",
    "border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.5);max-height:300px;overflow:auto;",
    "color:var(--dsw-alias-label-primary,#f9fafb);font-family:inherit;font-size:12.5px}",
    ".dscs-pop .dscs-i{padding:6px 10px;border-radius:5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".dscs-pop .dscs-i:hover{background:rgba(255,255,255,.10)}",
    ".dscs-pop .dscs-i.dscs-cur{background:rgba(76,141,255,.22)}"
  ].join("");

  function ensureStyle() {
    if (document.getElementById("dscs-style")) return;
    var s = document.createElement("style");
    s.id = "dscs-style";
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  ensureStyle();

  var recs = [], pop = null, openRec = null;

  function mkBtn() {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "dscs-btn";
    b.innerHTML = '<span class="dscs-t"></span><span class="dscs-c">\u25BE</span>';
    document.body.appendChild(b);
    return b;
  }

  function labelOf(sel) {
    var o = sel.options[sel.selectedIndex];
    return o ? o.text : "";
  }

  function clipped(sel, rect) {
    var el = sel.parentElement;
    while (el && el !== document.body && el !== document.documentElement) {
      var cs = getComputedStyle(el);
      if (cs.overflowY !== "visible" || cs.overflowX !== "visible") {
        var er = el.getBoundingClientRect();
        var h = Math.min(rect.bottom, er.bottom) - Math.max(rect.top, er.top);
        var w = Math.min(rect.right, er.right) - Math.max(rect.left, er.left);
        if (h < 8 || w < 8) return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  function attach(sel) {
    if (sel.__dscs) return;
    sel.__dscs = true;
    var b = mkBtn();
    var cs = getComputedStyle(sel);
    b.style.fontSize = cs.fontSize;
    var rec = { sel: sel, btn: b };
    b.addEventListener("mousedown", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (sel.disabled) return;
      if (openRec === rec) close(); else open(rec);
    });
    recs.push(rec);
    try { sel.style.setProperty("visibility", "hidden", "important"); } catch (e) {}
  }

  function scan() {
    var list = document.querySelectorAll("select");
    for (var i = 0; i < list.length; i++) attach(list[i]);
  }

  function close() {
    openRec = null;
    if (pop) pop.style.display = "none";
    for (var i = 0; i < recs.length; i++) recs[i].btn.classList.remove("dscs-open");
  }

  function open(rec) {
    close();
    openRec = rec;
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "dscs-pop";
      pop.addEventListener("mousedown", function (e) { e.stopPropagation(); });
      pop.addEventListener("click", function (e) {
        var t = e.target;
        while (t && t !== pop && !t.hasAttribute("data-idx")) t = t.parentNode;
        if (t && t !== pop) pick(parseInt(t.getAttribute("data-idx"), 10));
      });
      document.body.appendChild(pop);
    }
    pop.innerHTML = "";
    var opts = rec.sel.options;
    for (var i = 0; i < opts.length; i++) {
      var it = document.createElement("div");
      it.className = "dscs-i" + (opts[i].value === rec.sel.value ? " dscs-cur" : "");
      it.textContent = opts[i].text;
      it.setAttribute("data-idx", String(i));
      pop.appendChild(it);
    }
    pop.style.display = "block";
    rec.btn.classList.add("dscs-open");
    layout();
  }

  function pick(idx) {
    if (!openRec) return;
    var sel = openRec.sel, o = sel.options[idx];
    if (!o) return;
    sel.value = o.value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    var t = openRec.btn.querySelector(".dscs-t");
    if (t) t.textContent = o.text;
    close();
  }

  function layout() {
    if (!openRec || !pop) return;
    var r = openRec.btn.getBoundingClientRect();
    pop.style.minWidth = r.width + "px";
    pop.style.maxWidth = Math.max(r.width, 340) + "px";
    var ph = pop.offsetHeight, vh = window.innerHeight, vw = window.innerWidth;
    var top = r.bottom + 4;
    if (top + ph > vh - 8 && r.top - ph - 4 > 8) top = r.top - ph - 4;
    if (top + ph > vh - 8) top = Math.max(8, vh - ph - 8);
    var left = Math.min(Math.max(8, r.left), Math.max(8, vw - pop.offsetWidth - 8));
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }

  document.addEventListener("mousedown", function (e) {
    if (!openRec) return;
    if (pop && pop.contains(e.target)) return;
    if (openRec.btn.contains(e.target)) return;
    close();
  }, true);

  document.addEventListener("keydown", function (e) {
    if (!openRec) return;
    if (e.key === "Escape") { close(); e.stopPropagation(); }
  }, true);

  window.addEventListener("resize", function () { if (openRec) layout(); });

  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window)
    : function (f) { return setTimeout(f, 16); };

  function tick() {
    if (document.body) {
      for (var i = recs.length - 1; i >= 0; i--) {
        var rec = recs[i], sel = rec.sel;
        if (!sel.isConnected) {
          try { rec.btn.remove(); } catch (e) {}
          recs.splice(i, 1);
          if (openRec === rec) close();
          continue;
        }
        var rect = sel.getBoundingClientRect();
        var vis = rect.width > 2 && rect.height > 2 && !clipped(sel, rect);
        if (!vis) {
          if (rec.btn.style.display !== "none") rec.btn.style.display = "none";
          if (openRec === rec) close();
          continue;
        }
        if (rec.btn.style.display !== "flex") rec.btn.style.display = "flex";
        rec.btn.style.left = rect.left + "px";
        rec.btn.style.top = rect.top + "px";
        rec.btn.style.width = rect.width + "px";
        rec.btn.style.height = rect.height + "px";
        var t = rec.btn.querySelector(".dscs-t");
        var lb = labelOf(sel);
        if (t && t.textContent !== lb) t.textContent = lb;
        if (sel.disabled) { if (!rec.btn.classList.contains("dscs-dis")) rec.btn.classList.add("dscs-dis"); }
        else if (rec.btn.classList.contains("dscs-dis")) rec.btn.classList.remove("dscs-dis");
        if (sel.style.visibility !== "hidden") {
          try { sel.style.setProperty("visibility", "hidden", "important"); } catch (e) {}
        }
      }
      if (openRec) layout();
    }
    raf(tick);
  }

  scan();
  raf(tick);
  setInterval(scan, 800);
  if (window.MutationObserver && document.body) {
    var mo = new MutationObserver(function () { scan(); });
    mo.observe(document.body, { childList: true, subtree: true });
  }
})();

