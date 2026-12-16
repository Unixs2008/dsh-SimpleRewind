/**
 * `diff` 包 structuredPatch 的 hunk 处理：正向应用与取反。
 *
 * hunk 形状：{ oldStart, oldLines, newStart, newLines, lines: string[] }
 *
 * 注意：jsdiff v9 的 structuredPatch 会把每行末尾的换行符**去掉**，
 * 并在缺末尾换行的行后面插入一行 `\ No newline at end of file`。
 * 所以这里不能假设 lines 元素自带 '\n'，必须先归一化再比对。
 */

/** 把「旧→新」的 hunk 变成「新→旧」的 hunk。 */
export function invertHunks(hunks) {
  const out = []
  for (const hunk of Array.isArray(hunks) ? hunks : []) {
    if (!hunk || !Array.isArray(hunk.lines)) continue
    out.push({
      oldStart: Number(hunk.newStart) || 0,
      oldLines: Number(hunk.newLines) || 0,
      newStart: Number(hunk.oldStart) || 0,
      newLines: Number(hunk.oldLines) || 0,
      lines: hunk.lines.map((line) => {
        const tag = line[0]
        if (tag === '+') return '-' + line.slice(1)
        if (tag === '-') return '+' + line.slice(1)
        return line
      }),
    })
  }
  return out
}

/** 按保留换行符的方式切行：'a\nb' → ['a\n', 'b']。 */
export function splitLines(text) {
  if (text === '') return []
  const matched = text.match(/[^\n]*\n|[^\n]+/g)
  return matched === null ? [] : matched
}

/**
 * 把 hunk 里的行还原成「带换行符的文本行」。
 * 缺末尾换行的行由紧随其后的 `\ No newline at end of file` 标记来识别。
 */
export function normalizeHunkLines(lines) {
  const out = []
  for (let index = 0; index < (Array.isArray(lines) ? lines.length : 0); index += 1) {
    const line = lines[index]
    if (typeof line !== 'string') continue
    if (line[0] === '\\') {
      out.push({ marker: true, tag: '\\', text: '' })
      continue
    }
    const tag = line[0]
    const body = line.slice(1)
    const next = lines[index + 1]
    const noNewline = typeof next === 'string' && next[0] === '\\'
    // 兼容两种来源：unified diff 文本（行内自带 '\n'）与 jsdiff structuredPatch（行内不带）
    const text = body.endsWith('\n') ? body : noNewline ? body : body + '\n'
    out.push({ marker: false, tag, text })
  }
  return out
}

/**
 * 把 hunk 正向应用到文本。
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function applyHunks(text, hunks) {
  const source = splitLines(String(text ?? ''))
  const output = []
  let cursor = 0

  for (const hunk of Array.isArray(hunks) ? hunks : []) {
    const lines = normalizeHunkLines(hunk.lines)
    const oldLines = Number(hunk.oldLines) || 0
    const oldStart = Number(hunk.oldStart) || 0
    const start = oldLines > 0 ? oldStart - 1 : oldStart
    if (!Number.isFinite(start) || start < cursor || start > source.length) {
      return { ok: false, reason: `hunk out of range: start=${start} cursor=${cursor} total=${source.length}` }
    }
    while (cursor < start) output.push(source[cursor++])

    for (const entry of lines) {
      if (entry.marker) continue
      if (entry.tag === ' ') {
        if (source[cursor] !== entry.text) {
          return { ok: false, reason: `context mismatch at line ${cursor + 1}` }
        }
        output.push(source[cursor++])
      } else if (entry.tag === '-') {
        if (source[cursor] !== entry.text) {
          return { ok: false, reason: `removal mismatch at line ${cursor + 1}` }
        }
        cursor += 1
      } else if (entry.tag === '+') {
        output.push(entry.text)
      } else {
        return { ok: false, reason: `unexpected hunk line tag "${entry.tag}"` }
      }
    }
  }

  while (cursor < source.length) output.push(source[cursor++])
  return { ok: true, text: output.join('') }
}

/** 直接用「取反后的 hunk」把 after 文本还原成 before 文本。 */
export function revertText(after, hunks) {
  return applyHunks(after, invertHunks(hunks))
}
