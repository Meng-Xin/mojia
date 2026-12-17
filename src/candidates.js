// 无依赖的决策候选提取器。明确决定才成立；同标题覆盖时用用户最新内容。
// 规则仅在“决策/确定”语境有效，避免把比较、推测和普通说明当成确认。

const LIMIT = 6
const TITLE_LIMIT = 32
const TEXT_LIMIT = 480
const FUZZY =
  /是否|不确定|未确定|未确认|待定|待确认|猜测|推测|猜测|可能|也许|或许|或许|大概|似乎|好像|疑似|如果|假如|万一|或者|还是|怎么|怎样|如何|为什么|为何|哪一?个|哪个|哪些|什么|谁|何时|能否|会不会|是不是|要不要|能不能|该不该|选哪|用哪|在考虑|待核实/
const NEGATED =
  /不要|不用|别用|别选|取消|否决|放弃|不能|不可用|禁止|拒绝|撤回|不采用|不使用|不选择|不选用|不决定|不确定|未采用|未使用|未选择|未决定|未确认|尚未|并非|不建议|不推荐|不继续|不再/
const STOPPED =
  /…|⋯|\.\.\.|\\u[0-9a-f]{4}|[\uFFFD]|截断|未完|待续|稍候|稍后|待补|见下|下文|略去|省略|部分输出|仅显示|直接省略|因长度|^\s*(?:TODO|FIXME)|_{3,}/i
const TOKEN =
  /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[A-Z0-9]{16})\b|-----BEGIN [^-]*PRIVATE KEY-----|-----END [^-]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{8,}/i
const secret = (text) =>
  /(?:^|[\s，,。])(?:password|passwd|passcode|secret|token|api[_-]?key|private[_-]?key|cookie)\s*(?:[:=：]|是|为)\s*\S+/i.test(
    text,
  ) ||
  TOKEN.test(text) ||
  /(?:密码|口令|密钥|私钥|令牌)\s*(?:是|为|[:：=]|(?:已|已经)?(?:改为|改成|设为|设置为|更新为))\s*\S+/u.test(
    text,
  )

// 未闭合围栏后的内容不可信；围栏本身也不能作为候选值或仅截一部分再改写。
function visible(value) {
  let open = null
  let end = 0
  let out = ''
  for (const hit of value.matchAll(/^[ \t]*(`{3,}|~{3,})([^\n]*)$/gm)) {
    if (!open) {
      out += value.slice(end, hit.index)
      open = hit[1]
    } else if (hit[1][0] === open[0] && hit[1].length >= open.length && !hit[2].trim()) {
      out += '\n'
      open = null
    }
    end = hit.index + hit[0].length
  }
  return out + (open ? '' : value.slice(end))
}

const normalize = (value) =>
  typeof value !== 'string'
    ? ''
    : value
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDFFF])[\uDC00-\uDFFF]/g, '\uFFFD')
        .replace(/\r\n?|\u2028|\u2029/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
const one = (value) => normalize(value).replace(/\s+/gu, ' ').trim()

function validTitle(raw) {
  const key = one(raw)
  if (
    !key ||
    key.length > TITLE_LIMIT ||
    /[=＝:：]/u.test(key) ||
    /(?:密码|令牌|口令|密钥|私钥|password|secret|token|api[ _-]?key|cookie)/i.test(key)
  )
    return ''
  return key
}
function validBody(raw) {
  const text = raw.trim()
  if (
    !text ||
    text.length > TEXT_LIMIT ||
    secret(text) ||
    FUZZY.test(text) ||
    NEGATED.test(text) ||
    STOPPED.test(text)
  )
    return ''
  if (/[?？]|[吗呢]$|^(?:不|暂定|猜想|建议|待定|暂时|未定)|[，,；;：:、]$/.test(text)) return ''
  return text
}

const DECISION = /^(?:(?:最终)?(?:决策|决定)|最终方案)[：:]\s*(.*)$/u
const USER_DECISION = /^(?:(?:最终)?(?:决定|结论)|最终决定|已确认|确认)[：:]\s*(.*)$/u
const NAMED =
  /^(项目|产品|团队)?名称(?:（可改）)?\s*(?:最终|已经?|已)?(?:确定为|决定为|定为|定名为|敲定为|命名?为)\s*(.+)$/u
const PAIR = /^([^=：:＝\n]{1,32}?)\s*(?:=|＝|:|：)\s*([\s\S]+)$/u

function safePair(body) {
  const hit = PAIR.exec(body) || /^([^=＝:：]{1,32}?)(?:为|是)(.+)$/u.exec(body)
  if (!hit) return null
  const key = validTitle(hit[1])
  const text = validBody(hit[2])
  return key && text ? { key, text } : null
}

function userQuestion(question) {
  const out = []
  for (const row of visible(normalize(question)).split('\n')) {
    const explicit = USER_DECISION.exec(row.trim())
    const named = NAMED.exec(row.trim())
    const pair = explicit
      ? safePair(explicit[1])
      : named
        ? safePair((named[1] || '项目') + '名称=' + named[2])
        : null
    if (pair && !FUZZY.test(pair.key) && !NEGATED.test(pair.key) && !/[?？]/.test(pair.key))
      out.push({ ...pair, source: '用户原话' })
  }
  return out
}
function userAnswers(answers) {
  const out = []
  for (const item of Array.isArray(answers) ? answers : []) {
    const key = validTitle(item?.question)
    const text = validBody(visible(normalize(item?.answer)))
    if (key && text && !/^(好|好的|对|是的|可以|确认|同意|是|没问题|行)$/.test(text))
      out.push({ key, text, source: '用户确认' })
  }
  return out
}

function teamDecisions(steps) {
  const result = []
  for (const step of Array.isArray(steps) ? steps : []) {
    if (
      !step ||
      typeof step !== 'object' ||
      step.status !== '完成' ||
      step.superseded ||
      (step.stage && step.stage !== '修订') ||
      step.truncated !== false ||
      typeof step.text !== 'string' ||
      typeof step.name !== 'string'
    )
      continue
    const name = one(step.name)
    if (!name) continue
    for (const row of visible(normalize(step.text)).split('\n')) {
      const text = row.trim()
      const explicit = DECISION.exec(text)
      if (!explicit) continue
      if (FUZZY.test(text) || NEGATED.test(text) || secret(text)) continue
      const body = explicit[1]
      const found = safePair(body)
      if (found && !/(?:决定|决策)[：:]/.test(found.text)) result.push({ ...found, source: '成员：' + name })
    }
  }
  return result
}

const normalizedKey = (key) => key.normalize('NFKC').trim().toLowerCase()
const fromMember = (source) => source.startsWith('成员：')

export function extractCandidates({ question, answers, steps } = {}) {
  // 先处理用户原话和所有可用确认，后者的同标题覆盖前者；成员不能覆盖已有用户标题。
  const ordered = [...userQuestion(question ?? ''), ...userAnswers(answers), ...teamDecisions(steps)]
  const byKey = new Map()
  for (const item of ordered) {
    // 可见代码与截断正文不会再被取到；在这里再检查一次，以防不经提取器的输入。
    if (!validTitle(item.key) || !validBody(item.text) || !item.source || secret(item.text)) continue
    const id = normalizedKey(item.key)
    if (fromMember(item.source) && byKey.has(id)) continue
    byKey.set(id, item)
  }
  const users = [...byKey.values()].filter((entry) => !fromMember(entry.source))
  const members = [...byKey.values()].filter((entry) => fromMember(entry.source))
  return [...users, ...members].slice(0, LIMIT)
}
