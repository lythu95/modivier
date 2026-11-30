import { activeTab, notify } from '../state'
import { t } from '../i18n'

/**
 * 统一查找/替换条（VSCode 风格）：文档模式与源码模式共用一套 UI 与交互。
 * 查找开关：Aa 区分大小写、ab 全字匹配、.* 正则表达式；替换支持 .. 与保留大小写。
 */

let bar: HTMLElement | null = null
let findInput: HTMLInputElement | null = null
let replaceInput: HTMLInputElement | null = null
let replaceRow: HTMLElement | null = null
let caseBtn: HTMLButtonElement | null = null
let wwBtn: HTMLButtonElement | null = null
let reBtn: HTMLButtonElement | null = null
let pcBtn: HTMLButtonElement | null = null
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
  wwBtn = null
  reBtn = null
  pcBtn = null
  current = 0
  total = 0
  window.getSelection()?.removeAllRanges()
  activeTab()?.vditor?.focus()
}

/* ---------------- 开关状态 ---------------- */

function searchOpts(): { cs: boolean; ww: boolean; re: boolean } {
  return {
    cs: caseBtn?.classList.contains('on') ?? false,
    ww: wwBtn?.classList.contains('on') ?? false,
    re: reBtn?.classList.contains('on') ?? false,
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^{}()|[\]\\]/g, '\\$&')
}

/** 计数显示（即时 DOM 查询） */
function setCount(text: string): void {
  const el = document.querySelector('#search-count')
  if (el) el.textContent = text
}

/** 构造查找正则（整字用 \b 包裹；无效正则返回 null） */
function buildRe(query: string): RegExp | null {
  const o = searchOpts()
  try {
    const src = o.re ? query : escapeRe(query)
    const body = o.ww && !o.re ? '\\b(?:' + src + ')\\b' : src
    return new RegExp(body, o.cs ? 'g' : 'gi')
  } catch {
    return null
  }
}

/** 替换文本展开：$1..$9 捕获组与 $$ */
function expandReplacement(rep: string, mm: RegExpMatchArray): string {
  return rep.replace(/\$(\$|\d{1,2})/g, (_, g) =>
    g === '$' ? '$' : (mm[Number(g)] ?? ''),
  )
}

/** 保留大小写：按匹配原文的大小写形态转换替换文本 */
function preserveCase(original: string, replacement: string): string {
  if (original.length > 1 && original === original.toUpperCase()) return replacement.toUpperCase()
  if (original[0] && original[0] === original[0].toUpperCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1)
  }
  return replacement
}

/** 文档模式：全文跑正则，把匹配偏移映射回文本节点 Range */
function irFind(query: string): { ranges: Range[]; mms: RegExpMatchArray[]; invalid: boolean } {
  const tab = activeTab()
  const pre = tab?.vdHost?.querySelector('.vditor-ir pre.vditor-reset')
  const out = { ranges: [] as Range[], mms: [] as RegExpMatchArray[], invalid: false }
  if (!pre || !query) return out
  const re = buildRe(query)
  if (!re) {
    out.invalid = true
    return out
  }
  const map: { node: Text; start: number }[] = []
  let acc = 0
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
  let n: Node | null
  while ((n = walker.nextNode())) {
    const len = (n.nodeValue ?? '').length
    if (len > 0) {
      map.push({ node: n as Text, start: acc })
      acc += len
    }
  }
  const haystack = pre.textContent ?? ''
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  const global = new RegExp(re.source, flags)
  for (const mm of haystack.matchAll(global)) {
    const from = mm.index ?? 0
    const to = from + mm[0].length
    const locate = (offset: number) => {
      for (let i = map.length - 1; i >= 0; i--) {
        if (offset >= map[i].start) return { node: map[i].node, offset: offset - map[i].start }
      }
      return { node: map[0]?.node, offset: 0 }
    }
    const range = document.createRange()
    const f = locate(from)
    const t = locate(to)
    if (f.node && t.node) {
      range.setStart(f.node, f.offset)
      range.setEnd(t.node, t.offset)
      out.ranges.push(range)
      out.mms.push(mm)
    }
  }
  return out
}

/** 源码模式：全文跑正则收集偏移 */
function cmFind(query: string): { matches: { from: number; to: number }[]; mms: RegExpMatchArray[]; invalid: boolean } {
  const tab = activeTab()
  const doc = tab?.cm?.state.doc
  const out = { matches: [] as { from: number; to: number }[], mms: [] as RegExpMatchArray[], invalid: false }
  if (!doc || !query) return out
  const re = buildRe(query)
  if (!re) {
    out.invalid = true
    return out
  }
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  const global = new RegExp(re.source, flags)
  for (const mm of doc.toString().matchAll(global)) {
    const from = mm.index ?? 0
    out.matches.push({ from, to: from + mm[0].length })
    out.mms.push(mm)
  }
  return out
}

/** 当前匹配总数（-1 = 无效正则） */
function countMatches(): number {
  const tab = activeTab()
  if (!tab) return 0
  const q = findInput?.value ?? ''
  if (!q) return 0
  const f = tab.mode === 'ir' ? irFind(q) : cmFind(q)
  if (f.invalid) return -1
  return 'matches' in f ? f.matches.length : f.ranges.length
}

/* ---------------- UI 构建 ---------------- */

function build(): void {
  bar = document.createElement('div')
  bar.id = 'search-bar'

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
    } else if (e.key === 'ArrowDown' && replaceRow?.style.display !== 'flex') {
      showReplaceRow()
    }
  })
  row1.appendChild(findInput)

  const mkOpt = (label: string, title: string) => {
    const b = document.createElement('button')
    b.className = 'sb-opt'
    b.textContent = label
    b.title = title
    b.addEventListener('click', () => {
      b.classList.toggle('on')
      current = 0
      locate(false)
      findInput?.focus()
    })
    return b
  }
  caseBtn = mkOpt('Aa', t('search.caseSensitive'))
  wwBtn = mkOpt('ab', t('search.wholeWord'))
  reBtn = mkOpt('.*', t('search.regex'))
  row1.appendChild(caseBtn)
  row1.appendChild(wwBtn)
  row1.appendChild(reBtn)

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

  const replaceRowEl = document.createElement('div')
  replaceRow = replaceRowEl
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

  pcBtn = mkOpt('AB', t('search.preserveCase'))
  pcBtn.addEventListener('click', () => {
    // AB 开关状态直接读 pcBtn
  })
  replaceRow.appendChild(pcBtn)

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

/* ---------------- 定位与替换 ---------------- */

function locate(backwards: boolean) {
  const tab = activeTab()
  if (!tab) return
  const q = findInput?.value
  if (!q) { setCount(''); return }
  const invalid = buildRe(q) == null
  if (invalid) { setCount(t('search.invalidRegex')); return }
  total = countMatches()
  current = 0
  if (total <= 0) { setCount(t('search.noResults')); return }
  goto(backwards)
}

function goto(backwards: boolean) {
  const tab = activeTab()
  if (!tab) return
  const q = findInput?.value
  if (!q) { setCount(''); return }
  const re = buildRe(q)
  if (!re) { setCount(t('search.invalidRegex')); return }
  if (tab.mode === 'ir') {
    const found = irFind(q)
    if (found.ranges.length === 0) { setCount(t('search.noResults')); return }
    current = backwards
      ? (current > 1 ? current - 1 : found.ranges.length)
      : (current >= found.ranges.length ? 1 : current + 1)
    const range = found.ranges[current - 1]
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    setCount(current + '/' + found.ranges.length)
  } else if (tab.cm) {
    const found = cmFind(q)
    if (found.matches.length === 0) { setCount(t('search.noResults')); return }
    current = backwards
      ? (current > 1 ? current - 1 : found.matches.length)
      : (current >= found.matches.length ? 1 : current + 1)
    const m = found.matches[current - 1]
    tab.cm.dispatch({
      selection: { anchor: m.from, head: m.to },
      scrollIntoView: true,
    })
    requestAnimationFrame(() => {
      const cm = tab.cm
      if (!cm) return
      const coords = cm.coordsAtPos(m.from)
      const sr = cm.scrollDOM.getBoundingClientRect()
      if (coords && sr) {
        const w = sr.top + sr.height * 0.5
        cm.scrollDOM.scrollTop += coords.top - w
      }
    })
    setCount(current + '/' + found.matches.length)
  }
}

function replaceOne() {
  const tab = activeTab()
  if (!tab || !replaceInput) return
  const q = findInput?.value
  const rep = replaceInput?.value
  if (!q) return
  const cs = searchOpts().cs
  if (tab.mode === 'ir') {
    const selected = window.getSelection()?.toString() || ''
    const eq = cs ? selected === q : selected.toLowerCase() === q.toLowerCase()
    if (eq) {
      const found = irFind(q)
      const mm = found.mms[current - 1] ?? ([selected] as unknown as RegExpMatchArray)
      document.execCommand('insertText', false, expandReplacement(rep, mm))
    } else {
      goto(false)
    }
    locate(false)
  } else if (tab.cm) {
    const sel = tab.cm.state.selection.main
    const selected = tab.cm.state.doc.sliceString(sel.from, sel.to)
    const eq = cs ? selected === q : selected.toLowerCase() === q.toLowerCase()
    if (eq) {
      const found = cmFind(q)
      const mm = found.mms[current - 1] ?? ([selected] as unknown as RegExpMatchArray)
      tab.cm.dispatch({ changes: { from: sel.from, to: sel.to, insert: expandReplacement(rep, mm) } })
    }
    goto(false)
    notify()
  }
}

function replaceAll() {
  const tab = activeTab()
  if (!tab || !replaceInput) return
  const q = findInput?.value
  const rep = replaceInput?.value
  if (!q) return
  const re = buildRe(q)
  if (!re) { setCount(t('search.invalidRegex')); return }
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  const pc = pcBtn?.classList.contains('on') ?? false
  if (tab.mode === 'ir') {
    const vd = tab.vditor
    if (!vd) return
    const value = vd.getValue()
    const all = [...value.matchAll(new RegExp(re.source, flags))]
    let next = ''
    let last = 0
    for (const mm of all) {
      const idx = mm.index ?? 0
      next += value.slice(last, idx)
      const text = expandReplacement(rep, mm)
      next += pc ? preserveCase(mm[0], text) : text
      last = idx + mm[0].length
    }
    next += value.slice(last)
    if (next === value) return
    const pre = tab.vdHost?.querySelector('.vditor-ir pre.vditor-reset')
    let el = pre
    while (el && !el.classList.contains('vd-host')) { if (el.scrollHeight > el.clientHeight + 1) break; el = el.parentElement }
    const sc = (el || pre) as HTMLElement | null
    const saved = sc?.scrollTop ?? 0
    vd.setValue(next, true)
    tab.content = next
    notify()
    if (sc) sc.scrollTop = saved
  } else if (tab.cm) {
    const view = tab.cm
    const found = cmFind(q)
    if (found.matches.length === 0) return
    for (let i = found.matches.length - 1; i >= 0; i--) {
      const m = found.matches[i]
      const src = view.state.doc.sliceString(m.from, m.to)
      const text = expandReplacement(rep, found.mms[i])
      view.dispatch({ changes: { from: m.from, to: m.to, insert: pc ? preserveCase(src, text) : text } })
    }
  }
  setCount('0/0')
  notify()
}

/* ---------------- 编辑器联动 ---------------- */

function refreshFromEditor() {
  const tab = activeTab()
  if (!tab) return
  let selected = ''
  if (tab.mode === 'ir') {
    selected = window.getSelection()?.toString() || ''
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
