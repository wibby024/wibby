import React, { useRef, useLayoutEffect, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import './MessageActionBar.css';

export const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];

interface MessageActionBarProps {
  isOwn: boolean;
  anchorRect: DOMRect;
  activeEmoji?: string;
  onReact: (emoji: string) => void;
  onContextMenu: (e: React.MouseEvent | React.TouchEvent) => void;
  onEmojiPicker: (e: React.MouseEvent) => void;
  onReply?: () => void;
  onClose?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

export default function MessageActionBar({
  isOwn,
  anchorRect,
  activeEmoji,
  onReact,
  onContextMenu,
  onEmojiPicker,
  onReply,
  onClose,
  onMouseEnter,
  onMouseLeave
}: MessageActionBarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const updatePosition = () => {
      if (!ref.current) return;

      const vv = window.visualViewport;
      const vpTop = vv ? vv.offsetTop : 0;
      const vpLeft = vv ? vv.offsetLeft : 0;
      const vpWidth = vv ? vv.width : window.innerWidth;
      const vpHeight = vv ? vv.height : window.innerHeight;

      const barRect = ref.current.getBoundingClientRect();
      const barWidth = barRect.width || 296;
      const barHeight = barRect.height || 44;

      const chatPanel = document.querySelector('.chat-panel') as HTMLElement | null;
      const chatRect = chatPanel
        ? chatPanel.getBoundingClientRect()
        : { left: vpLeft, right: vpLeft + vpWidth, top: vpTop, bottom: vpTop + vpHeight };

      const SAFE_MARGIN = 8;
      const minTop = Math.max(vpTop + SAFE_MARGIN, chatRect.top + 60);
      const maxTop = Math.max(minTop, Math.min(vpTop + vpHeight, chatRect.bottom) - barHeight - 70);

      // Prefer cleanly above the message bubble; flip below if near header
      let top = anchorRect.top - barHeight - 4;
      if (top < minTop) {
        top = anchorRect.bottom + 4;
      }
      if (top > maxTop) {
        top = Math.max(minTop, anchorRect.top - barHeight - 4);
      }
      if (top < vpTop + SAFE_MARGIN) top = vpTop + SAFE_MARGIN;
      if (top + barHeight > vpTop + vpHeight - SAFE_MARGIN) {
        top = Math.max(vpTop + SAFE_MARGIN, vpTop + vpHeight - barHeight - SAFE_MARGIN);
      }

      let left = isOwn ? anchorRect.right - barWidth : anchorRect.left;
      const minLeft = Math.max(vpLeft + SAFE_MARGIN, chatRect.left + SAFE_MARGIN);
      const maxLeft = Math.max(minLeft, Math.min(vpLeft + vpWidth, chatRect.right) - barWidth - SAFE_MARGIN);
      if (left > maxLeft) left = maxLeft;
      if (left < minLeft) left = minLeft;

      setCoords({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.visualViewport?.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.visualViewport?.removeEventListener('resize', updatePosition);
    };
  }, [anchorRect, isOwn]);

  useEffect(() => {
    if (!onClose) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (ref.current && ref.current.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const bar = (
    <div
      className={`message-action-bar ${isOwn ? 'outgoing' : 'incoming'} ${coords ? 'is-ready' : ''}`}
      data-message-action-bar="true"
      ref={ref}
      style={
        coords
          ? { position: 'fixed', top: coords.top, left: coords.left, zIndex: 9500 }
          : { position: 'fixed', top: anchorRect.top, left: anchorRect.left, opacity: 0, pointerEvents: 'none', zIndex: 9500 }
      }
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="action-bar-reactions">
        {QUICK_REACTIONS.map(emoji => (
          <button
            type="button"
            key={emoji}
            className={`action-btn reaction-btn ${activeEmoji === emoji ? 'active' : ''}`}
            onClick={() => onReact(emoji)}
            aria-label={`React with ${emoji}`}
            aria-pressed={activeEmoji === emoji}
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          className="action-btn plus-btn"
          data-emoji-trigger="true"
          onClick={onEmojiPicker}
          aria-label="Open emoji picker"
          title="More emojis"
        >
          ＋
        </button>
      </div>
      <div className="action-bar-divider" />
      {onReply && (
        <button
          type="button"
          className="action-btn reply-btn"
          onClick={onReply}
          aria-label="Reply"
          title="Reply"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="9 17 4 12 9 7" />
            <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="action-btn context-menu-btn"
        onClick={onContextMenu}
        aria-label="More message actions"
        title="More options"
      >
        ⋯
      </button>
    </div>
  );

  return createPortal(bar, document.body);
}
