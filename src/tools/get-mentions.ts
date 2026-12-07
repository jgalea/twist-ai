import {
    type SearchResult,
    type SearchResultType,
    SearchResultSchema,
    getFullTwistURL,
} from '@todoist/twist-sdk'
import { z } from 'zod'
import { getToolOutput } from '../mcp-helpers.js'
import type { TwistTool } from '../twist-tool.js'
import { GetMentionsOutputSchema } from '../utils/output-schemas.js'
import { ToolNames } from '../utils/tool-names.js'

// The search endpoint is paged; scan a few pages to collect enough actual mentions.
const SEARCH_PAGE_SIZE = 100
const MAX_SEARCH_PAGES = 5

const ArgsSchema = {
    workspaceId: z.number().describe('The workspace ID to search in.'),
    channelIds: z.array(z.number()).optional().describe('Filter by channel IDs.'),
    authorIds: z.array(z.number()).optional().describe('Filter by author user IDs.'),
    dateFrom: z.string().optional().describe('Start date for filtering (YYYY-MM-DD).'),
    dateTo: z.string().optional().describe('End date for filtering (YYYY-MM-DD).'),
    limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .default(50)
        .describe('Maximum number of results to return.'),
    cursor: z.string().optional().describe('Cursor for pagination.'),
}

type Client = Parameters<TwistTool<typeof ArgsSchema>['execute']>[1]

/**
 * One page of search results. The SDK sends its pagination cursor as `cursor`, but the API
 * reads `cursor_mark` and silently returns page one again, so the request goes through the
 * batch endpoint with the parameter renamed.
 */
async function searchPage(
    client: Client,
    args: Parameters<Client['search']['search']>[0],
): Promise<{ items: SearchResult[]; hasMore: boolean; nextCursorMark?: string }> {
    const { cursor, ...rest } = args
    const descriptor = client.search.search({ ...rest } as typeof args, { batch: true })
    const params: Record<string, unknown> = { ...descriptor.params }
    if (cursor) {
        params.cursor_mark = cursor
    }
    const [response] = await client.batch({ ...descriptor, params })
    const data = response?.data as
        | { items?: unknown[]; hasMore?: boolean; nextCursorMark?: string }
        | undefined
    return {
        items: (data?.items ?? []).map((item) => SearchResultSchema.parse(item)),
        hasMore: data?.hasMore ?? false,
        nextCursorMark: data?.nextCursorMark,
    }
}

type GetMentionsStructured = {
    type: 'mentions_results'
    workspaceId: number
    results: Array<{
        id: string
        type: SearchResultType
        content: string
        creatorId: number
        creatorName?: string
        created: string
        threadId?: number
        conversationId?: number
        channelId?: number
        channelName?: string
        workspaceId: number
        url: string
    }>
    totalResults: number
    hasMore: boolean
    cursor?: string
}

const getMentions = {
    name: ToolNames.GET_MENTIONS,
    description:
        'Fetch threads, comments, and messages that mention the current user. Supports filtering by channel, author, and date range. Use this instead of search-content when no keyword query is needed.',
    parameters: ArgsSchema,
    outputSchema: GetMentionsOutputSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async execute(args, client) {
        const { workspaceId, channelIds, authorIds, dateFrom, dateTo, limit, cursor } = args

        // The search endpoint rejects a request without a query, and in practice ignores
        // mention_self and the date and author filters. Search for the user's own @-mention
        // text, then apply the filters here.
        const me = await client.users.getSessionUser()
        const query = me.shortName.trim().split(/\s+/)[0] || me.name.trim().split(/\s+/)[0] || ''
        const mentionNeedles = [me.shortName, me.name]
            .map((n) => n.trim().replace(/\.+$/, '').toLowerCase())
            .filter(Boolean)
            .map((n) => `@${n}`)
        const isMention = (snippet: string) => {
            const text = snippet.toLowerCase()
            return (
                text.includes(`twist-mention://${me.id}`) ||
                mentionNeedles.some((needle) => text.includes(needle))
            )
        }
        const from = dateFrom ? new Date(`${dateFrom}T00:00:00Z`) : undefined
        const to = dateTo ? new Date(`${dateTo}T23:59:59.999Z`) : undefined

        const items: SearchResult[] = []
        const seenIds = new Set<string>()
        let hasMore = false
        let responseCursor: string | undefined = cursor
        for (let page = 0; page < MAX_SEARCH_PAGES && items.length < limit; page++) {
            const response = await searchPage(client, {
                workspaceId,
                query,
                mentionSelf: true,
                channelIds,
                authorIds,
                dateFrom,
                dateTo,
                limit: SEARCH_PAGE_SIZE,
                cursor: responseCursor,
            })
            for (const r of response.items) {
                if (
                    !seenIds.has(r.id) &&
                    isMention(r.snippet) &&
                    (!channelIds || (r.channelId != null && channelIds.includes(r.channelId))) &&
                    (!authorIds || authorIds.includes(r.snippetCreatorId)) &&
                    (!from || r.snippetLastUpdated >= from) &&
                    (!to || r.snippetLastUpdated <= to)
                ) {
                    seenIds.add(r.id)
                    items.push(r)
                }
            }
            hasMore = response.hasMore
            responseCursor = response.nextCursorMark
            if (!hasMore) {
                break
            }
        }
        // Whole pages are kept, so the cursor never skips results; the last page can push the
        // count past the limit.
        const results = items.map((r) => ({
            id: r.id,
            type: r.type,
            content: r.snippet,
            creatorId: r.snippetCreatorId,
            created: r.snippetLastUpdated.toISOString(),
            threadId: r.threadId ?? undefined,
            conversationId: r.conversationId ?? undefined,
            channelId: r.channelId ?? undefined,
            workspaceId,
        }))

        let userLookup: Record<number, string> = {}
        let channelLookup: Record<number, string> = {}

        if (results.length > 0) {
            const userIds = new Set<number>()
            const channelIds = new Set<number>()
            for (const result of results) {
                userIds.add(result.creatorId)
                if (result.channelId) {
                    channelIds.add(result.channelId)
                }
            }

            const uniqueUserIds = Array.from(userIds)
            const uniqueChannelIds = Array.from(channelIds)
            const batchResponses = await client.batch(
                ...uniqueUserIds.map((id) =>
                    client.workspaceUsers.getUserById({ workspaceId, userId: id }, { batch: true }),
                ),
                ...uniqueChannelIds.map((id) => client.channels.getChannel(id, { batch: true })),
            )

            const userResponses = batchResponses.slice(0, uniqueUserIds.length)
            const channelResponses = batchResponses.slice(uniqueUserIds.length)

            const users = userResponses.map((res) => res.data)
            userLookup = users.reduce(
                (acc, user) => {
                    acc[user.id] = user.name
                    return acc
                },
                {} as Record<number, string>,
            )

            const channels = channelResponses.map((res) => res.data)
            channelLookup = channels.reduce(
                (acc, channel) => {
                    acc[channel.id] = channel.name
                    return acc
                },
                {} as Record<number, string>,
            )
        }

        const lines: string[] = [`# Mentions in Workspace ${workspaceId}`, '']

        lines.push(`**Results Found:** ${results.length}`)
        lines.push(`**More Available:** ${hasMore ? 'Yes' : 'No'}`)
        lines.push('')

        if (results.length === 0) {
            lines.push('_No mentions found_')
        } else {
            lines.push('## Results')
            lines.push('')

            for (const result of results) {
                const date = result.created.split('T')[0]
                const typeLabel = result.type.charAt(0).toUpperCase() + result.type.slice(1)
                const creatorName = userLookup[result.creatorId]

                lines.push(`### ${typeLabel} ${result.id}`)
                lines.push(
                    `**Created:** ${date} | **Creator:** ${creatorName} (${result.creatorId})`,
                )

                if (result.threadId) {
                    lines.push(`**Thread:** ${result.threadId}`)
                }
                if (result.conversationId) {
                    lines.push(`**Conversation:** ${result.conversationId}`)
                }
                if (result.channelId) {
                    const channelName = channelLookup[result.channelId]
                    lines.push(`**Channel:** ${channelName} (${result.channelId})`)
                }

                lines.push('')
                const contentPreview =
                    result.content.length > 200
                        ? `${result.content.substring(0, 200)}...`
                        : result.content
                lines.push(contentPreview)
                lines.push('')
            }
        }

        if (hasMore) {
            lines.push('## Next Steps')
            lines.push('')
            lines.push('More results available. Use the cursor to fetch the next page.')
        }

        const structuredContent: GetMentionsStructured = {
            type: 'mentions_results',
            workspaceId,
            results: results.map((r) => {
                let url: string
                if (r.type === 'thread' && r.threadId !== undefined) {
                    url = getFullTwistURL({
                        workspaceId,
                        threadId: r.threadId,
                        channelId: r.channelId,
                    })
                } else if (
                    r.type === 'comment' &&
                    r.threadId !== undefined &&
                    r.channelId !== undefined
                ) {
                    url = getFullTwistURL({
                        workspaceId,
                        threadId: r.threadId,
                        channelId: r.channelId,
                        commentId: r.id,
                    })
                } else if (r.type === 'conversation' && r.conversationId !== undefined) {
                    url = getFullTwistURL({
                        workspaceId,
                        conversationId: r.conversationId,
                    })
                } else if (r.type === 'message' && r.conversationId !== undefined) {
                    url = getFullTwistURL({
                        workspaceId,
                        conversationId: r.conversationId,
                        messageId: r.id,
                    })
                } else {
                    url = ''
                }
                return {
                    ...r,
                    creatorName: userLookup[r.creatorId],
                    channelName: r.channelId ? channelLookup[r.channelId] : undefined,
                    url,
                }
            }),
            totalResults: results.length,
            hasMore,
            cursor: hasMore ? responseCursor : undefined,
        }

        return getToolOutput({
            textContent: lines.join('\n'),
            structuredContent,
        })
    },
} satisfies TwistTool<typeof ArgsSchema, typeof GetMentionsOutputSchema.shape>

export { getMentions, type GetMentionsStructured }
