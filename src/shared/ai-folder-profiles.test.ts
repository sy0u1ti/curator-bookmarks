import assert from 'node:assert/strict'
import test from 'node:test'
import { buildProfiledAiFolderCandidates, createAiFolderProfileIndex, findSupportedFolder } from './ai-folder-profiles.js'
import { normalizeAiFolderDecision, toAiFolderCandidatePayload } from './ai-runtime.js'

const folders = ['net', 'social'].map(id => ({ id, title: '网络', path: '工具 / 网络', depth: 2 }))
const home = { title: 'X 首页', url: 'https://x.example/home' }
const member = (id: string, parentId: string, excerpt: string, url = 'https://fixture.example/pages/' + id) => ({
  id, parentId, url, title: '首页', excerpt, topics: []
})

test('同名同路径的两个目录分别以实际收藏解释，模型看不到成员网址', () => {
  const index = createAiFolderProfileIndex([
    member('ip', 'net', '查询公网 IP、运营商及地址归属地'),
    member('dns', 'net', '检测 DNS 泄漏'), member('friends', 'social', '关注朋友、浏览动态和发布短消息')
  ])
  const candidates = buildProfiledAiFolderCandidates(folders, index, home)
  const byId = new Map(candidates.map(candidate => [candidate.folderId, toAiFolderCandidatePayload(candidate)]))
  const network = JSON.stringify(byId.get('net')?.member_profile)
  const social = JSON.stringify(byId.get('social')?.member_profile)
  assert.match(network, /DNS/)
  assert.match(network, /地址归属地/)
  assert.doesNotMatch(network, /朋友|\/pages\//)
  assert.match(social, /发布短消息/)
  assert.doesNotMatch(social, /DNS/)
})

test('每条可用书签都参与归纳，发送的正文例子数量有上限', () => {
  const members = Array.from({ length: 80 }, (_, pos) => member(String(pos), 'net', pos < 12 ? '早期阅读收藏' : 'DNS 查询工具和公网地址检测'))
  const [result] = buildProfiledAiFolderCandidates(folders, createAiFolderProfileIndex(members), home)
  assert.equal(result.memberProfile.bookmark_count, 80)
  assert.equal(result.memberProfile.content_count, 80)
  assert.ok(result.memberProfile.topics.includes('dns'))
  assert.ok(result.memberProfile.examples.length < 5)
  assert.match(JSON.stringify(result.memberProfile.examples), /公网地址/)
})

test('当前待分书签及其同址副本不会替自己证明目录合适', () => {
  const index = createAiFolderProfileIndex([
    member('being-edited', 'net', '旧地址上的社交时间线'), member('copy', 'social', '关注好友的时间线', home.url),
    member('real', 'net', 'IP 地址查询'), member('unread', 'social', '')
  ])
  const candidates = buildProfiledAiFolderCandidates(folders, index, { ...home, id: 'being-edited' })
  assert.doesNotMatch(JSON.stringify(candidates), /时间线/)
  assert.equal(candidates.find(result => result.folderId === 'net')?.memberProfile.content_count, 1)
  const fallback = candidates.find(result => result.folderId === 'social')?.memberProfile
  assert.equal(fallback.bookmark_count, 1)
  assert.equal(fallback.content_count, 0)
  assert.equal(fallback.examples[0].excerpt, undefined)
})

test('先比较内容再限制候选数量，后面的浅层目录也能入选', () => {
  const others = Array.from({ length: 350 }, (_, pos) => ({ id: 'folder' + pos, path: '很深 / 目录 / ' + pos, title: '收集', depth: 4 }))
  const index = createAiFolderProfileIndex([member('page', 'net', 'IP 检测、DNS 泄漏、地址归属地')])
  const [best] = buildProfiledAiFolderCandidates([...others, ...folders], index, {
    title: '首页', url: 'https://new.example/', mainText: '检测公网 IP 和 DNS 泄漏', limit: 1
  })
  assert.equal(best.folderId, 'net')
})

test('模型明确要求人工确认时，即使兼容字段提到现有路径也不会变成移动建议', () => {
  const candidates = buildProfiledAiFolderCandidates(folders, createAiFolderProfileIndex([]), home)
  const decision = normalizeAiFolderDecision({ kind: 'manual_review', reason: '没有同用途的内容' }, candidates, '工具 / 网络')
  assert.equal(decision.kind, 'manual_review')
  assert.equal(decision.folderId, '')
  assert.equal(decision.folderPath, '')
  assert.equal(normalizeAiFolderDecision(null, candidates, '工具 / 网络').kind, 'manual_review')
})

test('同一视频服务跟随用户已有分类，目录名称、顺序和模型打分不能代替实际收藏', () => {
  const choices = [{ id: 'tools', title: '工具' }, { id: 'media', title: '媒体' }]
  const page = { title: '在线压缩视频', url: 'https://video.example/convert', mainText: 'MP4 压缩，视频剪辑和转码，转换视频格式' }
  const similar = '在线压缩视频，MP4 转码，剪辑与格式转换'
  const unrelated = '最近新闻，财经资讯，报纸杂志'
  for (const preferred of ['tools', 'media']) {
    const other = preferred === 'tools' ? 'media' : 'tools'
    const profile = createAiFolderProfileIndex([
      member('video', preferred, similar), member('news', other, unrelated), member('self', other, similar, page.url)
    ])
    const ranked = buildProfiledAiFolderCandidates(choices, profile, page)
    assert.equal(ranked[0].folderId, preferred)
    assert.equal(findSupportedFolder(ranked), preferred)
    assert.equal(findSupportedFolder([...ranked].reverse()), preferred)
    assert.ok(!('support' in toAiFolderCandidatePayload(ranked[0])))
  }
  for (const excerpts of [[similar, similar], [unrelated, unrelated], ['视频', ''], ['', '']]) {
    const profile = createAiFolderProfileIndex(choices.map((folder, index) => member(folder.id, folder.id, excerpts[index], page.url + index)))
    const ranked = buildProfiledAiFolderCandidates(choices, profile, page)
    assert.equal(findSupportedFolder(ranked), '')
  }
  const generic = createAiFolderProfileIndex([member('other', 'tools', '在线免费，支持下载')])
  assert.equal(findSupportedFolder(buildProfiledAiFolderCandidates(choices, generic, { ...page, mainText: '在线免费，支持下载' })), '')
  const alternatives = [5, 4].map((score, index) => ({
    folderId: choices[index].id, title: choices[index].title, folderPath: choices[index].title, depth: 1,
    support: { terms: 3, score }, memberProfile: { bookmark_count: 2, content_count: 2, topics: [], examples: [] }
  }))
  assert.equal(findSupportedFolder(alternatives), '')
  assert.equal(findSupportedFolder(alternatives.reverse()), '')
})

test('BM25 与 IDF 区分稀有特征词与跨目录通用词，且避免大目录被小目录偶然命中误压', () => {
  const manyFolders = [
    { id: 'rust', title: '系统编程', path: '开发 / 系统编程', depth: 2 },
    { id: 'misc', title: '杂项', path: '收集 / 杂项', depth: 2 },
    { id: 'web', title: '前端', path: '开发 / 前端', depth: 2 },
    { id: 'ops', title: '运维', path: '开发 / 运维', depth: 2 }
  ]
  const evidence = [
    // Large curated Rust folder (20 bookmarks, 10 mention tokio/async, all share generic "github guide")
    ...Array.from({ length: 20 }, (_, idx) =>
      member(`rust-${idx}`, 'rust', idx < 10 ? 'github guide tokio async runtime rust' : 'github guide cargo crates rust')
    ),
    // Tiny folder (2 bookmarks) with 1 incidental mention of tokio
    member('misc-0', 'misc', 'github guide random note tokio'),
    member('misc-1', 'misc', 'github guide recipe café'),
    // Sibling folders sharing ubiquitous "github guide"
    member('web-0', 'web', 'github guide react hooks'),
    member('ops-0', 'ops', 'github guide docker compose')
  ]
  const index = createAiFolderProfileIndex(evidence)
  const ranked = buildProfiledAiFolderCandidates(manyFolders, index, {
    title: 'Tokio Async Guide',
    url: 'https://tokio.rs/tutorial',
    mainText: 'github guide tokio async runtime'
  }, undefined, true)

  assert.equal(ranked[0].folderId, 'rust')
  assert.equal(findSupportedFolder(ranked), 'rust')
  // Distinctive topics ("rust", "tokio") should outrank cross-folder ubiquitous words ("github", "guide")
  const rustTopics = ranked[0].memberProfile?.topics || []
  assert.ok(rustTopics.indexOf('rust') < rustTopics.indexOf('github'))
  // Diacritic folding matches "café" with "cafe"
  const cafeRanked = buildProfiledAiFolderCandidates(manyFolders, index, {
    title: 'Cafe Recipe',
    url: 'https://coffee.example/brew',
    mainText: 'cafe recipe espresso'
  })
  assert.equal(cafeRanked[0].folderId, 'misc')
})
