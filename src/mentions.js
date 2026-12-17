// 团队点名的纯函数：不依赖 DOM 与 Node，浏览器与 Node 的 ESM 均可直接导入。

function memberName(member) {
  const name = member?.name
  return typeof name === 'string' ? name.trim() : ''
}

const SPECIAL = /[\s\x00-\x1f\x7f@[\]\\]/

// 普通名字直接写 @名字；含空白、控制字符、@、括号或反斜杠等会影响切分的字符时用 @[名字]，
// 括号形式中转义反斜杠和右括号。结果不含尾空格；无效成员返回空字符串。
export function mentionToken(member) {
  const name = memberName(member)
  if (!name) return ''
  if (!SPECIAL.test(name)) return '@' + name
  return '@[' + name.replace(/\\/g, '\\\\').replace(/]/g, '\\]') + ']'
}

function isBlank(ch) {
  return /\s/.test(ch)
}

// 从 start 处的 @ 读取一个点名，返回 { ids, end }；未知名字或歧义时 ids 为空。
// 名称精确相等，且后面必须是文本结束或空白；因此邮件地址、正文和文件路径里的
// @小白、@小白@qq.com、@小白.txt、@小白/notes、@小白带空格 都不会命中。
function readToken(text, start, byName) {
  if (text[start] !== '@') return null
  if (text[start + 1] === '[') {
    let name = ''
    let i = start + 2
    for (; i < text.length; i += 1) {
      const ch = text[i]
      if (ch === '\\' && (text[i + 1] === '\\' || text[i + 1] === ']')) {
        name += text[i + 1]
        i += 1
      } else if (ch === ']') {
        break
      } else {
        name += ch
      }
    }
    if (!name || text[i] !== ']') return null
    const end = i + 1
    if (end < text.length && !isBlank(text[end])) return null
    return { ids: byName.get(name) ?? [], end }
  }
  // 空白优先分隔任务；有歧义的长名用 @[名字] 明确边界。
  const at = start + 1
  let best = null
  for (const [name, ids] of byName) {
    if (!text.startsWith(name, at)) continue
    const end = at + name.length
    if (end < text.length && !isBlank(text[end])) continue
    if (!best || name.length < best.name.length) best = { name, ids, end }
  }
  return best ? { ids: best.ids, end: best.end } : null
}

// 名称 -> 成员列表；同名多成员标记为空列表表示歧义；重复 id 只保留首个。
function index(members) {
  const byName = new Map()
  const byId = new Map()
  if (!Array.isArray(members)) return { byName, byId }
  for (const member of members) {
    if (!member || typeof member.id !== 'string' || byId.has(member.id)) continue
    byId.set(member.id, member)
    const name = memberName(member)
    if (!name) continue
    if (!byName.has(name)) byName.set(name, [])
    byName.get(name).push(member)
  }
  for (const [name, list] of byName) if (list.length > 1) byName.set(name, [])
  return { byName, byId }
}

// 还原连续点名的 targets：按首次出现顺序去重；任一点名未知或有歧义时返回空。
function collect(tokens) {
  if (!tokens.length || tokens.some((t) => t.ids.length === 0)) return []
  const seen = new Set()
  const targets = []
  for (const { ids } of tokens) {
    for (const member of ids) {
      if (seen.has(member.id)) continue
      seen.add(member.id)
      targets.push(member)
    }
  }
  return targets
}

// 只解析文本首部连续的点名：@名字 后接空白（含换行）或文本结束。
// 返回 { targets, task }：targets 为成员对象数组，按首次出现顺序并按 id 去重；
// task 为点名之后去掉前导空白的剩余文本。未命中、任一点名未知或有歧义时整段不派发，
// 返回 { targets: [], task: 原文 }。
export function parseMentions(text, members) {
  const input = typeof text === 'string' ? text : ''
  const { byName } = index(members)
  let pos = 0
  while (pos < input.length && isBlank(input[pos])) pos += 1
  if (input[pos] !== '@') return { targets: [], task: input }

  const tokens = []
  let taskStart = pos
  for (;;) {
    if (input[pos] !== '@') break
    const token = readToken(input, pos, byName)
    if (!token) {
      // 首部已读到 @ 却无法识别：整段不派发，返回原文。
      return { targets: [], task: input, ...(tokens.length ? { invalid: true } : {}) }
    }
    tokens.push(token)
    // 点名之后必须紧跟文本结束或空白；否则是路径或正文片段，不是点名。
    if (token.end < input.length && !isBlank(input[token.end])) break
    pos = token.end
    while (pos < input.length && isBlank(input[pos])) pos += 1
    taskStart = pos
  }
  // 任一点名未知或有歧义：整段不派发，返回原文。
  const targets = collect(tokens)
  if (!targets.length) return { targets: [], task: input, ...(tokens.length > 1 ? { invalid: true } : {}) }
  return { targets, task: input.slice(taskStart) }
}

// 按名称与描述搜索成员，忽略大小写；空查询返回全部。不改变顺序、不修改输入。
export function searchMentions(query, members) {
  const list = Array.isArray(members) ? members : []
  const q = typeof query === 'string' ? query.trim().toLocaleLowerCase() : ''
  if (!q) return list.slice()
  return list.filter((member) => {
    if (!member) return false
    const haystack = [member.name, member.description]
      .filter((v) => typeof v === 'string')
      .join('\n')
      .toLocaleLowerCase()
    return haystack.includes(q)
  })
}
