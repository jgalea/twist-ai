import { jest } from '@jest/globals'
import type { TwistApi } from '@todoist/twist-sdk'
import { extractTextContent, TEST_IDS } from '../../utils/test-helpers.js'
import { ToolNames } from '../../utils/tool-names.js'
import { getMentions } from '../get-mentions.js'

const mockTwistApi = {
    batch: jest.fn(),
    search: {
        search: jest.fn(),
    },
    users: {
        getSessionUser: jest.fn(),
    },
    channels: {
        getChannel: jest.fn(),
    },
    workspaceUsers: {
        getUserById: jest.fn(),
    },
} as unknown as jest.Mocked<TwistApi>

const { GET_MENTIONS } = ToolNames

type SearchPage = { items: unknown[]; hasMore: boolean; nextCursorMark?: string }

const searchItem = (overrides: Record<string, unknown> = {}) => ({
    id: 'thread_1',
    type: 'thread' as const,
    snippet: 'Hello @Jean G, can you check this?',
    snippetCreatorId: TEST_IDS.USER_1,
    snippetLastUpdated: new Date('2024-06-01T00:00:00Z'),
    channelId: TEST_IDS.CHANNEL_1,
    threadId: TEST_IDS.THREAD_1,
    title: 'Mention thread',
    closed: false,
    ...overrides,
})

let searchPages: SearchPage[] = []

function mockSearchPages(...pages: SearchPage[]) {
    searchPages = pages
}

describe(`${GET_MENTIONS} tool`, () => {
    beforeEach(() => {
        jest.clearAllMocks()
        searchPages = []
        mockTwistApi.users.getSessionUser.mockResolvedValue({
            id: TEST_IDS.USER_2,
            name: 'Jean Galea',
            shortName: 'Jean G.',
        } as never)
        mockTwistApi.search.search.mockImplementation(
            (args: Record<string, unknown>) =>
                ({ method: 'GET', url: 'search', params: { ...args } }) as never,
        )
        mockTwistApi.workspaceUsers.getUserById.mockResolvedValue({
            id: TEST_IDS.USER_1,
            name: 'Test User 1',
        } as never)
        mockTwistApi.channels.getChannel.mockResolvedValue({
            id: TEST_IDS.CHANNEL_1,
            name: 'Test Channel',
        } as never)
        mockTwistApi.batch.mockImplementation(async (...args: readonly unknown[]) => {
            const results = []
            for (const arg of args) {
                if ((arg as { url?: string })?.url === 'search') {
                    results.push({ data: searchPages.shift() ?? { items: [], hasMore: false } })
                } else {
                    results.push({ data: await arg })
                }
            }
            return results as never
        })
    })

    const searchParams = (call = 0) => {
        const descriptor = mockTwistApi.batch.mock.calls.filter(
            (c) => (c[0] as { url?: string })?.url === 'search',
        )[call]?.[0] as { params: Record<string, unknown> }
        return descriptor.params
    }

    it('searches for the first name from the session user, since the API requires a query', async () => {
        mockSearchPages({ items: [], hasMore: false })

        await getMentions.execute({ workspaceId: TEST_IDS.WORKSPACE_1, limit: 50 }, mockTwistApi)

        const call = mockTwistApi.search.search.mock.calls[0]?.[0] as Record<string, unknown>
        expect(call.query).toBe('Jean')
        expect(call.mentionSelf).toBe(true)
        expect(call.workspaceId).toBe(TEST_IDS.WORKSPACE_1)
    })

    it('keeps only results that mention the user', async () => {
        mockSearchPages({
            items: [
                searchItem({ id: 'thread_1', snippet: 'Thanks @Jean G.' }),
                searchItem({ id: 'thread_2', snippet: 'Jean Smith joined the call' }),
                searchItem({ id: 'thread_3', snippet: '@Jean Galea ping' }),
            ],
            hasMore: false,
        })

        const result = await getMentions.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50 },
            mockTwistApi,
        )

        const ids = (result.structuredContent as { results: Array<{ id: string }> }).results.map(
            (r) => r.id,
        )
        expect(ids).toEqual(['thread_1', 'thread_3'])
    })

    it('applies channel, author and date filters to the results', async () => {
        mockSearchPages({
            items: [
                searchItem({ id: 'keep' }),
                searchItem({ id: 'wrong-channel', channelId: 999 }),
                searchItem({ id: 'wrong-author', snippetCreatorId: 999 }),
                searchItem({
                    id: 'too-old',
                    snippetLastUpdated: new Date('2023-12-31T23:59:59Z'),
                }),
                searchItem({
                    id: 'too-new',
                    snippetLastUpdated: new Date('2025-01-01T00:00:00Z'),
                }),
            ],
            hasMore: false,
        })

        const result = await getMentions.execute(
            {
                workspaceId: TEST_IDS.WORKSPACE_1,
                channelIds: [TEST_IDS.CHANNEL_1],
                authorIds: [TEST_IDS.USER_1],
                dateFrom: '2024-01-01',
                dateTo: '2024-12-31',
                limit: 25,
            },
            mockTwistApi,
        )

        const ids = (result.structuredContent as { results: Array<{ id: string }> }).results.map(
            (r) => r.id,
        )
        expect(ids).toEqual(['keep'])
    })

    it('sends the pagination cursor as cursor_mark', async () => {
        mockSearchPages({ items: [], hasMore: false })

        await getMentions.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit: 25, cursor: 'cursor-abc' },
            mockTwistApi,
        )

        const params = searchParams()
        expect(params.cursor_mark).toBe('cursor-abc')
        expect('cursor' in params).toBe(false)
    })

    it('returns structured mentions_results with enriched names and URLs', async () => {
        mockSearchPages({ items: [searchItem()], hasMore: false })

        const result = await getMentions.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50 },
            mockTwistApi,
        )

        expect(result.structuredContent).toEqual({
            type: 'mentions_results',
            workspaceId: TEST_IDS.WORKSPACE_1,
            results: [
                {
                    id: 'thread_1',
                    type: 'thread',
                    content: 'Hello @Jean G, can you check this?',
                    creatorId: TEST_IDS.USER_1,
                    creatorName: 'Test User 1',
                    created: '2024-06-01T00:00:00.000Z',
                    threadId: TEST_IDS.THREAD_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    channelName: 'Test Channel',
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_1}/`,
                },
            ],
            totalResults: 1,
            hasMore: false,
            cursor: undefined,
        })
        expect(extractTextContent(result)).toContain('Test User 1')
    })

    it('keeps paging until it has enough mentions, then exposes the cursor', async () => {
        mockSearchPages(
            {
                items: [searchItem({ id: 'a' }), searchItem({ id: 'noise', snippet: 'no tag' })],
                hasMore: true,
                nextCursorMark: 'page-2',
            },
            {
                items: [searchItem({ id: 'b' }), searchItem({ id: 'a' })],
                hasMore: true,
                nextCursorMark: 'page-3',
            },
        )

        const result = await getMentions.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit: 2 },
            mockTwistApi,
        )

        const structured = result.structuredContent as {
            results: Array<{ id: string }>
            hasMore: boolean
            cursor?: string
        }
        expect(structured.results.map((r) => r.id)).toEqual(['a', 'b'])
        expect(structured.hasMore).toBe(true)
        expect(structured.cursor).toBe('page-3')
        expect(searchParams(1).cursor_mark).toBe('page-2')
        expect(extractTextContent(result)).toContain('More results available')
    })

    it('handles no results found', async () => {
        mockSearchPages({ items: [], hasMore: false })

        const result = await getMentions.execute(
            { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50 },
            mockTwistApi,
        )

        expect(extractTextContent(result)).toContain('_No mentions found_')
        expect((result.structuredContent as { totalResults: number }).totalResults).toBe(0)
    })

    it('propagates API errors', async () => {
        mockTwistApi.batch.mockRejectedValue(new Error('Request failed with status 400'))

        await expect(
            getMentions.execute({ workspaceId: TEST_IDS.WORKSPACE_1, limit: 50 }, mockTwistApi),
        ).rejects.toThrow('Request failed with status 400')
    })
})
