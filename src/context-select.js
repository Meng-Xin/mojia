const words = (query) =>
  (String(query).match(/[a-z0-9_]+|[\p{Script=Han}]+/giu) || []).map((s) => s.toLowerCase())

function tokens(value) {
  const set = new Set()
  for (const word of words(value.slice(0, 4000))) {
    if (!/^\p{Script=Han}/u.test(word)) {
      set.add(word)
      continue
    }
    const chars = Array.from(word)
    for (let i = 1; i < chars.length; i++) set.add(chars[i - 1] + chars[i])
  }
  return set
}
export function selectContext(items, query, budget = 1800) {
  if (!Number.isSafeInteger(budget) || budget <= 0) return ''
  const wanted = tokens(String(query))
  const latest = new Map()
  for (const item of items) {
    const prev = latest.get(item.key)
    if (!prev || item.turn >= prev.turn) latest.set(item.key, item)
  }
  return [...latest.values()]
    .map((item) => {
      const score = [...tokens(item.key + ' ' + item.text)].filter((t) => wanted.has(t)).length
      return { item, score, rank: item.pinned ? 0 : item.kind === 'fact' ? 1 : score ? 2 : 3 }
    })
    .filter((row) => row.rank < 3)
    .sort((a, b) => a.rank - b.rank || b.score - a.score || b.item.turn - a.item.turn)
    .reduce((lines, { item }) => {
      const line = JSON.stringify({ key: item.key, turn: item.turn, text: item.text })
      const size = line.length + (lines.length ? 1 : 0)
      if (budget >= 0 && size <= budget) {
        lines.push(line)
        budget -= size
      }
      return lines
    }, [])
    .join('\n')
}
