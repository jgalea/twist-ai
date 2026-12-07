import type {
    Channel,
    Conversation,
    InboxThread,
    UnreadConversation,
    WorkspaceUser,
} from '@todoist/twist-sdk'
import { ARCHIVE_FILTER_VALUES, getFullTwistURL } from '@todoist/twist-sdk'
import { z } from 'zod'
import { getToolOutput } from '../mcp-helpers.js'
import type { TwistTool } from '../twist-tool.js'
import { FetchInboxOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'

const ArgsSchema = {
    workspaceId: z.number().describe('The workspace ID to fetch inbox for.'),
    sinceDate: z
        .string()
        .optional()
        .describe('Optional date to get items since (YYYY-MM-DD format).'),
    untilDate: z
        .string()
        .optional()
        .describe('Optional date to get items until (YYYY-MM-DD format).'),
    limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .default(50)
        .describe('Maximum number of items to return.'),
    onlyUnread: z.boolean().optional().default(false).describe('Only return unread items.'),
    archiveFilter: z
        .enum(ARCHIVE_FILTER_VALUES)
        .optional()
        .default('active')
        .describe(
            'Filter inbox threads by archive status. ' +
                '"active" (default) shows only current threads, ' +
                '"archived" shows only done/archived threads, ' +
                '"all" shows both active and done threads.',
        ),
}

type FetchInboxStructured = {
    type: 'inbox_data'
    workspaceId: number
    threads: Array<{
        id: number
        title: string
        channelId: number
        channelName?: string
        creator: number
        isUnread: boolean
        isArchived: boolean
        isStarred: boolean
        threadUrl: string
    }>
    conversations: Array<{
        id: number
        title: string
        userIds: number[]
        participantNames: string[]
        isUnread: boolean
        isArchived?: boolean
        lastActive?: string
        snippet?: string
        conversationUrl: string
    }>
    unreadCount: number
    unreadThreads: InboxThread[]
    unreadConversations: UnreadConversation[]
    totalThreads: number
    totalConversations: number
}

// The Twist API accepts at most this many requests in a single batch call.
const BATCH_REQUEST_LIMIT = 10

const RECENT_CONVERSATION_DAYS = 7

function chunk<T>(items: T[], size: number): T[][] {
    const out: T[][] = []
    for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size))
    }
    return out
}

type Client = Parameters<TwistTool<typeof ArgsSchema>['execute']>[1]

/**
 * Load conversations by ID, in batches that respect the API's per-batch request limit.
 */
async function loadConversationsById(client: Client, ids: number[]): Promise<Conversation[]> {
    const conversations: Conversation[] = []
    for (const idChunk of chunk(ids, BATCH_REQUEST_LIMIT)) {
        const responses = await client.batch(
            ...idChunk.map((id) => client.conversations.getConversation(id, { batch: true })),
        )
        conversations.push(...responses.map((res) => res.data))
    }
    return conversations
}

/**
 * Resolve participant names for the given conversations, one batched lookup per unique user.
 */
async function loadParticipants(
    client: Client,
    workspaceId: number,
    conversations: Conversation[],
): Promise<Array<{ conversation: Conversation; participants: WorkspaceUser[] }>> {
    const allUserIds = new Set<number>()
    for (const conv of conversations) {
        for (const userId of conv.userIds) {
            allUserIds.add(userId)
        }
    }

    const userMap: Record<number, WorkspaceUser> = {}
    for (const idChunk of chunk(Array.from(allUserIds), BATCH_REQUEST_LIMIT)) {
        const responses = await client.batch(
            ...idChunk.map((userId) =>
                client.workspaceUsers.getUserById({ workspaceId, userId }, { batch: true }),
            ),
        )
        for (const res of responses) {
            userMap[res.data.id] = res.data
        }
    }

    return conversations.map((conversation) => ({
        conversation,
        participants: conversation.userIds
            .map((id) => userMap[id])
            .filter((user): user is WorkspaceUser => !!user),
    }))
}

/**
 * Recently active conversations (read or unread), newest first. Without a date range, only
 * conversations active in the last week are returned.
 */
async function loadRecentConversations(
    client: Client,
    workspaceId: number,
    archiveFilter: 'active' | 'archived' | 'all',
    since: Date,
    until: Date | undefined,
): Promise<Conversation[]> {
    const lists: Conversation[][] = []
    if (archiveFilter !== 'archived') {
        lists.push(await client.conversations.getConversations({ workspaceId }))
    }
    if (archiveFilter !== 'active') {
        lists.push(await client.conversations.getConversations({ workspaceId, archived: true }))
    }
    const seen = new Set<number>()
    return lists
        .flat()
        .filter((c) => {
            if (seen.has(c.id)) {
                return false
            }
            seen.add(c.id)
            return c.lastActive >= since && (!until || c.lastActive <= until)
        })
        .sort((a, b) => b.lastActive.getTime() - a.lastActive.getTime())
}

const fetchInbox = {
    name: ToolNames.FETCH_INBOX,
    description:
        'Fetch inbox view with threads, conversations, unread counts, and unread IDs. Conversations (DMs) include every unread one plus recently active ones, read or unread, newest first, with participants, last-active time and latest message snippet. Without sinceDate, "recent" means the last 7 days. Use archiveFilter "all" to include threads and conversations marked as done alongside active ones.',
    parameters: ArgsSchema,
    outputSchema: FetchInboxOutputSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute(args, client) {
        const { workspaceId, sinceDate, untilDate, limit, onlyUnread } = args
        const archiveFilter = args.archiveFilter ?? 'active'

        // Call all 4 endpoints in parallel for complete inbox picture
        const [
            inboxThreadsResponse,
            unreadCountResponse,
            unreadThreadsDataResponse,
            unreadConversationsDataResponse,
        ] = await client.batch(
            client.inbox.getInbox(
                {
                    workspaceId,
                    since: sinceDate ? new Date(sinceDate) : undefined,
                    until: untilDate ? new Date(untilDate) : undefined,
                    limit,
                    archiveFilter,
                },
                { batch: true },
            ),
            client.inbox.getCount(workspaceId, { batch: true }),
            client.threads.getUnread(workspaceId, { batch: true }),
            client.conversations.getUnread(workspaceId, { batch: true }),
        )

        // Filter by unread if requested
        let threads = inboxThreadsResponse.data.map((thread) => ({
            ...thread,
            isUnread: unreadThreadsDataResponse.data.some((ut) => ut.threadId === thread.id),
            isArchived: thread.isArchived,
        }))

        const unreadThreads = threads.filter((t) => t.isUnread)
        const unreadThreadsOriginal = inboxThreadsResponse.data.filter((thread) =>
            unreadThreadsDataResponse.data.some((ut) => ut.threadId === thread.id),
        )
        const unreadCount = unreadCountResponse.data

        if (onlyUnread) {
            threads = unreadThreads
        }

        const unreadConversationsOriginal = unreadConversationsDataResponse.data
        const unreadConversationIds = new Set(
            unreadConversationsOriginal.map((uc) => uc.conversationId),
        )

        // Unread conversations are always listed. Recently active ones (read or unread) fill
        // the rest of the limit, newest first.
        const since = sinceDate
            ? new Date(sinceDate)
            : new Date(Date.now() - RECENT_CONVERSATION_DAYS * 24 * 60 * 60 * 1000)
        const recent = onlyUnread
            ? []
            : await loadRecentConversations(
                  client,
                  workspaceId,
                  archiveFilter,
                  since,
                  untilDate ? new Date(untilDate) : undefined,
              )

        const selected = new Map<number, Conversation>()
        for (const conv of recent) {
            if (unreadConversationIds.has(conv.id) || selected.size < limit) {
                selected.set(conv.id, conv)
            }
        }
        const missingUnreadIds = Array.from(unreadConversationIds).filter((id) => !selected.has(id))
        for (const conv of await loadConversationsById(client, missingUnreadIds)) {
            selected.set(conv.id, conv)
        }

        const conversationsWithDetails = (
            await loadParticipants(
                client,
                workspaceId,
                Array.from(selected.values()).sort(
                    (a, b) => b.lastActive.getTime() - a.lastActive.getTime(),
                ),
            )
        ).map((detail) => ({
            ...detail,
            isUnread: unreadConversationIds.has(detail.conversation.id),
        }))
        const unreadConversationCount = conversationsWithDetails.filter((c) => c.isUnread).length

        // Build text content
        const lines: string[] = [
            `# Inbox for Workspace ${workspaceId}`,
            '',
            `**Total Threads:** ${threads.length}`,
            `**Unread Threads:** ${unreadThreads.length}`,
        ]

        if (conversationsWithDetails.length > 0) {
            lines.push(`**Total Conversations:** ${conversationsWithDetails.length}`)
            lines.push(`**Unread Conversations:** ${unreadConversationCount}`)
        }

        lines.push('')
        lines.push(`## Threads (${threads.length})`)
        lines.push('')

        const channelCalls = threads.map((thread) =>
            client.channels.getChannel(thread.channelId, { batch: true }),
        )
        const channelResponses = await client.batch(...channelCalls)
        const channelInfo: Record<Channel['id'], Channel> = channelResponses.reduce(
            (acc, res) => {
                acc[res.data.id] = res.data
                return acc
            },
            {} as Record<Channel['id'], Channel>,
        )

        if (threads.length === 0) {
            lines.push('_No threads in inbox_')
            lines.push('')
        } else {
            for (const thread of threads) {
                const channel = channelInfo[thread.channelId]
                const channelDetails = !channel ? `(Channel ${thread.channelId})` : ''
                if (channel) {
                    thread.title = `[${channel.name}] ${thread.title}`
                }
                const archivedBadge = thread.isArchived ? ' [archived]' : ''
                const unreadBadge = thread.isUnread ? ' 🔵' : ''
                const starBadge = thread.starred ? ' ⭐' : ''
                lines.push(
                    `- ${thread.title}${archivedBadge}${unreadBadge}${starBadge}${channelDetails} (ID: ${thread.id})`,
                )
            }
            lines.push('')
        }

        // Add conversations section only if there are conversations to show
        if (conversationsWithDetails.length > 0) {
            lines.push(`## Conversations (${conversationsWithDetails.length})`)
            lines.push('')

            for (const convDetail of conversationsWithDetails) {
                const { conversation, participants } = convDetail
                // Build a human-readable title from participant names
                const participantNames = participants.map((p) => p.name).join(', ')
                const conversationTitle =
                    conversation.title ||
                    `DM with ${participantNames}` ||
                    `Conversation ${conversation.id}`
                const unreadBadge = convDetail.isUnread ? ' 🔵' : ''

                const archivedBadge = conversation.archived ? ' [archived]' : ''
                const lastActive = ` (last active ${conversation.lastActive.toISOString().slice(0, 16).replace('T', ' ')} UTC)`
                lines.push(
                    `- ${conversationTitle}${archivedBadge}${unreadBadge}${lastActive} (ID: ${conversation.id})`,
                )
                if (conversation.snippet) {
                    lines.push(`  > ${conversation.snippet.replace(/\s+/g, ' ').slice(0, 200)}`)
                }
            }
            lines.push('')
        }

        if (unreadCount > 0 || unreadConversationCount > 0) {
            lines.push('## Next Steps')
            lines.push('')
            lines.push('- Use `load-thread` to read specific threads with their comments')
            lines.push(
                '- Use `load-conversation` to read specific conversations with their messages',
            )
            lines.push('- Use `mark-done` to mark items as read and archive them')
        }

        const structuredContent: FetchInboxStructured = {
            type: 'inbox_data',
            workspaceId,
            threads: threads.map((t) => ({
                id: t.id,
                title: t.title,
                channelId: t.channelId,
                channelName: channelInfo[t.channelId]?.name,
                creator: t.creator,
                isUnread: t.isUnread,
                isArchived: t.isArchived,
                isStarred: t.starred,
                threadUrl:
                    t.url ??
                    getFullTwistURL({ workspaceId, channelId: t.channelId, threadId: t.id }),
            })),
            conversations: conversationsWithDetails.map((cd) => {
                const { conversation, participants } = cd
                const participantNames = participants.map((p) => p.name)
                return {
                    id: conversation.id,
                    title:
                        conversation.title ||
                        `DM with ${participantNames.join(', ')}` ||
                        `Conversation ${conversation.id}`,
                    userIds: conversation.userIds,
                    participantNames,
                    isUnread: cd.isUnread,
                    isArchived: conversation.archived,
                    lastActive: conversation.lastActive.toISOString(),
                    ...(conversation.snippet && { snippet: conversation.snippet }),
                    conversationUrl:
                        conversation.url ??
                        getFullTwistURL({
                            workspaceId: conversation.workspaceId,
                            conversationId: conversation.id,
                        }),
                }
            }),
            unreadCount: unreadThreads.length,
            unreadThreads: unreadThreadsOriginal,
            unreadConversations: unreadConversationsOriginal,
            totalThreads: threads.length,
            totalConversations: conversationsWithDetails.length,
        }

        return getToolOutput({
            textContent: lines.join('\n'),
            structuredContent,
        })
    },
} satisfies TwistTool<typeof ArgsSchema, typeof FetchInboxOutputSchema.shape>

export { fetchInbox, type FetchInboxStructured }
