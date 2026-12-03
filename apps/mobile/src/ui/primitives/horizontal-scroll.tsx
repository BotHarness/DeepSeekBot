import { useContext, useState } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';

import { ReplySwipeBlocker } from '../chat/reply-swipe-context';

export function overflowsHorizontally(content: number, viewport: number): boolean {
  return viewport > 0 && content > viewport + 0.5;
}

const diag = (event: string, detail?: object) =>
  console.log(`BH6140 js ${event} ${detail === undefined ? '' : JSON.stringify(detail)}`);

export function HorizontalScroll(props: ScrollViewProps) {
  const Blocker = useContext(ReplySwipeBlocker);
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const view = (
    <ScrollView
      horizontal
      {...props}
      onLayout={(event) => {
        setViewport(event.nativeEvent.layout.width);
        diag('layout', { viewport: event.nativeEvent.layout.width, content });
        props.onLayout?.(event);
      }}
      onContentSizeChange={(width, height) => {
        setContent(width);
        diag('content', { viewport, content: width });
        props.onContentSizeChange?.(width, height);
      }}
      onTouchStart={() => diag('touchStart', { viewport, content, blocker: Blocker !== undefined })}
      onTouchCancel={() => diag('touchCancel')}
      onTouchEnd={() => diag('touchEnd')}
      onResponderGrant={() => diag('responderGrant')}
      onResponderTerminate={() => diag('responderTerminate')}
      onResponderRelease={() => diag('responderRelease')}
      onScrollBeginDrag={(event) =>
        diag('scrollBeginDrag', { x: event.nativeEvent.contentOffset.x })
      }
      onScrollEndDrag={(event) => diag('scrollEndDrag', { x: event.nativeEvent.contentOffset.x })}
    />
  );
  return Blocker === undefined ? (
    view
  ) : (
    <Blocker blocking={overflowsHorizontally(content, viewport)}>{view}</Blocker>
  );
}
