import { jest } from '@jest/globals'
import type { TwistApi } from '@todoist/twist-sdk'
import { extractTextContent, TEST_IDS } from '../../utils/test-helpers.js'
import { ToolNames } from '../../utils/tool-names.js'
import { fetchInbox } from '../fetch-inbox.js'

// Mock the Twist API
const mockTwistApi = {
    batch: jest.fn(),
    inbox: {
        getInbox: jest.fn(),
        getCount: jest.fn(),
    },
    threads: {
        getUnread: jest.fn(),
    },
    conversations: {
        getUnread: jest.fn(),
        getConversation: jest.fn(),
        getConversations: jest.fn(),
    },
    channels: {
        getChannel: jest.fn(),
    },
    workspaceUsers: {
        getUserById: jest.fn(),
    },
} as unknown as jest.Mocked<TwistApi>

const { FETCH_INBOX } = ToolNames

describe(`${FETCH_INBOX} tool`, () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockTwistApi.conversations.getConversations.mockResolvedValue([])
        // Mock batch to return responses with .data property
        mockTwistApi.batch.mockImplementation(async (...args: readonly unknown[]) => {
            const results = []
            for (const arg of args) {
                const result = await arg
                results.push({ data: result })
            }
            return results as never
        })
    })

    describe('fetching inbox successfully', () => {
        it('should fetch inbox with threads', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([
                {
                    id: TEST_IDS.THREAD_1,
                    title: 'Test Thread 1',
                    content: 'Thread content 1',
                    creator: TEST_IDS.USER_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 3,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Thread snippet 1',
                    snippetCreator: TEST_IDS.USER_1,
                    starred: false,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_1}/`,
                },
                {
                    id: TEST_IDS.THREAD_2,
                    title: 'Test Thread 2',
                    content: 'Thread content 2',
                    creator: TEST_IDS.USER_2,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 0,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Thread snippet 2',
                    snippetCreator: TEST_IDS.USER_2,
                    starred: true,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_2}/`,
                },
            ])
            mockTwistApi.inbox.getCount.mockResolvedValue(5)
            mockTwistApi.threads.getUnread.mockResolvedValue([
                {
                    threadId: TEST_IDS.THREAD_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    objIndex: 100,
                    directMention: false,
                },
            ])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])
            mockTwistApi.channels.getChannel.mockResolvedValue({
                id: TEST_IDS.CHANNEL_1,
                name: 'Test Channel',
                workspaceId: TEST_IDS.WORKSPACE_1,
                created: new Date(),
                archived: false,
                public: true,
                color: 0,
                creator: TEST_IDS.USER_1,
                version: 1,
            })

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            expect(mockTwistApi.inbox.getInbox).toHaveBeenCalledWith(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    since: undefined,
                    until: undefined,
                    limit: 50,
                    archiveFilter: 'active',
                },
                { batch: true },
            )
            expect(mockTwistApi.inbox.getCount).toHaveBeenCalledWith(TEST_IDS.WORKSPACE_1, {
                batch: true,
            })
            expect(mockTwistApi.threads.getUnread).toHaveBeenCalledWith(TEST_IDS.WORKSPACE_1, {
                batch: true,
            })
            expect(mockTwistApi.conversations.getUnread).toHaveBeenCalledWith(
                TEST_IDS.WORKSPACE_1,
                {
                    batch: true,
                },
            )
            // Verify channel info is fetched for each thread
            expect(mockTwistApi.channels.getChannel).toHaveBeenCalledWith(TEST_IDS.CHANNEL_1, {
                batch: true,
            })

            expect(extractTextContent(result)).toMatchSnapshot()

            // Verify structured content
            const { structuredContent } = result
            expect(structuredContent).toEqual(
                expect.objectContaining({
                    type: 'inbox_data',
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    unreadCount: 1,
                    totalThreads: 2,
                    totalConversations: 0,
                }),
            )
            expect(structuredContent?.threads).toHaveLength(2)
            expect(structuredContent?.conversations).toHaveLength(0)
            const { threads } = structuredContent || {}
            if (threads?.[0] && threads[1]) {
                expect(threads[0].id).toBe(TEST_IDS.THREAD_1)
                expect(threads[0].channelName).toBe('Test Channel')
                expect(threads[0].threadUrl).toContain('twist.com')
                expect(threads[0].isUnread).toBe(true)
                expect(threads[1].isStarred).toBe(true)
            }
        })

        it('should filter only unread items when requested', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([
                {
                    id: TEST_IDS.THREAD_1,
                    title: 'Unread Thread',
                    content: 'Unread content',
                    creator: TEST_IDS.USER_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 3,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Unread snippet',
                    snippetCreator: TEST_IDS.USER_1,
                    starred: false,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_1}/`,
                },
                {
                    id: TEST_IDS.THREAD_2,
                    title: 'Read Thread',
                    content: 'Read content',
                    creator: TEST_IDS.USER_2,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 0,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Read snippet',
                    snippetCreator: TEST_IDS.USER_2,
                    starred: false,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_2}/`,
                },
            ])
            mockTwistApi.inbox.getCount.mockResolvedValue(1)
            mockTwistApi.threads.getUnread.mockResolvedValue([
                {
                    threadId: TEST_IDS.THREAD_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    objIndex: 100,
                    directMention: false,
                },
            ])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])
            mockTwistApi.channels.getChannel.mockResolvedValue({
                id: TEST_IDS.CHANNEL_1,
                name: 'Test Channel',
                workspaceId: TEST_IDS.WORKSPACE_1,
                created: new Date(),
                archived: false,
                public: true,
                color: 0,
                creator: TEST_IDS.USER_1,
                version: 1,
            })

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: true },
                mockTwistApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
            expect(extractTextContent(result)).not.toContain('Read Thread')
            expect(extractTextContent(result)).toContain('Unread Thread')
        })

        it('should handle empty inbox', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([])
            mockTwistApi.inbox.getCount.mockResolvedValue(0)
            mockTwistApi.threads.getUnread.mockResolvedValue([])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should filter by date range', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([])
            mockTwistApi.inbox.getCount.mockResolvedValue(0)
            mockTwistApi.threads.getUnread.mockResolvedValue([])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])

            const result = await fetchInbox.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    sinceDate: '2024-01-01',
                    untilDate: '2024-01-31',
                    limit: 50,
                    onlyUnread: false,
                },
                mockTwistApi,
            )

            // Verify dates were converted to Date objects
            expect(mockTwistApi.inbox.getInbox).toHaveBeenCalledWith(
                expect.objectContaining({
                    since: expect.any(Date),
                    until: expect.any(Date),
                }),
                { batch: true },
            )

            expect(extractTextContent(result)).toMatchSnapshot()
        })

        it('should fetch inbox with unread conversations', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([])
            mockTwistApi.inbox.getCount.mockResolvedValue(0)
            mockTwistApi.threads.getUnread.mockResolvedValue([])
            mockTwistApi.conversations.getUnread.mockResolvedValue([
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    objIndex: 5,
                    directMention: false,
                },
                {
                    conversationId: TEST_IDS.CONVERSATION_2,
                    objIndex: 3,
                    directMention: true,
                },
            ])
            mockTwistApi.conversations.getConversation.mockImplementation((id: number) => {
                if (id === TEST_IDS.CONVERSATION_1) {
                    return Promise.resolve({
                        id: TEST_IDS.CONVERSATION_1,
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                        messageCount: 10,
                        lastObjIndex: 5,
                        snippet: 'Latest message',
                        snippetCreators: [TEST_IDS.USER_2],
                        lastActive: new Date('2026-01-15T10:30:00Z'),
                        archived: false,
                        created: new Date(),
                        creator: TEST_IDS.USER_1,
                        url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/msg/${TEST_IDS.CONVERSATION_1}/`,
                    }) as never
                }
                return Promise.resolve({
                    id: TEST_IDS.CONVERSATION_2,
                    title: 'Project Discussion',
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    userIds: [TEST_IDS.USER_1, TEST_IDS.USER_3],
                    messageCount: 3,
                    lastObjIndex: 3,
                    snippet: 'Project update',
                    snippetCreators: [TEST_IDS.USER_3],
                    lastActive: new Date('2026-01-15T10:30:00Z'),
                    archived: false,
                    created: new Date(),
                    creator: TEST_IDS.USER_1,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/msg/${TEST_IDS.CONVERSATION_2}/`,
                }) as never
            })
            mockTwistApi.workspaceUsers.getUserById.mockImplementation(
                (args: { workspaceId: number; userId: number }) => {
                    if (args.userId === TEST_IDS.USER_1) {
                        return Promise.resolve({
                            id: TEST_IDS.USER_1,
                            name: 'Alice',
                            shortName: 'Alice',
                            bot: false,
                            timezone: 'UTC',
                            removed: false,
                            userType: 'MEMBER' as const,
                            version: 1,
                        }) as never
                    }
                    if (args.userId === TEST_IDS.USER_2) {
                        return Promise.resolve({
                            id: TEST_IDS.USER_2,
                            name: 'Bob',
                            shortName: 'Bob',
                            bot: false,
                            timezone: 'UTC',
                            removed: false,
                            userType: 'MEMBER' as const,
                            version: 1,
                        }) as never
                    }
                    return Promise.resolve({
                        id: TEST_IDS.USER_3,
                        name: 'Charlie',
                        shortName: 'Charlie',
                        bot: false,
                        timezone: 'UTC',
                        removed: false,
                        userType: 'MEMBER' as const,
                        version: 1,
                    }) as never
                },
            )

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
            expect(extractTextContent(result)).toContain('## Conversations (2)')
            expect(extractTextContent(result)).toContain('DM with Alice, Bob')
            expect(extractTextContent(result)).toContain('Project Discussion')

            // Verify structured content
            const { structuredContent } = result
            expect(structuredContent).toEqual(
                expect.objectContaining({
                    totalConversations: 2,
                }),
            )
            expect(structuredContent?.conversations).toHaveLength(2)
            const { conversations } = structuredContent || {}
            if (conversations?.[0] && conversations[1]) {
                expect(conversations[0].id).toBe(TEST_IDS.CONVERSATION_1)
                expect(conversations[0].participantNames).toEqual(['Alice', 'Bob'])
                expect(conversations[0].isUnread).toBe(true)
                expect(conversations[0].conversationUrl).toContain('twist.com')
                expect(conversations[1].title).toBe('Project Discussion')
            }
        })

        it('should not display conversations when none are unread', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([
                {
                    id: TEST_IDS.THREAD_1,
                    title: 'Test Thread',
                    content: 'Thread content',
                    creator: TEST_IDS.USER_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 0,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Thread snippet',
                    snippetCreator: TEST_IDS.USER_1,
                    starred: false,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${TEST_IDS.THREAD_1}/`,
                },
            ])
            mockTwistApi.inbox.getCount.mockResolvedValue(1)
            mockTwistApi.threads.getUnread.mockResolvedValue([
                {
                    threadId: TEST_IDS.THREAD_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    objIndex: 1,
                    directMention: false,
                },
            ])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])
            mockTwistApi.channels.getChannel.mockResolvedValue({
                id: TEST_IDS.CHANNEL_1,
                name: 'Test Channel',
                workspaceId: TEST_IDS.WORKSPACE_1,
                created: new Date(),
                archived: false,
                public: true,
                color: 0,
                creator: TEST_IDS.USER_1,
                version: 1,
            })

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            expect(extractTextContent(result)).toMatchSnapshot()
            expect(extractTextContent(result)).not.toContain('## Conversations')
            expect(extractTextContent(result)).not.toContain('Total Conversations')

            // Verify structured content
            const { structuredContent } = result
            expect(structuredContent?.totalConversations).toBe(0)
            expect(structuredContent?.conversations).toHaveLength(0)
        })

        describe('archiveFilter', () => {
            function createThread({
                id,
                title,
                creator,
                isArchived,
            }: {
                id: number
                title: string
                creator: number
                isArchived: boolean
            }) {
                return {
                    id,
                    title,
                    content: `${title} content`,
                    creator,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 1,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: `${title} snippet`,
                    snippetCreator: creator,
                    starred: false,
                    pinned: false,
                    isArchived,
                    inInbox: true,
                    closed: isArchived,
                    url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/ch/${TEST_IDS.CHANNEL_1}/t/${id}/`,
                }
            }

            function mockArchiveFilterInbox(threads: Array<ReturnType<typeof createThread>>) {
                mockTwistApi.inbox.getInbox.mockResolvedValue(threads)
                mockTwistApi.inbox.getCount.mockResolvedValue(0)
                mockTwistApi.threads.getUnread.mockResolvedValue([])
                mockTwistApi.conversations.getUnread.mockResolvedValue([])
                mockTwistApi.channels.getChannel.mockResolvedValue({
                    id: TEST_IDS.CHANNEL_1,
                    name: 'Test Channel',
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    created: new Date(),
                    archived: false,
                    public: true,
                    color: 0,
                    creator: TEST_IDS.USER_1,
                    version: 1,
                })
            }

            it('should default to active threads', async () => {
                mockArchiveFilterInbox([
                    createThread({
                        id: TEST_IDS.THREAD_1,
                        title: 'Active Thread',
                        creator: TEST_IDS.USER_1,
                        isArchived: false,
                    }),
                ])

                const result = await fetchInbox.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                    mockTwistApi,
                )

                expect(mockTwistApi.inbox.getInbox).toHaveBeenCalledWith(
                    expect.objectContaining({ archiveFilter: 'active' }),
                    { batch: true },
                )
                const textContent = extractTextContent(result)
                expect(textContent).toContain('Active Thread')
                expect(textContent).not.toContain('Archived Thread')
                expect(textContent).not.toContain('Active Thread [archived]')
                expect(result.structuredContent?.threads).toEqual([
                    expect.objectContaining({
                        id: TEST_IDS.THREAD_1,
                        isArchived: false,
                    }),
                ])
            })

            it('should return archived threads when requested', async () => {
                mockArchiveFilterInbox([
                    createThread({
                        id: TEST_IDS.THREAD_2,
                        title: 'Archived Thread',
                        creator: TEST_IDS.USER_2,
                        isArchived: true,
                    }),
                ])

                const result = await fetchInbox.execute(
                    {
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        limit: 50,
                        onlyUnread: false,
                        archiveFilter: 'archived',
                    },
                    mockTwistApi,
                )

                expect(mockTwistApi.inbox.getInbox).toHaveBeenCalledWith(
                    expect.objectContaining({ archiveFilter: 'archived' }),
                    { batch: true },
                )
                const textContent = extractTextContent(result)
                expect(textContent).toContain('Archived Thread [archived]')
                expect(textContent).not.toContain('Active Thread')
                expect(result.structuredContent?.threads).toEqual([
                    expect.objectContaining({
                        id: TEST_IDS.THREAD_2,
                        isArchived: true,
                    }),
                ])
            })

            it('should return active and archived threads when requested', async () => {
                mockArchiveFilterInbox([
                    createThread({
                        id: TEST_IDS.THREAD_1,
                        title: 'Active Thread',
                        creator: TEST_IDS.USER_1,
                        isArchived: false,
                    }),
                    createThread({
                        id: TEST_IDS.THREAD_2,
                        title: 'Archived Thread',
                        creator: TEST_IDS.USER_2,
                        isArchived: true,
                    }),
                ])

                const result = await fetchInbox.execute(
                    {
                        workspaceId: TEST_IDS.WORKSPACE_1,
                        limit: 50,
                        onlyUnread: false,
                        archiveFilter: 'all',
                    },
                    mockTwistApi,
                )

                expect(mockTwistApi.inbox.getInbox).toHaveBeenCalledWith(
                    expect.objectContaining({ archiveFilter: 'all' }),
                    { batch: true },
                )
                const textContent = extractTextContent(result)
                expect(textContent).toContain('Active Thread')
                expect(textContent).toContain('Archived Thread [archived]')
                expect(textContent).not.toContain('Active Thread [archived]')
                expect(result.structuredContent?.threads).toEqual(
                    expect.arrayContaining([
                        expect.objectContaining({
                            id: TEST_IDS.THREAD_1,
                            isArchived: false,
                        }),
                        expect.objectContaining({
                            id: TEST_IDS.THREAD_2,
                            isArchived: true,
                        }),
                    ]),
                )
            })
        })
    })

    describe('recent conversations', () => {
        const NOW = new Date('2026-01-15T12:00:00Z')

        const makeConversation = (id: number, overrides: Record<string, unknown> = {}) => ({
            id,
            workspaceId: TEST_IDS.WORKSPACE_1,
            userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
            messageCount: 4,
            lastObjIndex: 4,
            snippet: `Snippet ${id}`,
            snippetCreators: [TEST_IDS.USER_2],
            lastActive: new Date('2026-01-14T09:00:00Z'),
            archived: false,
            created: new Date('2025-12-01T00:00:00Z'),
            creator: TEST_IDS.USER_1,
            url: `https://twist.com/a/${TEST_IDS.WORKSPACE_1}/msg/${id}/`,
            ...overrides,
        })

        beforeEach(() => {
            jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] })
            mockTwistApi.inbox.getInbox.mockResolvedValue([])
            mockTwistApi.inbox.getCount.mockResolvedValue(0)
            mockTwistApi.threads.getUnread.mockResolvedValue([])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])
            mockTwistApi.workspaceUsers.getUserById.mockImplementation(
                ({ userId }: { userId: number }) =>
                    Promise.resolve({ id: userId, name: `User ${userId}` }) as never,
            )
        })

        afterEach(() => {
            jest.useRealTimers()
        })

        const getConversations = async (args: Record<string, unknown> = {}) => {
            const result = await fetchInbox.execute(
                {
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    limit: 50,
                    onlyUnread: false,
                    archiveFilter: 'active',
                    ...args,
                } as never,
                mockTwistApi,
            )
            return (result.structuredContent as { conversations: Array<Record<string, any>> })
                .conversations
        }

        it('lists read conversations active in the last 7 days, newest first, with snippet', async () => {
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1, { lastActive: new Date('2026-01-10T09:00:00Z') }),
                makeConversation(2, { lastActive: new Date('2026-01-14T09:00:00Z') }),
                makeConversation(3, { lastActive: new Date('2025-12-01T09:00:00Z') }),
            ] as never)

            const conversations = await getConversations()

            expect(conversations.map((c) => c.id)).toEqual([2, 1])
            expect(conversations[0]).toMatchObject({
                isUnread: false,
                isArchived: false,
                lastActive: '2026-01-14T09:00:00.000Z',
                snippet: 'Snippet 2',
                participantNames: [`User ${TEST_IDS.USER_1}`, `User ${TEST_IDS.USER_2}`],
            })
        })

        it('keeps older unread conversations and flags them as unread', async () => {
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1),
            ] as never)
            mockTwistApi.conversations.getUnread.mockResolvedValue([
                { conversationId: 9, objIndex: 1, directMention: false },
            ])
            mockTwistApi.conversations.getConversation.mockResolvedValue(
                makeConversation(9, { lastActive: new Date('2025-06-01T00:00:00Z') }) as never,
            )

            const conversations = await getConversations()

            expect(conversations.map((c) => [c.id, c.isUnread])).toEqual([
                [1, false],
                [9, true],
            ])
        })

        it('respects sinceDate and untilDate', async () => {
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1, { lastActive: new Date('2025-12-05T00:00:00Z') }),
                makeConversation(2, { lastActive: new Date('2025-12-20T00:00:00Z') }),
                makeConversation(3, { lastActive: new Date('2026-01-14T00:00:00Z') }),
            ] as never)

            const conversations = await getConversations({
                sinceDate: '2025-12-01',
                untilDate: '2025-12-31',
            })

            expect(conversations.map((c) => c.id)).toEqual([2, 1])
        })

        it('caps recent conversations at the limit', async () => {
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1),
                makeConversation(2),
                makeConversation(3),
            ] as never)

            expect(await getConversations({ limit: 2 })).toHaveLength(2)
        })

        it('only returns unread conversations when onlyUnread is set', async () => {
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1),
            ] as never)

            expect(await getConversations({ onlyUnread: true })).toEqual([])
            expect(mockTwistApi.conversations.getConversations).not.toHaveBeenCalled()
        })

        it('includes archived conversations only for archiveFilter all or archived', async () => {
            mockTwistApi.conversations.getConversations.mockImplementation(
                (args: { archived?: boolean }) =>
                    Promise.resolve(
                        args.archived
                            ? [makeConversation(2, { archived: true })]
                            : [makeConversation(1)],
                    ) as never,
            )

            expect((await getConversations({ archiveFilter: 'active' })).map((c) => c.id)).toEqual([
                1,
            ])
            expect(
                (await getConversations({ archiveFilter: 'archived' })).map((c) => c.id),
            ).toEqual([2])
            const all = await getConversations({ archiveFilter: 'all' })
            expect(all.map((c) => [c.id, c.isArchived])).toEqual([
                [1, false],
                [2, true],
            ])
        })

        it('batches user lookups in groups of 10', async () => {
            const userIds = Array.from({ length: 12 }, (_, i) => 100 + i)
            mockTwistApi.conversations.getConversations.mockResolvedValue([
                makeConversation(1, { userIds }),
            ] as never)

            await getConversations()

            const sizes = mockTwistApi.batch.mock.calls.map((call) => call.length)
            // inbox endpoints (4), user lookups (10 + 2), channel lookups (0)
            expect(sizes).toEqual([4, 10, 2, 0])
        })
    })

    describe('missing URL fallback', () => {
        it('should construct threadUrl via getFullTwistURL when SDK omits url field', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([
                {
                    id: TEST_IDS.THREAD_1,
                    title: 'Thread Without URL',
                    content: 'Content',
                    creator: TEST_IDS.USER_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    workspaceId: TEST_IDS.WORKSPACE_1,
                    commentCount: 0,
                    lastUpdated: new Date(),
                    posted: new Date(),
                    snippet: 'Snippet',
                    snippetCreator: TEST_IDS.USER_1,
                    starred: false,
                    pinned: false,
                    isArchived: false,
                    inInbox: true,
                    closed: false,
                    // url intentionally omitted to simulate batch-builder validation failure
                },
            ])
            mockTwistApi.inbox.getCount.mockResolvedValue(1)
            mockTwistApi.threads.getUnread.mockResolvedValue([
                {
                    threadId: TEST_IDS.THREAD_1,
                    channelId: TEST_IDS.CHANNEL_1,
                    objIndex: 1,
                    directMention: false,
                },
            ])
            mockTwistApi.conversations.getUnread.mockResolvedValue([])
            mockTwistApi.channels.getChannel.mockResolvedValue({
                id: TEST_IDS.CHANNEL_1,
                name: 'Test Channel',
                workspaceId: TEST_IDS.WORKSPACE_1,
                created: new Date(),
                archived: false,
                public: true,
                color: 0,
                creator: TEST_IDS.USER_1,
                version: 1,
            })

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.threads).toHaveLength(1)
            const threadUrl = structuredContent?.threads?.[0]?.threadUrl
            expect(threadUrl).toBeDefined()
            expect(typeof threadUrl).toBe('string')
            expect(threadUrl).toContain('twist.com')
            expect(threadUrl).toContain(String(TEST_IDS.THREAD_1))
        })

        it('should construct conversationUrl via getFullTwistURL when SDK omits url field', async () => {
            mockTwistApi.inbox.getInbox.mockResolvedValue([])
            mockTwistApi.inbox.getCount.mockResolvedValue(0)
            mockTwistApi.threads.getUnread.mockResolvedValue([])
            mockTwistApi.conversations.getUnread.mockResolvedValue([
                {
                    conversationId: TEST_IDS.CONVERSATION_1,
                    objIndex: 5,
                    directMention: false,
                },
            ])
            mockTwistApi.conversations.getConversation.mockResolvedValue({
                id: TEST_IDS.CONVERSATION_1,
                workspaceId: TEST_IDS.WORKSPACE_1,
                userIds: [TEST_IDS.USER_1, TEST_IDS.USER_2],
                messageCount: 10,
                lastObjIndex: 5,
                snippet: 'Latest message',
                snippetCreators: [TEST_IDS.USER_2],
                lastActive: new Date('2026-01-15T10:30:00Z'),
                archived: false,
                created: new Date(),
                creator: TEST_IDS.USER_1,
                // url intentionally omitted
            } as never)
            mockTwistApi.workspaceUsers.getUserById.mockImplementation(
                (args: { workspaceId: number; userId: number }) => {
                    if (args.userId === TEST_IDS.USER_1) {
                        return Promise.resolve({
                            id: TEST_IDS.USER_1,
                            name: 'Alice',
                            shortName: 'Alice',
                            bot: false,
                            timezone: 'UTC',
                            removed: false,
                            userType: 'MEMBER' as const,
                            version: 1,
                        }) as never
                    }
                    return Promise.resolve({
                        id: TEST_IDS.USER_2,
                        name: 'Bob',
                        shortName: 'Bob',
                        bot: false,
                        timezone: 'UTC',
                        removed: false,
                        userType: 'MEMBER' as const,
                        version: 1,
                    }) as never
                },
            )

            const result = await fetchInbox.execute(
                { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                mockTwistApi,
            )

            const { structuredContent } = result
            expect(structuredContent?.conversations).toHaveLength(1)
            const conversationUrl = structuredContent?.conversations?.[0]?.conversationUrl
            expect(conversationUrl).toBeDefined()
            expect(typeof conversationUrl).toBe('string')
            expect(conversationUrl).toContain('twist.com')
            expect(conversationUrl).toContain(String(TEST_IDS.CONVERSATION_1))
        })
    })

    describe('error handling', () => {
        it('should propagate API errors', async () => {
            const apiError = new Error('API Error: Unauthorized')
            mockTwistApi.inbox.getInbox.mockRejectedValue(apiError)

            await expect(
                fetchInbox.execute(
                    { workspaceId: TEST_IDS.WORKSPACE_1, limit: 50, onlyUnread: false },
                    mockTwistApi,
                ),
            ).rejects.toThrow('API Error: Unauthorized')
        })
    })
})
