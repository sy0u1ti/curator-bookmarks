import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  TRACKING_PARAM_EXACT_SET,
  cleanTrackingUrl,
  loadAutoCleanOnCreateEnabled,
  saveAutoCleanOnCreateEnabled,
  scanBookmarksForTrackingUrls
} from './url-cleaner.js'

test('TRACKING_PARAM_EXACT_SET includes safe tracking params and excludes functional params', () => {
  const expectedTrackingParams = [
    'fbclid',
    'gclid',
    'dclid',
    'gbraid',
    'wbraid',
    'msclkid',
    'twclid',
    'ttclid',
    'yclid',
    'igshid',
    'mc_cid',
    'mc_eid',
    'mkt_tok',
    '_hsenc',
    '_hsmi',
    'hsctatracking',
    'oly_anon_id',
    'oly_enc_id',
    'vero_id',
    'wickedid',
    'x_from',
    'ref_src',
    'ref_url',
    'trk',
    'trkcampaign',
    'sc_campaign',
    'sc_channel',
    'sc_content',
    'sc_medium',
    'sc_outcome',
    'sc_geo',
    'sc_country',
    '_openstat',
    'guccounter',
    'guce_referrer',
    'guce_referrer_sig',
    's_cid',
    'icid',
    'ncid',
    'sr_share'
  ]

  for (const paramName of expectedTrackingParams) {
    assert.equal(TRACKING_PARAM_EXACT_SET.has(paramName), true, `missing ${paramName}`)
  }

  const functionalParams = [
    'id',
    'v',
    't',
    'q',
    's',
    'p',
    'page',
    'tab',
    'list',
    'code',
    'state',
    'token',
    'redirect',
    'next',
    'lang',
    'sort',
    'filter',
    'ref',
    'mid',
    'p_id',
    'up_id',
    'bbid',
    'buvid',
    'spm',
    'share_source'
  ]

  for (const functionalParam of functionalParams) {
    assert.equal(
      TRACKING_PARAM_EXACT_SET.has(functionalParam),
      false,
      `functional param must never be in exact set: ${functionalParam}`
    )
  }
})

test('cleanTrackingUrl removes global and prefix tracking params while preserving order, encoding, port, and hash', () => {
  const originalUrl =
    'https://docs.example.com:8443/guide/setup?tab=api&utm_source=newsletter&q=hello%20world&FBCLID=abc123&hsa_acc=99&pk_campaign=spring&mtm_medium=social&sort=asc&flag#section-2'
  const result = cleanTrackingUrl(originalUrl)

  assert.equal(result.originalUrl, originalUrl)
  assert.equal(
    result.cleanedUrl,
    'https://docs.example.com:8443/guide/setup?tab=api&q=hello%20world&sort=asc&flag#section-2'
  )
  assert.equal(result.changed, true)
  assert.deepEqual(result.removedParams, [
    'utm_source',
    'FBCLID',
    'hsa_acc',
    'pk_campaign',
    'mtm_medium'
  ])
})

test('cleanTrackingUrl drops query separator cleanly when all params are tracking', () => {
  const originalUrl = 'https://example.com/article?utm_medium=email&gclid=xyz#comments'
  const result = cleanTrackingUrl(originalUrl)

  assert.equal(result.cleanedUrl, 'https://example.com/article#comments')
  assert.equal(result.changed, true)
  assert.deepEqual(result.removedParams, ['utm_medium', 'gclid'])
})

test('cleanTrackingUrl enforces host-specific rules conservatively', () => {
  const youtubeResult = cleanTrackingUrl(
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123&si=shareid&pp=abc&feature=youtu.be'
  )
  assert.equal(
    youtubeResult.cleanedUrl,
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123'
  )
  assert.deepEqual(youtubeResult.removedParams, ['si', 'pp', 'feature'])

  const youtuBeResult = cleanTrackingUrl('https://youtu.be/dQw4w9WgXcQ?si=token&t=15')
  assert.equal(youtuBeResult.cleanedUrl, 'https://youtu.be/dQw4w9WgXcQ?t=15')
  assert.deepEqual(youtuBeResult.removedParams, ['si'])

  const ytMusicResult = cleanTrackingUrl(
    'https://music.youtube.com/watch?v=song1&si=abc&feature=share'
  )
  assert.equal(ytMusicResult.cleanedUrl, 'https://music.youtube.com/watch?v=song1')
  assert.deepEqual(ytMusicResult.removedParams, ['si', 'feature'])

  const spotifyResult = cleanTrackingUrl(
    'https://open.spotify.com/track/123?si=abcdef&context=playlist'
  )
  assert.equal(spotifyResult.cleanedUrl, 'https://open.spotify.com/track/123?context=playlist')
  assert.deepEqual(spotifyResult.removedParams, ['si'])

  const unrelatedSiResult = cleanTrackingUrl('https://example.org/search?si=keep&feature=keep')
  assert.equal(unrelatedSiResult.changed, false)

  const xStatusResult = cleanTrackingUrl(
    'https://x.com/curator/status/123456789?s=20&t=xyz987&lang=en'
  )
  assert.equal(xStatusResult.cleanedUrl, 'https://x.com/curator/status/123456789?lang=en')
  assert.deepEqual(xStatusResult.removedParams, ['s', 't'])

  const twitterStatusResult = cleanTrackingUrl(
    'https://mobile.twitter.com/i/web/status/999?s=46&t=abc'
  )
  assert.equal(twitterStatusResult.cleanedUrl, 'https://mobile.twitter.com/i/web/status/999')
  assert.deepEqual(twitterStatusResult.removedParams, ['s', 't'])

  const xSearchResult = cleanTrackingUrl('https://x.com/search?q=bookmarks&s=live&t=recent')
  assert.equal(xSearchResult.changed, false)
  assert.equal(xSearchResult.cleanedUrl, 'https://x.com/search?q=bookmarks&s=live&t=recent')

  const bilibiliResult = cleanTrackingUrl(
    'https://www.bilibili.com/video/BV1test?p=2&t=30&seid=1&from=search&plat_id=1&share_from=copy&spm_id_from=333.1&vd_source=aaa&mid=99&buvid=xyz&share_source=copy_web&unique_k=abc'
  )
  assert.equal(bilibiliResult.cleanedUrl, 'https://www.bilibili.com/video/BV1test?p=2&t=30')
  assert.deepEqual(bilibiliResult.removedParams, [
    'seid',
    'from',
    'plat_id',
    'share_from',
    'spm_id_from',
    'vd_source',
    'mid',
    'buvid',
    'share_source',
    'unique_k'
  ])

  const b23Result = cleanTrackingUrl('https://b23.tv/abc123?p_id=7&up_id=8&share_medium=iphone&t=12')
  assert.equal(b23Result.cleanedUrl, 'https://b23.tv/abc123?t=12')
  assert.deepEqual(b23Result.removedParams, ['p_id', 'up_id', 'share_medium'])

  const taobaoResult = cleanTrackingUrl('https://item.taobao.com/item.htm?id=12345&spm=a21wu.10013406')
  assert.equal(taobaoResult.cleanedUrl, 'https://item.taobao.com/item.htm?id=12345')
  assert.deepEqual(taobaoResult.removedParams, ['spm'])

  const amazonResult = cleanTrackingUrl(
    'https://www.amazon.co.jp/dp/B08TEST?tag=aff-20&ref_=sr_1_1&pd_rd_r=1&pd_rd_w=2&pd_rd_wg=3&pf_rd_r=4&pf_rd_p=5&pf_rd_m=6&pf_rd_s=7&pf_rd_t=8&pf_rd_i=9&psc=1&qid=12345&sr=8-1&th=1'
  )
  assert.equal(amazonResult.cleanedUrl, 'https://www.amazon.co.jp/dp/B08TEST?psc=1&th=1')
  assert.equal(amazonResult.removedParams.length, 13)

  const preservedUrls = [
    'https://www.google.com/maps/d/viewer?mid=1abc&ll=1,2',
    'https://shop.example.com/item?p_id=42',
    'https://www.amazon.com/dp/B0123456?psc=1',
    'https://news.example.org/post?spm=keep&share_token=keep&up_id=3'
  ]
  for (const preservedUrl of preservedUrls) {
    const preservedResult = cleanTrackingUrl(preservedUrl)
    assert.equal(preservedResult.changed, false, `must not strip functional params: ${preservedUrl}`)
    assert.equal(preservedResult.cleanedUrl, preservedUrl)
  }
  assert.equal(AUTO_CLEAN_ON_CREATE_STORAGE_KEY, 'curatorAutoCleanUrlOnCreate')
  assert.equal(typeof loadAutoCleanOnCreateEnabled, 'function')
  assert.equal(typeof saveAutoCleanOnCreateEnabled, 'function')

  const nonAmazonTagResult = cleanTrackingUrl('https://stackoverflow.com/questions?tag=typescript')
  assert.equal(nonAmazonTagResult.changed, false)

  const zhihuResult = cleanTrackingUrl(
    'https://www.zhihu.com/question/42?utm_psn=1&utm_oi=2&utm_id=3&sort=created'
  )
  assert.equal(zhihuResult.cleanedUrl, 'https://www.zhihu.com/question/42?sort=created')
  assert.deepEqual(zhihuResult.removedParams, ['utm_psn', 'utm_oi', 'utm_id'])
})

test('cleanTrackingUrl gracefully ignores non-HTTP, hash-only, clean, and malformed URLs', () => {
  const untouchedUrls = [
    'chrome://bookmarks/?utm_source=test',
    'javascript:void(0)?utm_source=test',
    'file:///Users/dev/index.html?fbclid=1',
    'mailto:team@example.com?utm_source=email',
    'https://example.com/#/route?utm_source=hash-route',
    'https://example.com/search?id=1&v=2&t=3&q=4&s=5&p=6&page=7&tab=8&list=9&code=10&state=11&token=12&redirect=/home&next=/a&lang=en&sort=new&filter=all&ref=docs',
    'not a valid url',
    ''
  ]

  for (const rawUrl of untouchedUrls) {
    const result = cleanTrackingUrl(rawUrl)
    assert.deepEqual(result, {
      originalUrl: rawUrl,
      cleanedUrl: rawUrl,
      changed: false,
      removedParams: []
    })
  }
})

test('scanBookmarksForTrackingUrls returns only bookmarks whose URLs changed', () => {
  const candidates = scanBookmarksForTrackingUrls([
    {
      id: 'bm-1',
      title: 'Clean docs',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/URL?page=1',
      path: 'Dev / Docs'
    },
    {
      id: 'bm-2',
      title: 'Tracked post',
      url: 'https://blog.example.com/post?id=9&utm_source=rss&fbclid=xyz',
      path: 'Reading'
    },
    {
      id: 'bm-3',
      title: 'No path tracked',
      url: 'https://open.spotify.com/album/abc?si=12345'
    }
  ])

  assert.deepEqual(candidates, [
    {
      bookmarkId: 'bm-2',
      title: 'Tracked post',
      path: 'Reading',
      originalUrl: 'https://blog.example.com/post?id=9&utm_source=rss&fbclid=xyz',
      cleanedUrl: 'https://blog.example.com/post?id=9',
      removedParams: ['utm_source', 'fbclid']
    },
    {
      bookmarkId: 'bm-3',
      title: 'No path tracked',
      path: '',
      originalUrl: 'https://open.spotify.com/album/abc?si=12345',
      cleanedUrl: 'https://open.spotify.com/album/abc',
      removedParams: ['si']
    }
  ])
})

test('scanBookmarksForTrackingUrls flags existing-bookmark duplicate conflicts and same-batch collisions', () => {
  const candidates = scanBookmarksForTrackingUrls([
    {
      id: 'bm-clean-existing',
      title: 'Existing clean article',
      url: 'https://example.com/article?id=42',
      path: 'Reading'
    },
    {
      id: 'bm-conflicts-existing',
      title: 'Tracked duplicate of existing',
      url: 'https://EXAMPLE.com:443/article?id=42&utm_source=newsletter',
      path: 'Inbox'
    },
    {
      id: 'bm-batch-first',
      title: 'Batch collision A',
      url: 'https://docs.example.org/guide?utm_source=a',
      path: 'Dev'
    },
    {
      id: 'bm-batch-second',
      title: 'Batch collision B',
      url: 'https://docs.example.org/guide?utm_source=b',
      path: 'Dev'
    }
  ])

  assert.equal(candidates.length, 3)
  assert.equal(candidates[0]?.bookmarkId, 'bm-conflicts-existing')
  assert.equal(candidates[0]?.duplicateConflict, 'existing')
  assert.equal(candidates[1]?.bookmarkId, 'bm-batch-first')
  assert.equal(candidates[1]?.duplicateConflict, undefined)
  assert.equal(candidates[2]?.bookmarkId, 'bm-batch-second')
  assert.equal(candidates[2]?.duplicateConflict, 'batch')
})

test('cleanTrackingUrl unwraps known outbound tracking redirects safely and cleans target params', () => {
  const zhihuJump = cleanTrackingUrl(
    'https://link.zhihu.com/?target=https%3A%2F%2Fdocs.example.com%2Fguide%3Futm_source%3Dzhihu%26tab%3Dapi'
  )
  assert.equal(zhihuJump.changed, true)
  assert.equal(zhihuJump.unwrappedRedirect, true)
  assert.equal(zhihuJump.cleanedUrl, 'https://docs.example.com/guide?tab=api')
  assert.deepEqual(zhihuJump.removedParams, ['redirect:link.zhihu.com', 'utm_source'])

  const googleJump = cleanTrackingUrl(
    'https://www.google.com/url?q=https%3A%2F%2Fexample.org%2Fpost%3Ffbclid%3D999&sa=D'
  )
  assert.equal(googleJump.cleanedUrl, 'https://example.org/post')
  assert.equal(googleJump.unwrappedRedirect, true)

  const nestedJump = cleanTrackingUrl(
    'https://l.facebook.com/l.php?u=https%3A%2F%2Flink.juejin.cn%2F%3Ftarget%3Dhttps%253A%252F%252Fweb.dev%252Fperf%253F_gl%253D1'
  )
  assert.equal(nestedJump.cleanedUrl, 'https://web.dev/perf')
  assert.deepEqual(nestedJump.removedParams, ['redirect:l.facebook.com', 'redirect:link.juejin.cn', '_gl'])

  // Never unwrap unsafe or relative redirect targets
  const unsafeJump = cleanTrackingUrl('https://link.zhihu.com/?target=javascript%3Aalert(1)')
  assert.equal(unsafeJump.changed, false)
  assert.equal(unsafeJump.cleanedUrl, 'https://link.zhihu.com/?target=javascript%3Aalert(1)')
})

test('cleanTrackingUrl cleans Amazon path /ref= segments and WeChat, Xiaohongshu, Reddit, and Brave rules', () => {
  const amazonPathOnly = cleanTrackingUrl('https://www.amazon.com/dp/B08N5WRWNW/ref=sr_1_1')
  assert.equal(amazonPathOnly.changed, true)
  assert.equal(amazonPathOnly.cleanedUrl, 'https://www.amazon.com/dp/B08N5WRWNW')
  assert.deepEqual(amazonPathOnly.removedParams, ['path:ref'])

  const wechat = cleanTrackingUrl(
    'https://mp.weixin.qq.com/s?__biz=MzA1&mid=123&idx=1&sn=abc&chksm=999&scene=21&wx_header=3#wechat_redirect'
  )
  assert.equal(
    wechat.cleanedUrl,
    'https://mp.weixin.qq.com/s?__biz=MzA1&mid=123&idx=1&sn=abc#wechat_redirect'
  )
  assert.deepEqual(wechat.removedParams, ['chksm', 'scene', 'wx_header'])

  const xhs = cleanTrackingUrl(
    'https://www.xiaohongshu.com/explore/abc123?xsec_token=KEEP_ME&xsec_source=pc_feed&xhsshare=CopyLink&appuid=77'
  )
  assert.equal(xhs.cleanedUrl, 'https://www.xiaohongshu.com/explore/abc123?xsec_token=KEEP_ME')
  assert.deepEqual(xhs.removedParams, ['xsec_source', 'xhsshare', 'appuid'])

  const reddit = cleanTrackingUrl(
    'https://www.reddit.com/r/typescript/comments/xyz/title/?context=3&share_id=abc&rdt_cid=def'
  )
  assert.equal(reddit.cleanedUrl, 'https://www.reddit.com/r/typescript/comments/xyz/title/?context=3')
  assert.deepEqual(reddit.removedParams, ['share_id', 'rdt_cid'])

  const globalClearUrls = cleanTrackingUrl(
    'https://example.com/blog?page=2&_gl=1*abc&epik=dj0y&igsh=xyz&li_fat_id=123&stm_source=mail&at_medium=rss'
  )
  assert.equal(globalClearUrls.cleanedUrl, 'https://example.com/blog?page=2')
  assert.deepEqual(globalClearUrls.removedParams, ['_gl', 'epik', 'igsh', 'li_fat_id', 'stm_source', 'at_medium'])
})
