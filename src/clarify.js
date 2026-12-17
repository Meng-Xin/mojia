const questionLimit = 300
const optionLimit = 4
const labelLimit = 60
const answerLimit = 800

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function codePointLength(value) {
  return Array.from(value).length
}

export async function askTeam(service, agent, signal, question, options = []) {
  if (signal?.aborted) throw new Error('团队确认已取消。')

  const text = cleanText(question)
  const questionLength = codePointLength(text)
  if (questionLength < 1 || questionLength > questionLimit) {
    throw new Error('团队确认的问题不能为空，且不能超过 300 字。')
  }

  if (!Array.isArray(options) || options.length > optionLimit) {
    throw new Error('团队确认的选项必须是不超过 4 个的列表。')
  }

  const labels = []
  for (const option of options) {
    const label = typeof option === 'string' ? option.trim() : ''
    if (/[\x00-\x1f\x7f]/.test(label)) throw new Error('选项不能包含控制字符。')
    if (!label) {
      throw new Error('团队确认的选项必须是非空字符串，内容不能为空。')
    }
    if (codePointLength(label) > labelLimit) {
      throw new Error('团队确认的每个选项不能超过 60 字。')
    }
    if (labels.includes(label)) {
      throw new Error('团队确认的选项不能重复。')
    }
    labels.push(label)
  }

  if (typeof service?.ask !== 'function') {
    throw new Error('当前环境不支持团队确认，无法向用户提问。')
  }

  const request = {
    agent,
    signal,
    questions: [
      {
        id: 'team',
        header: '团队确认',
        question: text,
        ...(labels.length > 0 ? { options: labels.map((label) => ({ label })) } : {}),
      },
    ],
  }

  let result
  try {
    result = await service.ask(request)
  } catch {
    if (signal?.aborted) {
      throw new Error('团队确认已取消。')
    }
    throw new Error('团队确认请求失败，请稍后重试。')
  }

  if (signal?.aborted) throw new Error('团队确认已取消。')

  const answer = Array.isArray(result?.answers)
    ? result.answers.find((entry) => entry && entry.id === 'team')
    : undefined
  if (!answer) {
    throw new Error('用户未提供团队确认的答案。')
  }

  const selected = answer.selected === undefined ? [] : answer.selected
  if (
    !Array.isArray(selected) ||
    new Set(selected).size !== selected.length ||
    selected.some((value) => typeof value !== 'string' || !labels.includes(value))
  ) {
    throw new Error('团队确认的选择无效。')
  }

  let custom
  if (answer.custom !== undefined && answer.custom !== null) {
    if (typeof answer.custom !== 'string') {
      throw new Error('团队确认的自由输入无效。')
    }
    custom = answer.custom.trim()
  }

  const hasCustom = typeof custom === 'string' && custom.length > 0
  if (selected.length === 0 && !hasCustom) {
    throw new Error('用户未提供团队确认的答案。')
  }

  const answerText =
    hasCustom && selected.length > 0
      ? `${selected.join('、')}：${custom}`
      : hasCustom
        ? custom
        : selected.join('、')
  if (codePointLength(answerText) > answerLimit) {
    throw new Error('团队确认的答案不能超过 800 字。')
  }

  return { question: text, answer: answerText }
}
