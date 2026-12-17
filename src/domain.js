// The same validator runs at the editor boundary and again in the Host.
const fail = (msg) => {
  throw new Error(msg)
}
function field(value, label, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit) fail(label + '应为不超过 ' + limit + ' 个字符的文本')
  const s = value.trim()
  if (required && !s) fail('请填写' + label)
  return s
}
function key(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value)) fail('无效的成员或团队编号')
  return value
}
function name(value) {
  const s = field(value, '名称', 32, true)
  if (/[\x00-\x1f]/.test(s)) fail('名称不能换行')
  return s
}
export function unique(items, label) {
  if (!Array.isArray(items) || new Set(items).size !== items.length) fail(label + '不能重复')
  return items
}
function picks(values, label, pattern) {
  if (unique(values, label).length > 32) fail(label + '最多选 32 项')
  return values.map((v) => {
    if (typeof v !== 'string' || !pattern.test(v)) fail(label + '格式有误：请填写宿主中已配置的名称')
    return v
  })
}
export function member(value) {
  const { id, avatar, description, prompt, skills, mcp, model } = value
  const selection =
    model === null
      ? null
      : {
          provider: field(model.provider, '模型提供方', 128, true),
          model: field(model.model, '模型标识', 200, true),
        }
  return {
    id: key(id),
    name: name(value.name),
    avatar: field(avatar, '头像', 12),
    description: field(description, '成员描述', 300, true),
    prompt: field(prompt, '角色指令', 8000),
    skills: picks(skills, 'Skill', /^[\p{L}\p{N}_.:-]{1,96}$/u),
    mcp: picks(mcp, 'MCP 服务', /^(?!.*__)[a-zA-Z0-9_-]{1,32}$/),
    model: selection,
  }
}
export function snapshot(team) {
  if (!Array.isArray(team.members) || !team.members.length || team.members.length > 12)
    fail('请选择 1 至 12 位成员')
  const members = team.members.map(member)
  const ids = unique(
    members.map((m) => m.id),
    '团队成员',
  )
  unique(
    members.map((m) => m.name),
    '成员名称',
  )
  if (team.lead !== null && !ids.includes(team.lead)) fail('负责人必须是本团队成员')
  let acceptance
  if (team.acceptance !== undefined) {
    const a = team.acceptance
    if (!['leader', 'auto', 'off'].includes(a?.mode)) fail('请选择交付验收方式')
    const { reviewer = null, retries = 1 } = a
    if (reviewer !== null && (reviewer === team.lead || !ids.includes(reviewer)))
      fail('验收成员必须是负责人以外的团队成员')
    if (![0, 1, 2].includes(retries)) fail('最多返工应为 0 至 2 次')
    acceptance = { mode: a.mode, reviewer, retries }
  }
  if (team.parallelism !== undefined && ![1, 2, 3].includes(team.parallelism)) fail('最大并行人数应为 1 至 3')
  return {
    id: key(team.id),
    name: name(team.name),
    goal: field(team.goal, '团队说明', 1000),
    guide: field(team.guide, '协作建议', 2000),
    lead: team.lead,
    ...(acceptance ? { acceptance } : {}),
    ...(team.parallelism === undefined ? {} : { parallelism: team.parallelism }),
    members,
  }
}
export function expand(team, members) {
  const selected = team.members.map((id) => members.find((m) => m.id === id))
  if (selected.some((m) => !m)) fail('有成员已不存在，请重新选择')
  return snapshot({ ...team, members: selected })
}
export function library(data) {
  if (data?.version !== 1 || !Array.isArray(data.members) || !Array.isArray(data.teams))
    fail('无法读取本地配置，请检查数据版本')
  const members = data.members.map((value) => {
    const entry = member(value)
    if (value.photo !== undefined) {
      if (
        typeof value.photo !== 'string' ||
        value.photo.length > 32768 ||
        !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value.photo)
      )
        fail('头像格式无效')
      entry.photo = value.photo
    }
    return entry
  })
  const teams = data.teams.map((t) => {
    const checked = expand(t, members)
    return {
      ...checked,
      members: checked.members.map((m) => m.id),
      example: t.example === true,
    }
  })
  for (const entries of [members, teams]) {
    unique(
      entries.map((i) => i.id),
      '编号',
    )
    unique(
      entries.map((i) => i.name),
      '名称',
    )
  }
  return { version: 1, teams, members }
}
export function remove(data, group, id) {
  if (group === 'members') {
    const using = data.teams.find((t) => t.members.includes(id))
    if (using) fail('请先从「' + using.name + '」移除这位成员')
  }
  return library({
    ...data,
    [group]: data[group].filter((row) => row.id !== id),
  })
}
export function seed() {
  const members = [
    [
      'product',
      '小雨',
      '雨',
      '产品经理 · 梳理需求与验收标准',
      '先明确用户要解决的问题，区分必要功能与可选改进，给出可验证的验收条件。',
    ],
    [
      'dev',
      '阿杰',
      '杰',
      '开发工程师 · 设计方案与实现',
      '按需求给出尽量小的改动方案。收到复核意见时回应具体反例，说明修改和未验证项。',
    ],
    [
      'qa',
      '小白',
      '白',
      '测试工程师 · 复核结果与边界条件',
      '从用户角度独立复核，优先找出可复现的反例。明确区分已执行的测试和测试建议。',
    ],
  ].map(([id, name, avatar, description, prompt]) => ({
    id,
    name,
    avatar,
    description,
    prompt,
    model: null,
    skills: [],
    mcp: [],
  }))
  return library({
    version: 1,
    members,
    teams: [
      {
        id: 'example',
        name: '墨家',
        goal: '从产品需求到开发方案，必要时请测试成员独立复核。',
        guide: '',
        example: true,
        members: members.map((m) => m.id),
        lead: null,
      },
    ],
  })
}
export function leader(team) {
  return team.members.find((m) => m.id === team.lead)
}
export function roster(team) {
  return team.members
    .filter((m) => m.id !== team.lead)
    .map(({ id, name, description, skills, mcp }) => ({
      id,
      name,
      description,
      skills,
      mcp,
    }))
}
