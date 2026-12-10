import React, { useState, useMemo, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { emojiCategories, searchEmojis } from '../utils/emojis';
import './EmojiPicker.css';

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onSelectSticker?: (sticker: { emoji: string; url?: string; name: string }) => void;
  onClose: () => void;
  anchorRect?: DOMRect;
  isOwn?: boolean;
  showMediaTabs?: boolean;
  style?: React.CSSProperties;
}

const STICKERS = [
  { emoji: '🐱', name: 'Cat Wave', label: 'Waving Cat' },
  { emoji: '💖', name: 'Sparkle Heart', label: 'Love' },
  { emoji: '🎉', name: 'Party Popper', label: 'Celebrate' },
  { emoji: '🔥', name: 'Fire', label: 'Lit' },
  { emoji: '🥺', name: 'Pleading', label: 'Please' },
  { emoji: '✨', name: 'Sparkles', label: 'Magic' },
  { emoji: '🚀', name: 'Rocket', label: 'To the Moon' },
  { emoji: '🍕', name: 'Pizza', label: 'Food time' },
  { emoji: '☕', name: 'Coffee', label: 'Coffee break' },
  { emoji: '🧸', name: 'Teddy Bear', label: 'Cuddle' },
  { emoji: '🌈', name: 'Rainbow', label: 'Good vibes' },
  { emoji: '💯', name: '100', label: 'Perfect' }
];

const GIFS = [
  { title: 'Celebrate', url: 'https://media.giphy.com/media/artj92V8o75VPL7AeQ/giphy.gif' },
  { title: 'Thumbs Up', url: 'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif' },
  { title: 'Dance', url: 'https://media.giphy.com/media/blSTtZehjAZ8I/giphy.gif' },
  { title: 'Laugh', url: 'https://media.giphy.com/media/10JhviFuU2gWD6/giphy.gif' },
  { title: 'Hug', url: 'https://media.giphy.com/media/od5H3PmEG5EVq/giphy.gif' },
  { title: 'Heart', url: 'https://media.giphy.com/media/M90mJvfWfd5mbUuULX/giphy.gif' }
];

export default function EmojiPicker({ onSelect, onSelectSticker, onClose, anchorRect, isOwn, showMediaTabs = true, style }: EmojiPickerProps) {
  const [tab, setTab] = useState<'emoji' | 'sticker' | 'gif'>('emoji');
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState(emojiCategories[0].id);
  const [position, setPosition] = useState<{ top: number, left: number, maxHeight: number } | null>(null);
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('wibby_recent_emojis');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  
  const searchResults = useMemo(() => searchEmojis(search), [search]);

  const handleEmojiSelect = (emoji: string) => {
    try {
      const updated = [emoji, ...recentEmojis.filter(e => e !== emoji)].slice(0, 24);
      setRecentEmojis(updated);
      localStorage.setItem('wibby_recent_emojis', JSON.stringify(updated));
    } catch {
      // Ignore localStorage write failure
    }
    onSelect(emoji);
    onClose();
  };

  // Handle escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const isCoarsePointer = useMemo(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches),
    []
  );

  // Calculate position avoiding viewport collision & adapting to mobile virtual keyboards
  useLayoutEffect(() => {
    const updatePosition = () => {
      if (!containerRef.current) return;

      const vv = window.visualViewport;
      const vpTop = vv ? vv.offsetTop : 0;
      const vpLeft = vv ? vv.offsetLeft : 0;
      const vpHeight = vv ? vv.height : window.innerHeight;
      const vpWidth = vv ? vv.width : window.innerWidth;

      const hasValidAnchor = Boolean(
        anchorRect &&
        (anchorRect.width > 0 || anchorRect.height > 0 || anchorRect.top > 0 || anchorRect.left > 0)
      );
      const effectiveAnchor = hasValidAnchor && anchorRect
        ? anchorRect
        : {
            top: vpTop + vpHeight - 76,
            bottom: vpTop + vpHeight - 76,
            left: vpLeft + Math.max(12, vpWidth / 2 - 180),
            right: vpLeft + Math.min(vpWidth - 12, vpWidth / 2 + 180),
            width: 36,
            height: 36
          };

      const SAFE_MARGIN = 12;
      const pickerWidth = containerRef.current.offsetWidth || Math.min(360, vpWidth - SAFE_MARGIN * 2);
      const naturalHeight = Math.min(420, containerRef.current.offsetHeight || 420);

      const chatPanel = document.querySelector('.chat-panel') as HTMLElement | null;
      const chatRect = chatPanel
        ? chatPanel.getBoundingClientRect()
        : { left: vpLeft, right: vpLeft + vpWidth, top: vpTop, bottom: vpTop + vpHeight };

      const boundTop = Math.max(vpTop + SAFE_MARGIN, chatRect.top + SAFE_MARGIN);
      const boundBottom = Math.min(vpTop + vpHeight - SAFE_MARGIN, chatRect.bottom - SAFE_MARGIN);
      const availableHeightAbove = Math.max(0, effectiveAnchor.top - boundTop - 8);
      const availableHeightBelow = Math.max(0, boundBottom - effectiveAnchor.bottom - 8);

      let placeAbove = true;
      if (naturalHeight <= availableHeightAbove && (!hasValidAnchor || availableHeightAbove >= availableHeightBelow || effectiveAnchor.top > vpTop + vpHeight * 0.45)) {
        placeAbove = true;
      } else if (naturalHeight <= availableHeightBelow) {
        placeAbove = false;
      } else {
        placeAbove = availableHeightAbove >= availableHeightBelow;
      }

      const sideSpace = placeAbove ? availableHeightAbove : availableHeightBelow;
      const maxHeight = Math.min(420, Math.max(220, sideSpace));
      const clampedHeight = Math.min(naturalHeight, maxHeight);

      let top = placeAbove
        ? effectiveAnchor.top - clampedHeight - 8
        : effectiveAnchor.bottom + 8;

      if (top < vpTop + SAFE_MARGIN) top = vpTop + SAFE_MARGIN;
      if (top + clampedHeight > vpTop + vpHeight - SAFE_MARGIN) {
        top = Math.max(vpTop + SAFE_MARGIN, vpTop + vpHeight - clampedHeight - SAFE_MARGIN);
      }

      let left = isOwn ? effectiveAnchor.right - pickerWidth : effectiveAnchor.left;

      const minLeft = Math.max(vpLeft + SAFE_MARGIN, chatRect.left + SAFE_MARGIN);
      const maxLeft = Math.max(minLeft, Math.min(vpLeft + vpWidth, chatRect.right) - pickerWidth - SAFE_MARGIN);
      if (left > maxLeft) left = maxLeft;
      if (left < minLeft) left = minLeft;

      setPosition({ left, top, maxHeight });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updatePosition);
    vv?.addEventListener('scroll', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('scroll', updatePosition);
    };
  }, [anchorRect, isOwn]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (containerRef.current && containerRef.current.contains(target)) return;
      if (target.closest?.('[data-emoji-trigger="true"]')) return;
      onClose();
    };
    
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [onClose]);

  const scrollToCategory = (categoryId: string) => {
    setActiveCategory(categoryId);
    const element = document.getElementById(`category-${categoryId}`);
    if (element && gridContainerRef.current) {
      const containerTop = gridContainerRef.current.getBoundingClientRect().top;
      const elementTop = element.getBoundingClientRect().top;
      gridContainerRef.current.scrollTop += (elementTop - containerTop);
    }
  };

  const content = (
    <div 
      className="emoji-picker-container" 
      style={{ 
        ...style, 
        ...(position ? { 
          position: 'fixed', 
          top: position.top, 
          left: position.left,
          height: position.maxHeight,
          maxHeight: position.maxHeight,
          opacity: 1,
          zIndex: 10000 
        } : { 
          position: 'fixed',
          top: anchorRect ? anchorRect.bottom : 0,
          left: anchorRect ? anchorRect.left : 0,
          height: 420,
          opacity: 0,
          pointerEvents: 'none'
        }) 
      }} 
      ref={containerRef}
    >
      {/* Top Tab Switcher */}
      {showMediaTabs && (
        <div className="emoji-picker-top-tabs">
          <button
            type="button"
            className={`top-tab-btn ${tab === 'emoji' ? 'active' : ''}`}
            onClick={() => setTab('emoji')}
          >
            😊 Emojis
          </button>
          <button
            type="button"
            className={`top-tab-btn ${tab === 'sticker' ? 'active' : ''}`}
            onClick={() => setTab('sticker')}
          >
            🎨 Stickers
          </button>
          <button
            type="button"
            className={`top-tab-btn ${tab === 'gif' ? 'active' : ''}`}
            onClick={() => setTab('gif')}
          >
            🎬 GIFs
          </button>
        </div>
      )}

      {tab === 'emoji' && (
        <>
          <div className="emoji-search-bar">
            <span className="search-icon">🔍</span>
            <input 
              type="text" 
              placeholder="Search emoji" 
              value={search}
              onChange={e => setSearch(e.target.value)}
              autoFocus={!isCoarsePointer}
            />
            {search && (
              <button type="button" className="search-clear-btn" onClick={() => setSearch('')} aria-label="Clear search">✕</button>
            )}
          </div>
          
          {!search && (
            <div className="emoji-categories-nav">
              {recentEmojis.length > 0 && (
                <button
                  type="button"
                  className={`category-btn ${activeCategory === 'recent' ? 'active' : ''}`}
                  onClick={() => scrollToCategory('recent')}
                  aria-label="Recently Used"
                  title="Recently Used"
                >
                  <span className="category-btn-icon">🕒</span>
                  <span className="category-btn-name">Recent</span>
                </button>
              )}
              {emojiCategories.map(cat => (
                <button
                  type="button"
                  key={cat.id}
                  className={`category-btn ${activeCategory === cat.id ? 'active' : ''}`}
                  onClick={() => scrollToCategory(cat.id)}
                  aria-label={cat.name}
                  title={cat.name}
                >
                  <span className="category-btn-icon">{cat.icon}</span>
                  <span className="category-btn-name">{cat.name.split(' ')[0]}</span>
                </button>
              ))}
            </div>
          )}

          <div className="emoji-grid-container" ref={gridContainerRef}>
            {search ? (
              <div className="emoji-search-results">
                {searchResults.length > 0 ? (
                  <div className="emoji-grid">
                    {searchResults.map(emoji => (
                      <button type="button" key={emoji} className="emoji-btn" onClick={() => handleEmojiSelect(emoji)}>
                        {emoji}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="no-emojis">No emojis found</div>
                )}
              </div>
            ) : (
              <>
                {recentEmojis.length > 0 && (
                  <div id="category-recent" className="emoji-category-section">
                    <div className="category-header">Recently Used</div>
                    <div className="emoji-grid">
                      {recentEmojis.map(emoji => (
                        <button type="button" key={`recent-${emoji}`} className="emoji-btn" onClick={() => handleEmojiSelect(emoji)}>
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {emojiCategories.map(cat => (
                  <div key={cat.id} id={`category-${cat.id}`} className="emoji-category-section">
                    <div className="category-header">{cat.name}</div>
                    <div className="emoji-grid">
                      {cat.emojis.map(emoji => (
                        <button type="button" key={emoji} className="emoji-btn" onClick={() => handleEmojiSelect(emoji)}>
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
        </>
      )}

      {tab === 'sticker' && (
        <div className="stickers-grid-container">
          <div className="stickers-grid">
            {STICKERS.map(s => (
              <button
                type="button"
                key={s.name}
                className="sticker-item-btn"
                onClick={() => {
                  if (onSelectSticker) {
                    onSelectSticker(s);
                  } else {
                    onSelect(s.emoji);
                  }
                  onClose();
                }}
              >
                <span className="sticker-emoji">{s.emoji}</span>
                <span className="sticker-name">{s.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === 'gif' && (
        <div className="gifs-grid-container">
          <div className="gifs-grid">
            {GIFS.map(g => (
              <div
                key={g.title}
                className="gif-item-wrap"
                onClick={() => {
                  onSelect(g.url);
                  onClose();
                }}
              >
                <img src={g.url} alt={g.title} className="gif-img" loading="lazy" />
                <span className="gif-title-tag">{g.title}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return createPortal(content, document.body);
}
