import { createHash } from 'node:crypto';
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session';
import { identityPrefix, legacyIdentityPrefix, speakerIdentity } from "./identity/index.js";
import { replyMessages, replyText } from "./wechat/messages.js";
export const conversationRecordId = (worldId, sessionId, messageId) => createHash('sha256').update(JSON.stringify([worldId, sessionId, messageId])).digest('hex');
export function visibleText(content) {
    return content.flatMap(block => {
        if (block.type === 'text')
            return [block.text];
        if (block.type === 'image' || block.type === 'file')
            return [JSON.stringify({ type: block.type, attachment: block.attachment })];
        return [];
    }).join('\n');
}
/** A session someone talks in: not a subagent, not delegated. Only these are archived or carry her world. */
export const isOrdinarySession = (header) => header.origin !== 'subagent' && (header.delegationDepth ?? 0) === 0;
export function extractConversationRecords(event, scope) {
    const { header } = scope;
    if (!isOrdinarySession(header) || event.seq < scope.inheritedEventCount)
        return [];
    if (event.type !== 'user/message' && event.type !== 'assistant/message')
        return [];
    if (!isAppendSurfaceEvent(event))
        return [];
    const message = event.type === 'user/message' ? event.data : event.data.message;
    const outgoing = event.type === 'user/message' && event.data.source.kind === 'dsh-world-wechat-outgoing' ? event.data.source : undefined;
    if (outgoing && outgoing.worldId !== scope.worldId)
        return [];
    // Keep real user/channel messages; skip host-injected context and plugin records.
    const kind = message.source?.kind;
    const injected = typeof kind === 'string' && (
      kind === 'plugin' || kind === 'context' || kind === 'system' ||
      kind.startsWith('dsh-') || kind.startsWith('plugin:')
    );
    if (event.type === 'user/message' && injected && !outgoing)
      return [];
    const identity = event.type === 'user/message' && 'identity' in message.source ? speakerIdentity(message.source.identity) : undefined;
    const sentAt = identity && 'sentAt' in message.source && typeof message.source.sentAt === 'string' ? Date.parse(message.source.sentAt) : NaN;
    const sentMessages = outgoing ? replyMessages(outgoing.messages) : undefined;
    if (outgoing && (identity?.channel !== 'wechat' || identity.speakerId !== `wechat:${identity.accountId}`))
        throw new Error('Invalid WeChat outgoing identity');
    const visible = visibleText(message.content);
    const prefix = identity && [identityPrefix(identity), legacyIdentityPrefix(identity)].find(prefix => visible.startsWith(prefix));
    const content = outgoing ? `微信待发送给 ${identity.conversationId}（已生成，发送尚未确认）：\n${replyText(sentMessages)}` : prefix ? visible.slice(prefix.length) : visible;
    if (!content)
      return [];
    // Host time samples and harness system reminders are not things said in the conversation.
    if (/^(Time sampled|Browser time zone|Elapsed since|Current DSH file policy|You are the root agent|Approval prompts are disabled)/i.test(content.trim()))
      return [];
    const turn = event.type === 'assistant/message' ? event.data.turn : scope.turn;
    if (!Number.isSafeInteger(turn) || turn < 1)
        throw new Error(`dsh-world: no host turn for ${header.id}/${event.seq}`);
    return [{
            schemaVersion: 1, worldId: scope.worldId,
            recordId: conversationRecordId(scope.worldId, header.id, message.id),
            sourceSessionId: header.id, sourceMessageId: message.id, sourceSeq: event.seq,
            turnId: `${header.id}:${turn}`, role: event.type === 'user/message' && !outgoing ? 'user' : 'assistant',
            occurredAt: new Date(event.time).toISOString(), content, ...identity, ...(Number.isFinite(sentAt) ? { sentAt: new Date(sentAt).toISOString() } : {}),
            ...(sentMessages ? { wechatDelivery: { status: 'pending', confirmed: 0, total: sentMessages.length } } : {}),
            status: event.type === 'assistant/message' && (event.data.interrupted || lastAssistantStreamChunk(event.data.stream, 'finish')?.reason.kind === 'max-tokens') ? 'interrupted' : 'complete',
        }];
}
