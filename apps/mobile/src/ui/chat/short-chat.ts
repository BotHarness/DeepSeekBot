import type { RefObject } from 'react';

import { space } from '../design/tokens';
import type { ListMetrics } from './follow-latest';

export function timelineTop({
  headerOverlap,
  headerPadding,
}: {
  headerOverlap: number;
  headerPadding: number;
}): number {
  return space.x3 + headerPadding + headerOverlap;
}

export function firstRowTop(list: RefObject<unknown>): number | undefined {
  const node = list.current as { getNativeScrollRef?(): unknown } | null;
  const scroll = node?.getNativeScrollRef?.() as { getInnerViewRef?(): unknown } | null | undefined;
  const content = scroll?.getInnerViewRef?.() as
    | { firstElementChild?: { offsetTop?: number } | null }
    | null
    | undefined;
  return content?.firstElementChild?.offsetTop;
}

export function lowestRest(
  { content, layout, inset = 0 }: Omit<ListMetrics, 'offset'>,
  emptyAbove: () => number | undefined,
): number | undefined {
  if (layout <= 0 || content > layout + 1) return undefined;
  const latest = Math.max(0, content + inset - layout);
  return Math.min(latest, Math.max(0, emptyAbove() ?? latest));
}
