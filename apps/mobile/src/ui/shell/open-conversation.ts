import type { Conversation } from '../chat/conversations';
import {
  navigateChannel,
  type ChannelDestination,
  type ChannelNavigation,
} from './channel-navigation';

type ConversationTarget =
  | { kind: 'bot'; bot: { slug: string } }
  | { kind: 'channel'; channel: { id: string } };

export function conversationHref(
  row: ConversationTarget,
  hostId: string,
  focus?: string,
  focusRequest?: string,
): ChannelDestination {
  const target =
    focus === undefined ? {} : { focus, ...(focusRequest === undefined ? {} : { focusRequest }) };
  return row.kind === 'bot'
    ? { pathname: '/dm/[slug]', params: { slug: row.bot.slug, hostId, ...target } }
    : { pathname: '/channel/[id]', params: { id: row.channel.id, hostId, ...target } };
}

export const chatsTapWindowMs = 1000;
const lastTaps = new WeakMap<ChannelNavigation, number>();

export function claimChatsTap(
  screen: { isFocused(): boolean },
  navigation: ChannelNavigation,
): boolean {
  if (!screen.isFocused()) return false;
  const now = performance.now();
  if (now - (lastTaps.get(navigation) ?? -Infinity) < chatsTapWindowMs) return false;
  lastTaps.set(navigation, now);
  return true;
}

export function openConversation(
  navigation: ChannelNavigation,
  row: Conversation,
  hostId?: string,
): boolean {
  return hostId !== undefined && navigateChannel(navigation, conversationHref(row, hostId));
}
