import { activeTab, notify } from '../state'
import { t } from '../i18n'

/**
 * 统一查找/替换条（VSCode 风格）：文档模式与源码模式共用一套 UI 与交互。
 *
 * - 文档模式：Range 选区定位（IR 块文本即源码文本，匹配可靠）
 * - 源码模式：CodeMirror selection + 滚动定位
 * - Enter/↓ 下一个、Shift+Enter/↑ 上一个、Home/End 首尾
 * - 替换行（Ctrl+H 展开）：Enter 替换当前并跳下一个、「全部替换」一键替换
 * - Aa 区分大小写开关；打开时自动预填编辑器当前选区
 */

interface CmMatch {
  from: number
  to: number
}

let bar: HTMLElement | null = null
let findInput: HTMLInputElement | null = null
let replaceInput: HTMLInputElement | null = null
let replaceRow: HTMLElement | null = null
let caseBtn: HTMLButtonElement | null = null
let current = 0
let total = 0

export function isSearchBarOpen(): boolean {
  return bar != null
}

export function openSearchBar(withReplace = false): void {
  if (bar) {
    if (withReplace) showReplaceRow()
    findInput?.focus()
    findInput?.select()
    return
  }
  build()
  if (withReplace) showReplaceRow()
  findInput?.focus()
  refreshFromEditor()
}

export function toggleSearchBar(): void {
  if (bar) closeSearchBar()
  else openSearchBar(false)
}

export function closeSearchBar(): void {
  bar?.remove()
  bar = null
  findInput = null
  replaceInput = null
  replaceRow = null
  caseBtn = null
  current = 0
  total = 0
  window.getSelection()?.removeAllRanges()
  activeTab()?.vditor?.focus()
}

/* ---------------- 构建 UI ---------------- */

function build(): void {
  bar = document.createElement('div')
  bar.id = 'search-bar'

  // ── 行 1：查找 ──
  const row1 = document.createElement('div')
  row1.className = 'search-row'

  const toggle = document.createElement('button')
  toggle.className = 'sb-toggle-replace'
  toggle.title = t('search.toggleReplace')
  toggle.innerHTML =
    '<svg viewBox="0 0 10 6" width="9" height="6"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>'
  toggle.addEventListener('click', () => showReplaceRow())
  row1.appendChild(toggle)

  findInput = document.createElement('input')
  findInput.id = 'search-input'
  findInput.type = 'text'
  findInput.placeholder = t('search.placeholder')
  findInput.spellcheck = false
  findInput.addEventListener('input', () => {
    current = 0
    locate(false)
  })
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      goto(e.shiftKey)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeSearchBar()
    } else if (e.key === 'ArrowDown' && !replaceRow) {
      showReplaceRow()
    }
  })
  row1.appendChild(findInput)

  const caseToggle = document.createElement('button')
  caseToggle.className = 'sb-opt'
  caseToggle.textContent = 'Aa'
  caseToggle.title = t('search.caseSensitive')
  caseToggle.addEventListener('click', () => {
    caseToggle.classList.toggle('on')
    current = 0
    locate(false)
  })
  row1.appendChild(caseToggle)
  caseBtn = caseToggle

  const countSpan = document.createElement('span')
  countSpan.id = 'search-count'
  row1.appendChild(countSpan)

  const mkBtn = (label: string, title: string, onClick: () => void) => {
    const b = document.createElement('button')
    b.className = 'sb-btn'
    if (label.startsWith('<')) b.innerHTML = label
    else b.textContent = label
    b.title = title
    b.addEventListener('click', onClick)
    return b
  }
  row1.appendChild(mkBtn('↑', t('search.prev'), () => goto(true)))
  row1.appendChild(mkBtn('↓', t('search.next'), () => goto(false)))
  row1.appendChild(mkBtn('✕', t('search.close'), () => closeSearchBar()))
  bar.appendChild(row1)

  // ── 行 2：替换（默认收起） ──
  replaceRow = document.createElement('div')
  replaceRow.className = 'search-row search-replace-row'
  replaceRow.style.display = 'none'

  const pad = document.createElement('span')
  pad.className = 'sb-toggle-pad'
  replaceRow.appendChild(pad)

  replaceInput = document.createElement('input')
  replaceInput.id = 'search-replace-input'
  replaceInput.type = 'text'
  replaceInput.placeholder = t('search.replacePlaceholder')
  replaceInput.spellcheck = false
  replaceInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      replaceOne()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeSearchBar()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      findInput?.focus()
    }
  })
  replaceRow.appendChild(replaceInput)

  replaceRow.appendChild(mkBtn('⏎', t('search.replaceOne'), () => replaceOne()))
  replaceRow.appendChild(mkBtn('≡', t('search.replaceAll'), () => replaceAll()))
  bar.appendChild(replaceRow)

  document.body.appendChild(bar)
}

function showReplaceRow(): void {
  if (!replaceRow || !bar) return
  replaceRow.style.display = 'flex'
  replaceInput?.focus()
  bar.classList.add('with-replace')
}

/* ---------------- 匹配引擎 ---------------- */

const isCaseSensitive = () => caseBtn?.classList.contains('on') ?? false

/** 计数显示（即时 DOM 查询，避免模块变量与元素脱钩） */
function setCount(text: string): void {
  const el = document.querySelector('#search-count')
  if (el) el.textContent = text
}

/** 文档模式：收集 IR 内全部匹配（文本节点内，Range 定位） */
function irMatches(query: string, cs: boolean): Range[] {
  const tab = activeTab()
  const pre = tab?.vdHost?.querySelector('.vditor-ir pre.vditor-reset')
  if (!pre || !query) return []
  const q = cs ? query : query.toLowerCase()
  const out: Range[] = []
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) {
    const text = node.nodeValue ?? ''
    const hay = cs ? text : text.toLowerCase()
    let pos = hay.indexOf(q)
    while (pos >= 0) {
      const range = document.createRange()
      range.setStart(node, pos)
      range.setEnd(node, pos + q.length)
      out.push(range)
      pos = hay.indexOf(q, pos + q.length)
    }
  }
  return out
}

/** 源码模式：收集全文匹配（CM 位置） */
function cmMatches(query: string, cs: boolean): CmMatch[] {
  const tab = activeTab()
  const doc = tab?.cm?.state.doc
  if (!doc || !query) return []
  const hay = cs ? doc.toString() : doc.toString().toLowerCase()
  const q = cs ? query : query.toLowerCase()
  const out: CmMatch[] = []
  let pos = hay.indexOf(q)
  while (pos >= 0) {
    out.push({ from: pos, to: pos + q.length })
    pos = hay.indexOf(q, pos + q.length)
  }
  return out
}

/** 当前匹配总数 */
function countMatches(): number {
  const tab = activeTab()
  if (!tab) return 0
  const q = findInput?.value ?? ''
  if (!q) return 0
  return tab.mode === 'ir' ? irMatches(q, isCaseSensitive()).length : cmMatches(q, isCaseSensitive()).length
}

/** 打开 / 查询变化时：重置计数并定位第一个匹配 */
function locate(backwards: boolean): void {
  const tab = activeTab()
  if (!tab) return
  const q = findInput?.value ?? ''
  total = countMatches()
  current = 0
  if (total === 0) {
    setCount(q ? t('search.noResults') : '')
    return
  }
  goto(backwards)
}

/** 跳到上/下一个匹配并滚动到视口中部 */
function goto(backwards: boolean): void {
  const tab = activeTab()
  if (!tab || !findInput) return
  const q = findInput.value
  if (!q) {
    setCount('')
    return
  }
  if (total === 0) {
    total = countMatches()
    if (total === 0) {
      setCount(t('search.noResults'))
      return
    }
  }
  if (tab.mode === 'ir') {
    const all = irMatches(q, isCaseSensitive())
    if (!all.length) {
      setCount(t('search.noResults'))
      return
    }
    current = backwards
      ? current > 1
        ? current - 1
        : all.length
      : current >= all.length
        ? 1
        : current + 1
    const range = all[current - 1]
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    setCount(`${current}/${all.length}`)
  } else if (tab.cm) {
    const all = cmMatches(q, isCaseSensitive())
    if (!all.length) {
      setCount(t('search.noResults'))
      return
    }
    current = backwards
      ? current > 1
        ? current - 1
        : all.length
      : current >= all.length
        ? 1
        : current + 1
    const m = all[current - 1]
    tab.cm.dispatch({
      selection: { anchor: m.from, head: m.to },
      scrollIntoView: true,
    })
    // 滚动后居中微调
    requestAnimationFrame(() => {
      const coords = tab.cm?.coordsAtPos(m.from)
      const sr = tab.cm?.scrollDOM.getBoundingClientRect()
      if (coords && sr) {
        const want = sr.top + sr.height * 0.5
        tab.cm!.scrollDOM.scrollTop += coords.top - want
      }
    })
    setCount(`${current}/${all.length}`)
  }
}

/* ---------------- 替换 ---------------- */

/** 替换当前匹配并定位下一个 */
function replaceOne(): void {
  const tab = activeTab()
  if (!tab || !replaceInput) return
  const q = findInput?.value ?? ''
  const rep = replaceInput.value
  if (!q) return
  if (tab.mode === 'ir') {
    const sel = window.getSelection()
    const selected = sel?.toString() ?? ''
    if (selected.toLowerCase() !== q.toLowerCase()) {
      // 当前选区不是匹配 → 先定位
      goto(false)
    }
    document.execCommand('insertText', false, rep)
    locate(false)
  } else if (tab.cm) {
    const sel = tab.cm.state.selection.main
    const selected = tab.cm.state.doc.sliceString(sel.from, sel.to)
    const eq = isCaseSensitive() ? selected === q : selected.toLowerCase() === q.toLowerCase()
    if (eq) {
      tab.cm.dispatch({ changes: { from: sel.from, to: sel.to, insert: rep } })
    }
    goto(false)
    notify()
  }
}

/** 全部替换（IR：content 层替换 + setValue；源码：CM 一次 dispatch 多 changes） */
function replaceAll(): void {
  const tab = activeTab()
  if (!tab || !replaceInput) return
  const q = findInput?.value ?? ''
  const rep = replaceInput.value
  if (!q) return
  const cs = isCaseSensitive()
  if (tab.mode === 'ir') {
    const vd = tab.vditor
    if (!vd) return
    const value = vd.getValue()
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi')
    const next = value.replace(re, rep)
    if (next === value) return
    const pre = tab.vdHost?.querySelector('.vditor-ir pre.vditor-reset') as HTMLElement | null
    let el: HTMLElement | null = pre
    while (el && el !== tab.vdHost) {
      if (el.scrollHeight > el.clientHeight + 1) break
      el = el.parentElement
    }
    const sc = (el ?? pre) as HTMLElement | null
    const saved = sc?.scrollTop ?? 0
    vd.setValue(next, true)
    tab.content = next
    notify()
    if (sc) sc.scrollTop = saved
  } else if (tab.cm) {
    const all = cmMatches(q, cs)
    if (!all.length) return
    tab.cm.dispatch({
      changes: all.map((m) => ({ from: m.from, to: m.to, insert: rep })),
      selection: { anchor: all[0].from },
    })
    notify()
  }
  setCount('0/0')
}

/* ---------------- 编辑器联动 ---------------- */

/** 打开时预填编辑器当前选区文本（VSCode 惯例） */
function refreshFromEditor(): void {
  const tab = activeTab()
  if (!tab) return
  let selected = ''
  if (tab.mode === 'ir') {
    selected = window.getSelection()?.toString() ?? ''
  } else if (tab.cm) {
    const sel = tab.cm.state.selection.main
    if (!sel.empty) selected = tab.cm.state.doc.sliceString(sel.from, sel.to)
  }
  const trimmed = selected.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (trimmed && findInput) {
    findInput.value = trimmed
    locate(false)
  } else {
    locate(false)
  }
}
