import { RSSProcessor } from '../rss-processor'
import RSSParser from 'rss-parser'
import { Translator } from '../translator'
import {
  FetchTimeoutError,
  RedirectError,
  ResponseTooLargeError,
  safeFetchText,
  UnsafeUrlError,
} from '../safe-fetch'

jest.mock('rss-parser')
jest.mock('../translator')
// Keep the real error classes and mock only the fetch function
jest.mock('../safe-fetch', () => ({
  ...jest.requireActual<typeof import('../safe-fetch')>('../safe-fetch'),
  safeFetchText: jest.fn(),
}))

const mockRSSParser = RSSParser as jest.MockedClass<typeof RSSParser>
const mockTranslator = Translator as jest.MockedClass<typeof Translator>
const mockSafeFetchText = safeFetchText as jest.MockedFunction<
  typeof safeFetchText
>

const createMockFeed = () => ({
  title: 'Test Feed',
  description: 'Test Description',
  link: 'https://example.com',
  language: 'en',
  lastBuildDate: '2023-01-01T00:00:00Z',
  items: [
    {
      title: 'Item 1 Title',
      link: 'https://example.com/item1',
      content: 'Item 1 content',
      pubDate: '2023-01-01T00:00:00Z',
      guid: 'item1',
    },
    {
      title: 'Item 2 Title',
      link: 'https://example.com/item2',
      contentEncoded: '<p>Item 2 content encoded</p>',
      summary: 'Item 2 summary',
      pubDate: '2023-01-02T00:00:00Z',
      guid: 'item2',
      creator: 'Author Name',
    },
  ],
})

describe('RSSProcessor', () => {
  let rssProcessor: RSSProcessor
  let mockParserInstance: jest.Mocked<RSSParser>
  let mockTranslatorInstance: jest.Mocked<Translator>

  beforeEach(() => {
    mockParserInstance = {
      parseString: jest.fn(),
    } as any
    mockTranslatorInstance = {
      translateBatch: jest.fn(),
    } as any

    mockRSSParser.mockImplementation(() => mockParserInstance)
    mockTranslator.mockImplementation(() => mockTranslatorInstance)

    rssProcessor = new RSSProcessor('https://example.com/gas')
    jest.clearAllMocks()
    mockSafeFetchText.mockResolvedValue('<rss>fetched body</rss>')
  })

  const processFeedWithItems = async (items: Record<string, unknown>[]) => {
    mockParserInstance.parseString.mockResolvedValue({
      title: 'Guid Feed',
      items,
    })
    mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())
    return rssProcessor.processRSSFeed(
      'https://example.com/feed.xml',
      'en',
      'ja'
    )
  }

  describe('processRSSFeed request budget', () => {
    afterEach(() => {
      jest.restoreAllMocks()
    })

    it.each([
      { elapsedMs: 0, expectedTimeoutMs: 25_000 },
      { elapsedMs: 2000, expectedTimeoutMs: 25_000 },
      { elapsedMs: 5000, expectedTimeoutMs: 22_000 },
      { elapsedMs: 27_000, expectedTimeoutMs: 0 },
      { elapsedMs: 40_000, expectedTimeoutMs: 0 },
    ])(
      'should give GAS $expectedTimeoutMs ms when $elapsedMs ms have elapsed before translating',
      async ({ elapsedMs, expectedTimeoutMs }) => {
        mockParserInstance.parseString.mockResolvedValue(createMockFeed())
        mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())
        jest
          .spyOn(Date, 'now')
          .mockReturnValueOnce(1_000_000)
          .mockReturnValueOnce(1_000_000 + elapsedMs)

        await rssProcessor.processRSSFeed(
          'https://example.com/feed.xml',
          'en',
          'ja'
        )

        // eslint-disable-next-line @typescript-eslint/unbound-method
        expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
          expect.any(Array),
          'en',
          'ja',
          expectedTimeoutMs
        )
      }
    )
  })

  describe('processRSSFeed', () => {
    it('should process RSS feed successfully with translations', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      const mockTranslations = new Map([
        ['feed-title', 'テストフィード'],
        ['feed-description', 'テスト説明'],
        ['item-0-title', 'アイテム1タイトル'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-title', 'アイテム2タイトル'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        false
      )

      expect(result).toBeDefined()
      expect(result).toContain('テストフィード')
      expect(result).toContain('テスト説明')
      expect(result).toContain('アイテム1タイトル')
      expect(result).toContain('アイテム2タイトル')
      expect(mockSafeFetchText).toHaveBeenCalledWith(
        'https://example.com/feed.xml'
      )
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockParserInstance.parseString).toHaveBeenCalledWith(
        '<rss>fetched body</rss>'
      )
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'feed-title', text: 'Test Feed' },
          { id: 'feed-description', text: 'Test Description' },
          { id: 'item-0-title', text: 'Item 1 Title' },
          { id: 'item-0-content', text: 'Item 1 content' },
          { id: 'item-1-title', text: 'Item 2 Title' },
          { id: 'item-1-content', text: '<p>Item 2 content encoded</p>' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should handle empty feed items', async () => {
      const emptyFeed = {
        title: 'Empty Feed',
        description: 'Empty Description',
        items: [],
      }
      mockParserInstance.parseString.mockResolvedValue(emptyFeed)

      const mockTranslations = new Map([['feed-description', 'エンプティ説明']])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/empty.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      expect(result).toContain('Empty Feed') // title not translated (default behavior)
      expect(result).toContain('エンプティ説明') // description translated
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        [{ id: 'feed-description', text: 'Empty Description' }],
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should handle feed with missing optional fields', async () => {
      const minimalFeed = {
        items: [
          {
            link: 'https://example.com/item1',
            guid: 'item1',
          },
        ],
      }
      mockParserInstance.parseString.mockResolvedValue(minimalFeed)
      mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/minimal.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        [],
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should prioritize contentEncoded over content, description, and summary', async () => {
      const feedWithMultipleContent = {
        title: 'Test Feed',
        items: [
          {
            title: 'Test Item',
            contentEncoded: '<p>Content Encoded</p>',
            content: 'Regular Content',
            description: 'Description Content',
            summary: 'Summary Content',
          },
        ],
      }
      mockParserInstance.parseString.mockResolvedValue(feedWithMultipleContent)
      mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())

      await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'item-0-content', text: '<p>Content Encoded</p>' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should use description when contentEncoded and content are not available', async () => {
      const feedWithDescription = {
        title: 'Test Feed',
        items: [
          {
            title: 'Test Item',
            description: 'Description Content',
            summary: 'Summary Content',
            link: 'https://example.com/item',
            guid: 'test-item',
          },
        ],
      }
      mockParserInstance.parseString.mockResolvedValue(feedWithDescription)
      const mockTranslations = new Map([
        ['item-0-content', 'Description コンテンツ'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      // description should be translated
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'item-0-content', text: 'Description Content' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )

      // XML output should contain translated description
      expect(result).toBeDefined()
      expect(result).toContain('Description コンテンツ')
    })

    it('should translate description field and output it in XML', async () => {
      const feedWithOnlyDescription = {
        title: 'Test Feed',
        items: [
          {
            title: 'Item with Description',
            description: '<p>HTML Description Content</p>',
            link: 'https://example.com/item',
            guid: 'item-desc',
            pubDate: '2023-01-01T00:00:00Z',
          },
        ],
      }
      mockParserInstance.parseString.mockResolvedValue(feedWithOnlyDescription)
      const mockTranslations = new Map([
        ['item-0-title', 'Description を持つアイテム'],
        ['item-0-content', '<p>HTML Description コンテンツ</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      expect(result).toContain('Description を持つアイテム')
      expect(result).toContain('<p>HTML Description コンテンツ</p>')
      // description should be in the description tag
      expect(result).toContain('<description>')
    })

    it('should use translated content when both content and description exist', async () => {
      const feedWithBothFields = {
        title: 'Test Feed',
        items: [
          {
            title: 'Item with Both Fields',
            content: 'Content field text',
            description: 'Description field text',
            link: 'https://example.com/item',
            guid: 'item-both',
            pubDate: '2023-01-01T00:00:00Z',
          },
        ],
      }
      mockParserInstance.parseString.mockResolvedValue(feedWithBothFields)
      const mockTranslations = new Map([
        ['item-0-title', 'Both Fields を持つアイテム'],
        ['item-0-content', 'Content フィールドテキスト'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      expect(result).toContain('Both Fields を持つアイテム')
      // Translated content should be in description tag (not untranslated description)
      expect(result).toContain('Content フィールドテキスト')
      expect(result).not.toContain('Description field text')

      // Verify translation was collected from content field (higher priority)
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'item-0-content', text: 'Content field text' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should return null when RSS parsing fails', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {
        // no-op
      })
      mockParserInstance.parseString.mockRejectedValue(new Error('Invalid RSS'))

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/invalid.xml',
        'en',
        'ja'
      )

      expect(result).toBeNull()
      consoleSpy.mockRestore()
    })

    it.each<[string, Error]>([
      [
        'UnsafeUrlError',
        new UnsafeUrlError('Blocked destination: internal.test'),
      ],
      [
        'FetchTimeoutError',
        new FetchTimeoutError('Fetch timed out after 5000ms'),
      ],
      [
        'ResponseTooLargeError',
        new ResponseTooLargeError('Response exceeds 5 bytes: example.com'),
      ],
      ['RedirectError', new RedirectError('Too many redirects: example.com')],
    ])('should rethrow %s from the fetch step', async (_name, fetchError) => {
      mockSafeFetchText.mockRejectedValue(fetchError)

      await expect(
        rssProcessor.processRSSFeed('https://example.com/feed.xml', 'en', 'ja')
      ).rejects.toBe(fetchError)
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockParserInstance.parseString).not.toHaveBeenCalled()
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).not.toHaveBeenCalled()
    })

    it('should return null when the fetch step fails with another error', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {
        // no-op
      })
      mockSafeFetchText.mockRejectedValue(new Error('connect ECONNREFUSED'))

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeNull()
      consoleSpy.mockRestore()
    })

    it('should return null when translation fails', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {
        // no-op
      })
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())
      mockTranslatorInstance.translateBatch.mockRejectedValue(
        new Error('Translation failed')
      )

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeNull()
      consoleSpy.mockRestore()
    })

    it('should handle partial translation failures gracefully', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // Only some translations succeed
      const partialTranslations = new Map([
        ['feed-title', 'テストフィード'],
        ['item-0-title', 'アイテム1タイトル'],
        // missing other translations
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(
        partialTranslations
      )

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        false
      )

      expect(result).toBeDefined()
      expect(result).toContain('テストフィード') // translated
      expect(result).toContain('Test Description') // description not translated (not in partial translations)
      expect(result).toContain('アイテム1タイトル') // translated
      expect(result).toContain('Item 1 content') // content not translated (not in partial translations)
    })

    it('should exclude feed title translation when excludeFeedTitle is true (default)', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // Note: feed-title should NOT be in the translations since excludeFeedTitle=true
      const mockTranslations = new Map([
        ['feed-description', 'テスト説明'],
        ['item-0-title', 'アイテム1タイトル'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-title', 'アイテム2タイトル'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        true
      )

      expect(result).toBeDefined()
      expect(result).toContain('Test Feed') // original title kept (not translated)
      expect(result).toContain('テスト説明') // description translated
      expect(result).toContain('アイテム1タイトル') // item titles translated

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.not.arrayContaining([{ id: 'feed-title', text: 'Test Feed' }]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should translate feed title when excludeFeedTitle is false', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // All translations available
      const mockTranslations = new Map([
        ['feed-title', 'テストフィード'],
        ['feed-description', 'テスト説明'],
        ['item-0-title', 'アイテム1タイトル'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-title', 'アイテム2タイトル'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        false
      )

      expect(result).toBeDefined()
      expect(result).toContain('テストフィード') // title translated
      expect(result).toContain('テスト説明') // description translated
      expect(result).toContain('アイテム1タイトル') // item titles translated

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'feed-title', text: 'Test Feed' },
          { id: 'feed-description', text: 'Test Description' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should exclude item title translation when excludeItemTitle is true', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // Note: item titles should NOT be in the translations since excludeItemTitle=true
      const mockTranslations = new Map([
        ['feed-description', 'テスト説明'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        true,
        true
      )

      expect(result).toBeDefined()
      expect(result).toContain('Item 1 Title') // original item title kept (not translated)
      expect(result).toContain('Item 2 Title') // original item title kept (not translated)
      expect(result).toContain('テスト説明') // description translated
      expect(result).toContain('アイテム1コンテンツ') // item content translated

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.not.arrayContaining([
          { id: 'item-0-title', text: 'Item 1 Title' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.not.arrayContaining([
          { id: 'item-1-title', text: 'Item 2 Title' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should translate item titles when excludeItemTitle is false (default)', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // All item titles should be in the translations
      const mockTranslations = new Map([
        ['feed-description', 'テスト説明'],
        ['item-0-title', 'アイテム1タイトル'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-title', 'アイテム2タイトル'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        true,
        false
      )

      expect(result).toBeDefined()
      expect(result).toContain('アイテム1タイトル') // item title translated
      expect(result).toContain('アイテム2タイトル') // item title translated
      expect(result).toContain('テスト説明') // description translated

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          { id: 'item-0-title', text: 'Item 1 Title' },
          { id: 'item-1-title', text: 'Item 2 Title' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })

    it('should handle both excludeFeedTitle and excludeItemTitle together', async () => {
      mockParserInstance.parseString.mockResolvedValue(createMockFeed())

      // Only content should be translated (no feed title, no item titles)
      const mockTranslations = new Map([
        ['feed-description', 'テスト説明'],
        ['item-0-content', 'アイテム1コンテンツ'],
        ['item-1-content', '<p>アイテム2コンテンツエンコード</p>'],
      ])
      mockTranslatorInstance.translateBatch.mockResolvedValue(mockTranslations)

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja',
        true,
        true
      )

      expect(result).toBeDefined()
      expect(result).toContain('Test Feed') // original feed title kept
      expect(result).toContain('Item 1 Title') // original item title kept
      expect(result).toContain('Item 2 Title') // original item title kept
      expect(result).toContain('テスト説明') // description translated
      expect(result).toContain('アイテム1コンテンツ') // item content translated

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mockTranslatorInstance.translateBatch).toHaveBeenCalledWith(
        expect.not.arrayContaining([
          { id: 'feed-title', text: 'Test Feed' },
          { id: 'item-0-title', text: 'Item 1 Title' },
          { id: 'item-1-title', text: 'Item 2 Title' },
        ]),
        'en',
        'ja',
        expect.any(Number)
      )
    })
  })

  describe('feedToXML', () => {
    it('should generate valid RSS XML structure', async () => {
      const simpleFeed = {
        title: 'Simple Feed',
        description: 'Simple Description',
        link: 'https://example.com',
        items: [
          {
            title: 'Simple Item',
            link: 'https://example.com/item',
            content: 'Simple content',
            pubDate: '2023-01-01T00:00:00Z',
            guid: 'simple-item',
          },
        ],
      }

      mockParserInstance.parseString.mockResolvedValue(simpleFeed)
      mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      expect(result).toContain('<?xml version="1.0" encoding="UTF-8"')
      expect(result).toContain('<rss version="2.0"')
      expect(result).toContain(
        'xmlns:content="http://purl.org/rss/1.0/modules/content/"'
      )
      expect(result).toContain('xmlns:dc="http://purl.org/dc/elements/1.1/"')
      expect(result).toContain('<channel>')
      expect(result).toContain('<title>Simple Feed</title>')
      expect(result).toContain('<item>')
      expect(result).toContain('<title>Simple Item</title>')
    })

    it('should handle content:encoded and dc:creator fields', async () => {
      const feedWithExtras = {
        title: 'Feed with Extras',
        items: [
          {
            title: 'Item with Extras',
            contentEncoded: '<p>Rich content</p>',
            creator: 'John Doe',
            link: 'https://example.com/item',
            guid: 'item-extras',
          },
        ],
      }

      mockParserInstance.parseString.mockResolvedValue(feedWithExtras)
      mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())

      const result = await rssProcessor.processRSSFeed(
        'https://example.com/feed.xml',
        'en',
        'ja'
      )

      expect(result).toBeDefined()
      expect(result).toContain('<content:encoded>')
      expect(result).toContain('<![CDATA[<p>Rich content</p>]]>')
      expect(result).toContain('<dc:creator>')
      expect(result).toContain('<dc:creator>John Doe</dc:creator>')
    })
  })

  describe('guid isPermaLink', () => {
    it('should capture the raw guid element through a parser custom field', () => {
      mockRSSParser.mockClear()

      const processor = new RSSProcessor('https://example.com/gas')

      expect(processor).toBeInstanceOf(RSSProcessor)
      expect(mockRSSParser).toHaveBeenCalledWith({
        customFields: {
          item: [
            ['content:encoded', 'contentEncoded'],
            ['guid', 'guidRaw', { keepArray: true }],
          ],
        },
      })
    })

    it('should keep isPermaLink="false" on an opaque guid', async () => {
      const result = await processFeedWithItems([
        {
          title: 'Opaque',
          guid: 'article-1',
          guidRaw: [{ _: 'article-1', $: { isPermaLink: 'false' } }],
        },
      ])

      expect(result).toContain('<guid isPermaLink="false">article-1</guid>')
    })

    it('should keep isPermaLink="true" on a URL guid', async () => {
      const result = await processFeedWithItems([
        {
          title: 'Permalink',
          guid: 'https://example.com/a',
          guidRaw: [{ _: 'https://example.com/a', $: { isPermaLink: 'true' } }],
        },
      ])

      expect(result).toContain(
        '<guid isPermaLink="true">https://example.com/a</guid>'
      )
    })

    it('should not add the attribute when the input guid has none', async () => {
      const result = await processFeedWithItems([
        { title: 'Plain', guid: 'plain', guidRaw: ['plain'] },
      ])

      expect(result).toContain('<guid>plain</guid>')
      expect(result).not.toContain('isPermaLink')
    })

    it('should not add the attribute when the guid falls back to the link', async () => {
      const result = await processFeedWithItems([
        { title: 'No guid', link: 'https://example.com/no-guid' },
      ])

      expect(result).toContain('<guid>https://example.com/no-guid</guid>')
      expect(result).not.toContain('isPermaLink')
    })

    it('should round-trip every guid form through the real parser', async () => {
      const ActualRSSParser =
        jest.requireActual<typeof import('rss-parser')>('rss-parser')
      mockRSSParser.mockImplementation(
        (options) => new ActualRSSParser(options)
      )
      mockSafeFetchText.mockResolvedValue(
        `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><description>d</description>
<item><title>a</title><guid isPermaLink="false">article-1</guid></item>
<item><title>b</title><guid isPermaLink="true">https://example.com/b</guid></item>
<item><title>c</title><guid>plain</guid></item>
<item><title>d</title><link>https://example.com/d</link></item>
</channel></rss>`
      )
      mockTranslatorInstance.translateBatch.mockResolvedValue(new Map())

      const result = await new RSSProcessor(
        'https://example.com/gas'
      ).processRSSFeed('https://example.com/feed.xml', 'en', 'ja')

      expect(result).toContain('<guid isPermaLink="false">article-1</guid>')
      expect(result).toContain(
        '<guid isPermaLink="true">https://example.com/b</guid>'
      )
      expect(result).toContain('<guid>plain</guid>')
      expect(result).toContain('<guid>https://example.com/d</guid>')
      expect(result?.match(/isPermaLink/g)).toHaveLength(2)
    })
  })
})
