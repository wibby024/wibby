import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { formatMessageTime } from '../utils/time';
import { formatFileSize, formatAudioDuration } from '../config/media';
import { downloadMediaFile } from '../services/mediaService';
import { generateUUID } from '../utils/uuid';
import MessageComposer from './MessageComposer';
import MessageContextMenu from './MessageContextMenu';
import MessageActionBar from './MessageActionBar';
import EmojiPicker from './EmojiPicker';
import ImageLightbox from './ImageLightbox';
import VoiceMessagePlayer from './VoiceMessagePlayer';
import MessageInfoModal from './MessageInfoModal';
import LinkPlayerModal from './LinkPlayerModal';
import MiniMapWidget from './MiniMapWidget';
import { AuthenticatedImage, AuthenticatedVideo } from './AuthenticatedMedia';
import { resolvePartnerName } from '../utils/partnerName';
import { IconPin, IconStar, IconBan, IconChevronsDown } from './common/Icons';
import { e2eeService } from '../services/e2eeService';
import type { Message, PollData } from '../types/chat';
import './MessageArea.css';

export type { Message };

export function normalizeMessage(raw: any): Message {
  if (!raw) {
    return {
      _id: `temp_${Date.now()}`,
      conversationId: '',
      senderId: '',
      createdAt: new Date().toISOString(),
      status: 'failed'
    };
  }

  const _id = raw._id ? (typeof raw._id === 'object' ? raw._id.toString() : String(raw._id)) : (raw.id || `temp_${Date.now()}`);
  const conversationId = raw.conversationId ? (typeof raw.conversationId === 'object' ? raw.conversationId.toString() : String(raw.conversationId)) : '';
  const replyToMessageId = raw.replyToMessageId ? (typeof raw.replyToMessageId === 'object' ? raw.replyToMessageId.toString() : String(raw.replyToMessageId)) : null;
  const forwardedFromMessageId = raw.forwardedFromMessageId ? (typeof raw.forwardedFromMessageId === 'object' ? raw.forwardedFromMessageId.toString() : String(raw.forwardedFromMessageId)) : null;

  // Canonical type resolution
  let type: any = raw.type;
  if (type === 'call') {
    type = 'call';
  } else if (type === 'poll' || raw.poll) {
    type = 'poll';
  } else if (type === 'location' || raw.location) {
    type = 'location';
  } else if (type === 'contact' || raw.contact) {
    type = 'contact';
  } else if (type === 'sticker' || raw.sticker) {
    type = 'sticker';
  } else if (type === 'gif') {
    type = 'gif';
  } else if (!type || (type as string) === 'voice') {
    if (raw.mediaUrl?.includes('voice_') || raw.mimeType?.startsWith('audio/') || (type as string) === 'voice') {
      type = 'audio';
    } else if (raw.mimeType?.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(raw.fileName || '')) {
      type = 'image';
    } else if (raw.mimeType?.startsWith('video/') || /\.(mp4|webm|mov|qt)$/i.test(raw.fileName || '')) {
      type = 'video';
    } else if (raw.mediaUrl) {
      type = 'file';
    } else {
      type = 'text';
    }
  }

  return {
    _id,
    id: _id,
    seq: typeof raw.seq === 'number' ? raw.seq : null,
    clientMessageId: raw.clientMessageId || undefined,
    clientCreatedAt: raw.clientCreatedAt || null,
    serverReceivedAt: raw.serverReceivedAt || null,
    conversationId,
    senderId: raw.senderId || '',
    type,
    text: typeof raw.text === 'string' ? raw.text : '',
    mediaUrl: raw.mediaUrl || undefined,
    mediaKey: raw.mediaKey || undefined,
    mimeType: raw.mimeType || undefined,
    fileName: raw.fileName || undefined,
    fileSize: typeof raw.fileSize === 'number' ? raw.fileSize : (raw.fileSize ? Number(raw.fileSize) : undefined),
    duration: raw.duration !== undefined && raw.duration !== null && !isNaN(raw.duration) ? Number(raw.duration) : undefined,
    waveform: Array.isArray(raw.waveform) ? raw.waveform : undefined,
    thumbnailUrl: raw.thumbnailUrl || null,
    reactions: Array.isArray(raw.reactions) ? raw.reactions : [],
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || undefined,
    editedAt: raw.editedAt || null,
    deletedAt: raw.deletedAt || null,
    deletedFor: Array.isArray(raw.deletedFor) ? raw.deletedFor : [],
    deletedForEveryone: !!raw.deletedAt,
    status: raw.status || 'sent',
    replyToMessageId,
    forwardedFromMessageId,
    starredBy: Array.isArray(raw.starredBy) ? raw.starredBy : [],
    isPinned: Boolean(raw.isPinned),
    pinnedAt: raw.pinnedAt || null,
    pinnedBy: raw.pinnedBy || null,
    expiresAt: raw.expiresAt || null,
    poll: raw.poll || null,
    location: raw.location || null,
    contact: raw.contact || null,
    sticker: raw.sticker || null,
    linkPreview: raw.linkPreview || null,
    gifUrl: raw.gifUrl || (type === 'gif' ? (raw.mediaUrl || null) : null),
    e2ee: raw.e2ee || null,
    liveLocationE2ee: raw.liveLocationE2ee || null
  };
}

function getMediaReplySnippet(msg?: Message | null): string {
  if (!msg) return 'Original message';
  if (msg.deletedAt) return '🚫 This message was deleted';
  if (msg.type === 'gif') return msg.text ? `👾 ${msg.text}` : '👾 GIF';
  if (msg.type === 'image') return msg.text ? `🖼️ ${msg.text}` : '🖼️ Photo';
  if (msg.type === 'video') return msg.text ? `🎥 ${msg.text}` : '🎥 Video';
  if (msg.type === 'file') return `📄 ${msg.fileName || 'Document'}`;
  if (msg.type === 'audio' || (msg as any).type === 'voice') return `🎙️ Voice message (${formatAudioDuration(msg.duration || 0)})`;
  if (msg.type === 'poll' || msg.poll) return `📊 Poll: ${msg.poll?.question || msg.text || 'Poll'}`;
  if (msg.type === 'location' || msg.location) return `📍 Location: ${msg.location?.name || 'Shared Location'}`;
  if (msg.type === 'contact' || msg.contact) return `👤 Contact: ${msg.contact?.name || 'Contact'}`;
  if (msg.type === 'sticker' || msg.sticker) return `✨ Sticker`;
  return msg.text || '';
}

const MessageBubbleBody = React.memo(function MessageBubbleBody({
  msg,
  isOwn,
  currentUserId,
  onImageClick,
  onDownloadFile,
  onVotePoll,
  onOpenLink,
  onStopLiveLocation
}: {
  msg: Message;
  isOwn?: boolean;
  currentUserId?: string;
  onImageClick: (msg: Message) => void;
  onDownloadFile: (msg: Message) => void;
  onVotePoll?: (msgId: string, optionIndex: number) => void;
  onOpenLink?: (url: string, title?: string) => void;
  onStopLiveLocation?: (msgId: string) => void;
}) {
  const isGif = msg.type === 'gif' || Boolean(msg.gifUrl) || (Boolean(msg.mediaUrl) && (msg.mimeType === 'image/gif' || /\.gif($|\?)/i.test(msg.fileName || msg.mediaUrl || '')));
  const isCall = msg.type === 'call';
  const isAudio = msg.type === 'audio' || (msg as any).type === 'voice' || (Boolean(msg.mediaUrl) && (msg.mimeType?.startsWith('audio/') || msg.mediaUrl?.includes('voice_')));
  const isImage = !isGif && (msg.type === 'image' || (Boolean(msg.mediaUrl) && (msg.mimeType?.startsWith('image/') || /\.(jpg|jpeg|png|webp)$/i.test(msg.fileName || ''))));
  const isVideo = msg.type === 'video' || (Boolean(msg.mediaUrl) && (msg.mimeType?.startsWith('video/') || /\.(mp4|webm|mov|qt)$/i.test(msg.fileName || '')));
  const isFile = msg.type === 'file' || Boolean(msg.mediaUrl && !isAudio && !isImage && !isVideo && !isCall && !isGif);

  if (isCall) {
    const isMissed = msg.text?.toLowerCase().includes('missed') || msg.text?.toLowerCase().includes('declined') || msg.text?.toLowerCase().includes('cancelled');
    return (
      <div className={`message-call-block ${isMissed ? 'missed' : 'completed'}`}>
        <div className="message-call-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
          </svg>
        </div>
        <div className="message-call-info">
          <span className="message-call-title">{msg.text || 'Voice call'}</span>
          {msg.duration !== undefined && msg.duration !== null && msg.duration > 0 ? (
            <span className="message-call-duration">{formatAudioDuration(msg.duration)}</span>
          ) : null}
        </div>
      </div>
    );
  }

  // GIF block
  if (isGif) {
    const gifSrc = msg.mediaUrl || msg.gifUrl || msg.text || '';
    return (
      <div className="message-media-block message-gif-block">
        <div 
          className="bubble-image-wrap bubble-gif-wrap" 
          onClick={(e) => {
            e.stopPropagation();
            onImageClick(msg);
          }}
          role="button"
          tabIndex={0}
          aria-label="View GIF"
        >
          {gifSrc.startsWith('http') ? (
            <img 
              src={gifSrc} 
              alt={msg.fileName || 'GIF'} 
              className="bubble-image bubble-gif-img" 
              loading="lazy" 
            />
          ) : (
            <AuthenticatedImage 
              conversationId={msg.conversationId}
              mediaUrl={gifSrc} 
              alt={msg.fileName || 'GIF'} 
              className="bubble-image bubble-gif-img" 
            />
          )}
          <span className="bubble-gif-badge">GIF</span>
        </div>
        {msg.text && msg.text !== gifSrc && msg.text !== '[Encrypted Message]' && (
          <div className="bubble-caption-text">
            {msg.text}
            {msg.editedAt && <span className="edited-indicator">(edited)</span>}
          </div>
        )}
      </div>
    );
  }

  // Poll block
  if (msg.poll || msg.type === 'poll') {
    const poll = msg.poll;
    if (poll) {
      const totalVotes = (poll.options || []).reduce((sum, opt) => sum + (opt.votes ? opt.votes.length : 0), 0);
      return (
        <div className="message-poll-block">
          <div className="poll-question">{poll.question}</div>
          <div className="poll-options">
            {poll.options.map((opt, idx) => {
              const count = opt.votes ? opt.votes.length : 0;
              const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
              const hasVoted = currentUserId && opt.votes ? opt.votes.includes(currentUserId) : false;
              return (
                <button
                  key={opt.id || idx}
                  className={`poll-option-btn ${hasVoted ? 'voted' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onVotePoll) onVotePoll(msg._id, idx);
                  }}
                >
                  <div className="poll-option-fill" style={{ width: `${pct}%` }} />
                  <div className="poll-option-row">
                    <span className="poll-option-text">{hasVoted ? '✓ ' : ''}{opt.text}</span>
                    <span className="poll-option-pct">{count} ({pct}%)</span>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="poll-footer">
            <span>{totalVotes} {totalVotes === 1 ? 'vote' : 'votes'}</span>
            {poll.allowMultiple && <span>Multiple choices</span>}
          </div>
        </div>
      );
    }
  }

  // Location block (Live & Static Mini Map Widget)
  if (msg.location || msg.type === 'location') {
    const loc = msg.location;
    if (loc) {
      return (
        <div className="message-location-bubble-container">
          <MiniMapWidget
            latitude={loc.latitude}
            longitude={loc.longitude}
            name={loc.name}
            address={loc.address}
            isLive={loc.isLive}
            liveUntil={loc.liveUntil}
            stoppedAt={loc.stoppedAt}
            accuracy={loc.accuracy}
            speed={loc.speed}
            heading={loc.heading}
            isSender={isOwn}
            onStopLive={onStopLiveLocation ? () => onStopLiveLocation(msg._id) : undefined}
            height={185}
            allowExpand={true}
          />
          {msg.text && <div className="bubble-caption-text">{msg.text}</div>}
        </div>
      );
    }
  }

  // Contact block
  if (msg.contact || msg.type === 'contact') {
    const c = msg.contact;
    if (c) {
      const initials = (c.name || 'C').slice(0, 2).toUpperCase();
      return (
        <div className="message-contact-block">
          <div className="contact-card">
            <div className="contact-avatar">{initials}</div>
            <div className="contact-info">
              <span className="contact-name">{c.name}</span>
              {c.phone && <span className="contact-phone">{c.phone}</span>}
              {c.email && <span className="contact-email">{c.email}</span>}
            </div>
          </div>
          <div className="contact-actions">
            {c.phone && (
              <a href={`tel:${c.phone}`} className="contact-action-btn" onClick={(e) => e.stopPropagation()}>
                Call
              </a>
            )}
            <button
              className="contact-action-btn"
              onClick={(e) => {
                e.stopPropagation();
                navigator.clipboard.writeText(`${c.name}\n${c.phone || ''}\n${c.email || ''}`.trim());
              }}
            >
              Copy
            </button>
          </div>
        </div>
      );
    }
  }

  // Sticker block
  if (msg.sticker || msg.type === 'sticker') {
    const s = msg.sticker || (typeof msg.text === 'string' && msg.text.trim() && !msg.text.startsWith('[Encrypted') ? { emoji: msg.text.trim() } : null);
    if (s && (s.url || s.emoji || s.name || s.label)) {
      return (
        <div className="message-sticker-block">
          {s.url ? (
            <img src={s.url} alt={s.name || s.label || 'Sticker'} className="sticker-img" loading="lazy" />
          ) : (
            <div className="sticker-emoji-display" title={s.label || s.name || 'Sticker'}>
              <span className="sticker-large-emoji">{s.emoji || '✨'}</span>
              {(s.label || s.name) && <span className="sticker-badge-label">{s.label || s.name}</span>}
            </div>
          )}
        </div>
      );
    }
  }

  if (isAudio) {
    return (
      <div className="message-media-block message-audio-block">
        <VoiceMessagePlayer message={msg as any} isOwn={isOwn} />
        {msg.text && (
          <div className="bubble-caption-text">
            {msg.text}
            {msg.editedAt && <span className="edited-indicator">(edited)</span>}
          </div>
        )}
      </div>
    );
  }

  if (isImage && msg.mediaUrl) {
    return (
      <div className="message-media-block">
        <div 
          className="bubble-image-wrap" 
          onClick={(e) => {
            e.stopPropagation();
            onImageClick(msg);
          }}
          role="button"
          tabIndex={0}
          aria-label="View photo"
        >
          <AuthenticatedImage 
            conversationId={msg.conversationId}
            mediaUrl={msg.mediaUrl} 
            alt={msg.fileName || 'Photo'} 
            className="bubble-image" 
          />
        </div>
        {msg.text && (
          <div className="bubble-caption-text">
            {msg.text}
            {msg.editedAt && <span className="edited-indicator">(edited)</span>}
          </div>
        )}
      </div>
    );
  }

  if (isVideo && msg.mediaUrl) {
    return (
      <div className="message-media-block">
        <div className="bubble-video-wrap">
          <AuthenticatedVideo 
            conversationId={msg.conversationId}
            mediaUrl={msg.mediaUrl} 
            fileName={msg.fileName}
            className="bubble-video" 
          />
        </div>
        {msg.text && (
          <div className="bubble-caption-text">
            {msg.text}
            {msg.editedAt && <span className="edited-indicator">(edited)</span>}
          </div>
        )}
      </div>
    );
  }

  if (isFile && msg.mediaUrl) {
    return (
      <div className="message-media-block">
        <div 
          className="bubble-file-card" 
          onClick={(e) => {
            e.stopPropagation();
            onDownloadFile(msg);
          }}
          role="button"
          tabIndex={0}
          aria-label={`Download document ${msg.fileName || ''}`}
        >
          <div className="bubble-file-icon">📄</div>
          <div className="bubble-file-info">
            <span className="bubble-file-name" title={msg.fileName}>
              {msg.fileName || 'Document'}
            </span>
            <span className="bubble-file-meta">
              {msg.fileName?.split('.').pop()?.toUpperCase() || 'FILE'} · {formatFileSize(msg.fileSize || 0)}
            </span>
          </div>
          <button 
            className="bubble-file-download-btn"
            onClick={(e) => {
              e.stopPropagation();
              onDownloadFile(msg);
            }}
            aria-label="Download document"
            title="Download document"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>
        </div>
        {msg.text && (
          <div className="bubble-caption-text">
            {msg.text}
            {msg.editedAt && <span className="edited-indicator">(edited)</span>}
          </div>
        )}
      </div>
    );
  }

  // Link preview rich card
  if (msg.linkPreview) {
    const lp = msg.linkPreview;
    return (
      <div className="message-content">
        <div>{msg.text}</div>
        {msg.editedAt && <span className="edited-indicator">(edited)</span>}
        <div
          className="message-link-card"
          onClick={(e) => {
            e.stopPropagation();
            if (onOpenLink) {
              onOpenLink(lp.url, lp.title);
            } else {
              window.open(lp.url, '_blank');
            }
          }}
          role="button"
          tabIndex={0}
          style={{ cursor: 'pointer' }}
        >
          {lp.image && <img src={lp.image} alt={lp.title} className="link-preview-image" />}
          <div className="link-preview-body">
            {lp.siteName && <span className="link-preview-site">{lp.siteName}</span>}
            <span className="link-preview-title">{lp.title}</span>
            {lp.description && <span className="link-preview-desc">{lp.description}</span>}
          </div>
        </div>
      </div>
    );
  }

  // Default text message
  if (msg.text && msg.text.trim().length > 0) {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const parts = msg.text.split(urlRegex);

    return (
      <div className="message-content" dir="ltr">
        {parts.map((part, idx) => {
          if (part.match(urlRegex)) {
            return (
              <a
                key={idx}
                href={part}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (onOpenLink) {
                    onOpenLink(part, 'Shared Media');
                  } else {
                    window.open(part, '_blank');
                  }
                }}
                className="bubble-inline-link"
                style={{
                  textDecoration: 'underline',
                  color: 'inherit',
                  fontWeight: 600,
                  wordBreak: 'break-all',
                  cursor: 'pointer'
                }}
                title="Play in pop-up player"
              >
                {part}
              </a>
            );
          }
          return part;
        })}
        {msg.editedAt && <span className="edited-indicator">(edited)</span>}
      </div>
    );
  }

  // Diagnostic-safe fallback for empty messages instead of rendering an invisible blank bubble
  console.warn('BLANK MESSAGE RENDERED', {
    id: msg._id,
    type: msg.type,
    senderId: msg.senderId,
    text: msg.text,
    mediaKey: msg.mediaKey,
    mediaUrl: msg.mediaUrl,
    mimeType: msg.mimeType,
    createdAt: msg.createdAt
  });

  return (
    <div className="message-content message-fallback-unavailable">
      <span style={{ fontStyle: 'italic', opacity: 0.65, fontSize: '0.85rem' }}>Message unavailable</span>
    </div>
  );
});

const IncomingMessage = React.memo(function IncomingMessage({ 
  msg, 
  onVisible, 
  replyToMessage,
  renderReactions,
  onNavigateToReply,
  partnerName,
  currentUserId,
  onImageClick,
  onDownloadFile,
  onVotePoll,
  onOpenLink,
  swipeOffset
}: {  
  msg: Message, 
  onVisible: (id: string) => void, 
  replyToMessage?: Message,
  renderReactions: (msgId: string, reactions?: Message['reactions']) => React.ReactNode,
  onNavigateToReply?: (targetId: string) => void,
  partnerName?: string,
  currentUserId?: string,
  onImageClick: (msg: Message) => void,
  onDownloadFile: (msg: Message) => void,
  onVotePoll?: (msgId: string, optionIndex: number) => void,
  onOpenLink?: (url: string, title?: string) => void,
  swipeOffset?: number
}) {
  const ref = useRef<HTMLDivElement>(null);
  
  useEffect(() => {
    if (msg.status === 'seen' || (currentUserId && msg.senderId === currentUserId)) return;
    
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        onVisible(msg._id);
        observer.disconnect();
      }
    }, { threshold: 0.1 });
    
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [msg._id, msg.status, msg.senderId, currentUserId, onVisible]);

  const isStarred = currentUserId && msg.starredBy ? msg.starredBy.includes(currentUserId) : false;
  const isSticker = Boolean(msg.type === 'sticker' || msg.sticker);

  return (
    <>
      <div 
        className={`message-bubble ${msg.deletedAt ? 'deleted' : ''} ${isSticker ? 'is-sticker-bubble' : ''}`} 
        ref={ref}
        style={swipeOffset !== undefined ? { transform: `translateX(${swipeOffset}px)`, transition: swipeOffset ? 'none' : 'transform 0.2s cubic-bezier(0.2, 0, 0, 1)' } : undefined}
      >
        {msg.deletedAt ? (
          <div className="message-row">
            <div className="message-content deleted-text">
              🚫 {msg.deletedForEveryone ? 'This message was deleted' : 'You deleted this message'}
            </div>
            <div className="message-meta">
              <span className="message-time">{formatMessageTime(msg.createdAt)}</span>
            </div>
          </div>
        ) : (
          <>
            {msg.forwardedFromMessageId && (
              <div className="message-forwarded-indicator">
                <span className="forward-icon">↗</span> Forwarded
              </div>
            )}
            {replyToMessage && (
              <div 
                className="message-reply-preview"
                role="button"
                tabIndex={0}
                aria-label={`In reply to: ${getMediaReplySnippet(replyToMessage)}`}
                title="Jump to original message"
                onClick={(e) => {
                  e.stopPropagation();
                  if (msg.replyToMessageId && onNavigateToReply) {
                    onNavigateToReply(msg.replyToMessageId);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (msg.replyToMessageId && onNavigateToReply) {
                      onNavigateToReply(msg.replyToMessageId);
                    }
                  }
                }}
              >
                <span className="reply-sender">
                  {replyToMessage ? (replyToMessage.senderId === msg.senderId ? (partnerName || 'Them') : 'You') : 'Original message'}
                </span>
                <span className="reply-text">
                  {getMediaReplySnippet(replyToMessage)}
                </span>
              </div>
            )}
            <div className="message-row">
              <MessageBubbleBody
                msg={msg}
                isOwn={false}
                currentUserId={currentUserId}
                onImageClick={onImageClick}
                onDownloadFile={onDownloadFile}
                onVotePoll={onVotePoll}
                onOpenLink={onOpenLink}
              />
              <div className="message-meta">
                {msg.isPinned && <span className="badge-pin" title="Pinned message"><IconPin size={11} color="var(--wibby-primary)" /></span>}
                {isStarred && <span className="badge-star" title="Starred message"><IconStar size={11} color="#FBBF24" /></span>}
                <span className="message-time">{formatMessageTime(msg.createdAt)}</span>
              </div>
            </div>
          </>
        )}
      </div>
      {!msg.deletedAt && renderReactions(msg._id, msg.reactions)}
    </>
  );
});


interface MessageAreaProps {
  conversationId: string;
  partner?: {
    uid?: string;
    id?: string;
    display_name?: string;
    displayName?: string;
    username?: string;
    email?: string;
    e2eePublicKey?: string;
    [key: string]: any;
  };
  onOpenGame?: () => void;
  jumpTarget?: { id: string; timestamp: number } | null;
}

export default function MessageArea({ conversationId, partner, onOpenGame, jumpTarget }: MessageAreaProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [contextMenu, setContextMenu] = useState<{ msgId: string, x: number, y: number } | null>(null);
  const contextMenuRef = useRef<{ msgId: string, x: number, y: number } | null>(null);
  contextMenuRef.current = contextMenu;
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedMessages, setSelectedMessages] = useState<Set<string>>(new Set());
  const [replyingTo, setReplyingTo] = useState<{ id: string; text: string; sender: string } | null>(null);
  const [editingMessage, setEditingMessage] = useState<{ id: string; text: string } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; id: string; offset: number; bubbleEl: HTMLElement | null } | null>(null);
  const isHorizontalSwipeRef = useRef<boolean | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [activeActionBar, setActiveActionBar] = useState<{ msgId: string; anchorRect: DOMRect; isOwn: boolean } | null>(null);
  const activeActionBarRef = useRef<{ msgId: string; anchorRect: DOMRect; isOwn: boolean } | null>(null);
  activeActionBarRef.current = activeActionBar;
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchLongPressAtRef = useRef<number>(0);
  const [emojiPicker, setEmojiPicker] = useState<{ msgId: string, anchorRect: DOMRect, isOwn: boolean } | null>(null);
  const emojiPickerRef = useRef<{ msgId: string, anchorRect: DOMRect, isOwn: boolean } | null>(null);
  emojiPickerRef.current = emojiPicker;
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [selectedLightboxMsg, setSelectedLightboxMsg] = useState<Message | null>(null);
  const [selectedInfoMsg, setSelectedInfoMsg] = useState<Message | null>(null);
  const [linkPlayer, setLinkPlayer] = useState<{ url: string; title?: string } | null>(null);
  const [droppedFilesForComposer, setDroppedFilesForComposer] = useState<File[] | null>(null);
  const [isDraggingOverChat, setIsDraggingOverChat] = useState(false);
  const [isPartnerTyping, setIsPartnerTyping] = useState(false);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const showScrollBottomRef = useRef(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const isNearBottomRef = useRef(true);
  const [hasMoreOlderMessages, setHasMoreOlderMessages] = useState(true);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false);
  const isLoadingOlderMessagesRef = useRef(false);
  const prependScrollAdjustRef = useRef<{ previousScrollHeight: number; previousScrollTop: number } | null>(null);

  useLayoutEffect(() => {
    if (prependScrollAdjustRef.current && scrollContainerRef.current) {
      const { previousScrollHeight, previousScrollTop } = prependScrollAdjustRef.current;
      const container = scrollContainerRef.current;
      const newScrollHeight = container.scrollHeight;
      const heightDifference = newScrollHeight - previousScrollHeight;
      if (heightDifference > 0) {
        container.scrollTop = previousScrollTop + heightDifference;
      }
      prependScrollAdjustRef.current = null;
    }
  }, [messages]);
  
  const { socket } = useSocket();
  const { user } = useAuth();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const chatDragCounterRef = useRef<number>(0);

  const partnerName = resolvePartnerName(partner);
  const partnerUid = partner?.firebaseUid || partner?.uid || partner?.id;
  const e2eeReadyRef = useRef<Promise<void>>(Promise.resolve());

  const applyDecryptedPlaintext = useCallback((msg: Message, plaintext: string): Message => {
    if (plaintext.startsWith('{') && plaintext.endsWith('}')) {
      try {
        const parsed = JSON.parse(plaintext);
        const mergedLocation = parsed.location
          ? { ...(msg.location || {}), ...parsed.location, isLive: parsed.location.isLive ?? msg.location?.isLive, liveUntil: parsed.location.liveUntil ?? msg.location?.liveUntil, stoppedAt: msg.location?.stoppedAt ?? parsed.location.stoppedAt }
          : msg.location;
        return {
          ...msg,
          type: parsed.type || (parsed.sticker ? 'sticker' : msg.type),
          text: parsed.text !== undefined ? parsed.text : (parsed.caption || msg.text),
          gifUrl: parsed.gifUrl || msg.gifUrl,
          fileName: parsed.fileName || msg.fileName,
          poll: parsed.poll || msg.poll,
          location: mergedLocation,
          contact: parsed.contact || msg.contact,
          sticker: parsed.sticker || msg.sticker
        };
      } catch {}
    }
    return { ...msg, text: plaintext };
  }, []);

  // Initialize E2EE and establish ECDH session with partner before any decrypt/encrypt runs
  useEffect(() => {
    if (!user) return;
    let mounted = true;
    const initPromise = (async () => {
      try {
        const token = await user.getIdToken();
        await e2eeService.init(user.uid, token);
        if (partnerUid && mounted) {
          await e2eeService.ensureSession(partnerUid, partner?.e2eePublicKey, token);
        }
      } catch (err) {
        console.error('Failed to init E2EE session:', err);
      }
    })();
    e2eeReadyRef.current = initPromise;

    // Re-decrypt any loaded messages that still show encrypted placeholders once session/keys update
    initPromise.then(() => {
      if (!mounted || !partnerUid) return;
      setMessages(prev => {
        const needsDecrypt = prev.some(
          m =>
            (m.e2ee?.ciphertext && (!m.text || m.text.startsWith('[Encrypted'))) ||
            Boolean(m.reactions?.some(r => r.e2ee?.ciphertext && (!r.emoji || r.emoji === '[Encrypted Reaction]')))
        );
        if (!needsDecrypt) return prev;
        Promise.all(
          prev.map(async (m) => {
            let updated = m;
            if (m.e2ee?.ciphertext && (!m.text || m.text.startsWith('[Encrypted'))) {
              const plaintext = await e2eeService.decrypt({
                ciphertext: m.e2ee.ciphertext,
                iv: m.e2ee.iv,
                version: m.e2ee.version || 1,
                senderPub: m.e2ee.senderPub,
                recipientPub: m.e2ee.recipientPub
              }, partnerUid);
              updated = plaintext ? applyDecryptedPlaintext(m, plaintext) : m;
              if (updated.liveLocationE2ee?.ciphertext && updated.liveLocationE2ee?.iv) {
                const livePlain = await e2eeService.decrypt({
                  ciphertext: updated.liveLocationE2ee.ciphertext,
                  iv: updated.liveLocationE2ee.iv,
                  version: updated.liveLocationE2ee.version || 1,
                  senderPub: updated.liveLocationE2ee.senderPub,
                  recipientPub: updated.liveLocationE2ee.recipientPub
                }, partnerUid);
                if (livePlain) {
                  try {
                    const liveCoords = JSON.parse(livePlain);
                    if (typeof liveCoords.latitude === 'number' && typeof liveCoords.longitude === 'number') {
                      updated = {
                        ...updated,
                        location: {
                          ...(updated.location || {}),
                          latitude: liveCoords.latitude,
                          longitude: liveCoords.longitude,
                          accuracy: liveCoords.accuracy ?? updated.location?.accuracy,
                          speed: liveCoords.speed ?? updated.location?.speed,
                          heading: liveCoords.heading ?? updated.location?.heading
                        }
                      };
                    }
                  } catch {}
                }
              }
            }

            if (updated.reactions?.some(r => r.e2ee?.ciphertext && (!r.emoji || r.emoji === '[Encrypted Reaction]'))) {
              const decryptedReactions = await Promise.all(
                updated.reactions.map(async (r) => {
                  if (r.e2ee?.ciphertext && r.e2ee?.iv) {
                    const plainEmoji = await e2eeService.decrypt({
                      ciphertext: r.e2ee.ciphertext,
                      iv: r.e2ee.iv,
                      version: r.e2ee.version || 1,
                      senderPub: r.e2ee.senderPub,
                      recipientPub: r.e2ee.recipientPub
                    }, partnerUid);
                    if (plainEmoji) return { ...r, emoji: plainEmoji };
                  }
                  return r;
                })
              );
              updated = { ...updated, reactions: decryptedReactions };
            }
            return updated;
          })
        ).then(decrypted => {
          if (mounted) setMessages(decrypted);
        });
        return prev;
      });
    });

    return () => {
      mounted = false;
    };
  }, [user, partnerUid, partner?.e2eePublicKey, applyDecryptedPlaintext]);
  const decryptMessageReactions = useCallback(async (reactions: Message['reactions'], targetUid: string) => {
    if (!reactions || reactions.length === 0) return reactions;
    return Promise.all(
      reactions.map(async (r) => {
        if (r.e2ee?.ciphertext && r.e2ee?.iv) {
          const plainEmoji = await e2eeService.decrypt({
            ciphertext: r.e2ee.ciphertext,
            iv: r.e2ee.iv,
            version: r.e2ee.version || 1,
            senderPub: r.e2ee.senderPub,
            recipientPub: r.e2ee.recipientPub
          }, targetUid);
          if (plainEmoji) return { ...r, emoji: plainEmoji };
        }
        return r;
      })
    );
  }, []);

  const decryptMessage = useCallback(async (msg: Message): Promise<Message> => {
    const hasMessageE2ee = Boolean(msg.e2ee?.ciphertext && msg.e2ee?.iv);
    const hasReactionE2ee = Boolean(msg.reactions?.some(r => r.e2ee?.ciphertext && r.e2ee?.iv));
    if (!hasMessageE2ee && !hasReactionE2ee) return msg;
    const targetUid = partnerUid;
    if (!targetUid) return msg;
    try {
      await e2eeReadyRef.current;
      if (!e2eeService.hasSession(targetUid) && user) {
        const token = await user.getIdToken();
        await e2eeService.ensureSession(targetUid, partner?.e2eePublicKey, token);
      }

      let result = msg;
      if (hasMessageE2ee && msg.e2ee) {
        const payload = {
          ciphertext: msg.e2ee.ciphertext,
          iv: msg.e2ee.iv,
          version: msg.e2ee.version || 1,
          senderPub: msg.e2ee.senderPub,
          recipientPub: msg.e2ee.recipientPub
        };
        let plaintext = await e2eeService.decrypt(payload, targetUid);

        // If decryption failed, try refreshing partner's latest public key once in case it rotated
        if (!plaintext && user) {
          const token = await user.getIdToken();
          const refreshed = await e2eeService.ensureSession(targetUid, undefined, token, true);
          if (refreshed) {
            plaintext = await e2eeService.decrypt(payload, targetUid);
          }
        }

        if (plaintext) {
          result = applyDecryptedPlaintext(msg, plaintext);
          if (result.liveLocationE2ee?.ciphertext && result.liveLocationE2ee?.iv) {
            const livePlain = await e2eeService.decrypt({
              ciphertext: result.liveLocationE2ee.ciphertext,
              iv: result.liveLocationE2ee.iv,
              version: result.liveLocationE2ee.version || 1,
              senderPub: result.liveLocationE2ee.senderPub,
              recipientPub: result.liveLocationE2ee.recipientPub
            }, targetUid);
            if (livePlain) {
              try {
                const liveCoords = JSON.parse(livePlain);
                if (typeof liveCoords.latitude === 'number' && typeof liveCoords.longitude === 'number') {
                  result = {
                    ...result,
                    location: {
                      ...(result.location || {}),
                      latitude: liveCoords.latitude,
                      longitude: liveCoords.longitude,
                      accuracy: liveCoords.accuracy ?? result.location?.accuracy,
                      speed: liveCoords.speed ?? result.location?.speed,
                      heading: liveCoords.heading ?? result.location?.heading
                    }
                  };
                }
              } catch {}
            }
          }
        }
      }

      if (hasReactionE2ee && result.reactions) {
        result = {
          ...result,
          reactions: await decryptMessageReactions(result.reactions, targetUid)
        };
      }
      return result;
    } catch (err) {
      console.warn('Failed to decrypt message:', msg._id, err);
    }
    return msg;
  }, [partnerUid, partner?.e2eePublicKey, user, applyDecryptedPlaintext, decryptMessageReactions]);

  // Sequential send queue to prevent 1->3->2 race conditions on the network layer
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve());

  const sortedMessages = useMemo(() => {
    return [...messages].sort((a, b) => {
      // 1. Authoritative integer sequence comparison if both have sequence assigned by server
      if (typeof a.seq === 'number' && typeof b.seq === 'number') {
        return a.seq - b.seq;
      }
      // 2. Primary timestamp comparison (using clientCreatedAt if available, or createdAt)
      const timeA = a.clientCreatedAt ? new Date(a.clientCreatedAt).getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
      const timeB = b.clientCreatedAt ? new Date(b.clientCreatedAt).getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
      const timeDiff = (Number.isNaN(timeA) ? 0 : timeA) - (Number.isNaN(timeB) ? 0 : timeB);
      if (timeDiff !== 0) return timeDiff;
      // 3. Fallback to stable ID comparison to ensure deterministic stable order
      const idA = a._id || a.clientMessageId || '';
      const idB = b._id || b.clientMessageId || '';
      return idA.localeCompare(idB);
    });
  }, [messages]);

  const visibleMessages = useMemo(() => {
    return sortedMessages.filter(msg => !user?.uid || !msg.deletedFor?.includes(user?.uid || ''));
  }, [sortedMessages, user?.uid]);

  const messageMap = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) {
      if (m._id) map.set(m._id, m);
    }
    return map;
  }, [messages]);

  const pinnedMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].isPinned) return messages[i];
    }
    return undefined;
  }, [messages]);

  // Prevent browser default behavior of opening dropped files
  useEffect(() => {
    const handleWindowDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const handleWindowDrop = (e: DragEvent) => {
      e.preventDefault();
    };

    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('drop', handleWindowDrop);

    return () => {
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('drop', handleWindowDrop);
    };
  }, []);

  const handleChatDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    chatDragCounterRef.current += 1;
    if (e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
      setIsDraggingOverChat(true);
    }
  };

  const handleChatDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    chatDragCounterRef.current -= 1;
    if (chatDragCounterRef.current <= 0) {
      chatDragCounterRef.current = 0;
      setIsDraggingOverChat(false);
    }
  };

  const handleChatDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleChatDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    chatDragCounterRef.current = 0;
    setIsDraggingOverChat(false);

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files);
      setDroppedFilesForComposer(files);
    }
  };

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (scrollContainerRef.current) {
      if (behavior === 'auto') {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      } else {
        try {
          scrollContainerRef.current.scrollTo({
            top: scrollContainerRef.current.scrollHeight,
            behavior
          });
        } catch {
          scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
        }
      }
    } else if (messagesEndRef.current) {
      try {
        messagesEndRef.current.scrollIntoView({ behavior });
      } catch {
        messagesEndRef.current.scrollIntoView();
      }
    }
  }, []);

  const scrollToBottomInstant = useCallback(() => {
    scrollToBottom('auto');
  }, [scrollToBottom]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  }, []);

  const navigateToMessage = useCallback(async (targetId: string) => {
    if (!targetId || !conversationId) return;

    const highlightAndScroll = (el: HTMLElement) => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMessageId(targetId);
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMessageId(null);
        highlightTimerRef.current = null;
      }, 2400);
    };

    // 1. Check if the element already exists in the DOM
    const existingElement = messageRefs.current.get(targetId) || (document.querySelector(`[data-message-id="${targetId}"]`) as HTMLDivElement | null);
    if (existingElement) {
      highlightAndScroll(existingElement);
      return;
    }

    if (!user) return;

    try {
      const token = await user.getIdToken();
      const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const url = `${apiUrl}/api/conversations/${conversationId}/messages/${targetId}`;
      const response = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (!response.ok) {
        showToast('Message not found');
        return;
      }

      const data = await response.json();
      if (data.message) {
        const targetMsg = normalizeMessage(data.message);

        // Fetch surrounding older messages for context
        let contextualOlder: Message[] = [];
        try {
          const contextRes = await fetch(`${apiUrl}/api/conversations/${conversationId}/messages?limit=25&before=${targetId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          if (contextRes.ok) {
            const contextData = await contextRes.json();
            contextualOlder = (contextData.messages || []).map(normalizeMessage);
          }
        } catch {
          // Contextual fetch is optional
        }

        const allToLoad = [...contextualOlder, targetMsg];
        const decryptedAll = await Promise.all(allToLoad.map(decryptMessage));

        setMessages(prev => {
          const existingIds = new Set(prev.map(m => m._id));
          const newItems = decryptedAll.filter(m => !existingIds.has(m._id));
          if (newItems.length === 0) return prev;
          return [...prev, ...newItems];
        });

        // Poll briefly until the DOM mounts the newly added message element
        let attempts = 0;
        const interval = setInterval(() => {
          attempts++;
          const el = messageRefs.current.get(targetId) || (document.querySelector(`[data-message-id="${targetId}"]`) as HTMLDivElement | null);
          if (el) {
            clearInterval(interval);
            highlightAndScroll(el);
          } else if (attempts >= 15) {
            clearInterval(interval);
          }
        }, 50);
      }
    } catch (err) {
      console.error('Failed to navigate to target message:', err);
      showToast('Could not load message');
    }
  }, [user, conversationId, decryptMessage]);

  const handleNavigateToReply = useCallback((targetId: string) => {
    navigateToMessage(targetId);
  }, [navigateToMessage]);

  useEffect(() => {
    if (jumpTarget?.id) {
      navigateToMessage(jumpTarget.id);
    }
  }, [jumpTarget, navigateToMessage]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const fetchMessages = useCallback(async () => {
    if (!user || !conversationId) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages?limit=30`;
      const response = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json();
      if (response.ok) {
        const loaded = (data.messages || []).map(normalizeMessage);
        const decryptedList = await Promise.all(loaded.map(decryptMessage));
        setMessages(decryptedList);
        setHasMoreOlderMessages(loaded.length >= 30);
        setIsLoadingOlderMessages(false);
        isLoadingOlderMessagesRef.current = false;
        // Instant scroll to bottom on initial load, reinforced with RAF after layout
        scrollToBottomInstant();
        requestAnimationFrame(() => {
          scrollToBottomInstant();
        });
        showScrollBottomRef.current = false;
        setShowScrollBottom(false);
        setUnreadCount(0);
        isNearBottomRef.current = true;

        // Bulk delivery-ack: for any partner messages that are still 'sent' (not yet delivered),
        // emit acks so the sender sees double ticks. We do this once after the initial load.
        if (socket && socket.connected) {
          const undelivered = loaded.filter(
            (m: Message) => m.senderId !== user?.uid && (m.status === 'sent' || !m.status)
          );
          undelivered.forEach((m: Message) => {
            socket.emit('message:delivery-ack', {
              messageId: m._id,
              conversationId
            });
          });
        }
      }
    } catch (err) {
      console.error('Failed to fetch messages:', err);
    } finally {
      setLoading(false);
    }
  }, [user, conversationId, scrollToBottom, decryptMessage]);

  useEffect(() => {
    setShowScrollBottom(false);
    setUnreadCount(0);
    isNearBottomRef.current = true;
    setHasMoreOlderMessages(true);
    setIsLoadingOlderMessages(false);
    isLoadingOlderMessagesRef.current = false;
    prependScrollAdjustRef.current = null;
  }, [conversationId]);

  const loadOlderMessages = useCallback(async () => {
    if (!user || !conversationId || isLoadingOlderMessagesRef.current || !hasMoreOlderMessages) return;

    // Find the earliest persistent message with a valid 24-character hex MongoDB ObjectId
    const earliestMsg = sortedMessages.find(m => /^[0-9a-fA-F]{24}$/.test(m._id));
    if (!earliestMsg) {
      setHasMoreOlderMessages(false);
      return;
    }

    setIsLoadingOlderMessages(true);
    isLoadingOlderMessagesRef.current = true;

    // Snapshot scroll dimensions before prepending
    const container = scrollContainerRef.current;
    if (container) {
      prependScrollAdjustRef.current = {
        previousScrollHeight: container.scrollHeight,
        previousScrollTop: container.scrollTop
      };
    }

    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages?limit=50&before=${earliestMsg._id}`;
      const response = await fetch(url, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json();

      if (response.ok) {
        const loaded = (data.messages || []).map(normalizeMessage);
        if (loaded.length === 0) {
          setHasMoreOlderMessages(false);
          prependScrollAdjustRef.current = null;
        } else {
          const decryptedList = await Promise.all(loaded.map(decryptMessage));
          setMessages(prev => {
            const existingIds = new Set(prev.map(m => m._id));
            const newOlder = decryptedList.filter(m => !existingIds.has(m._id));
            if (newOlder.length === 0) {
              setHasMoreOlderMessages(false);
              prependScrollAdjustRef.current = null;
              return prev;
            }
            if (loaded.length < 50) {
              setHasMoreOlderMessages(false);
            }
            return [...newOlder, ...prev];
          });
        }
      } else {
        prependScrollAdjustRef.current = null;
      }
    } catch (err) {
      console.error('Failed to load older messages:', err);
      prependScrollAdjustRef.current = null;
    } finally {
      setIsLoadingOlderMessages(false);
      isLoadingOlderMessagesRef.current = false;
    }
  }, [user, conversationId, hasMoreOlderMessages, sortedMessages, decryptMessage]);

  useEffect(() => {
    fetchMessages();
  }, [fetchMessages]);

  useEffect(() => {
    const handleViewportChange = () => {
      const vv = window.visualViewport;
      if (vv) {
        document.documentElement.style.setProperty('--vvh', `${vv.height}px`);
      } else {
        document.documentElement.style.setProperty('--vvh', `${window.innerHeight}px`);
      }

      const container = scrollContainerRef.current;
      if (!container) return;

      // If user was near bottom, keep pinned to bottom on keyboard or viewport resize
      if (isNearBottomRef.current) {
        container.scrollTop = container.scrollHeight;
        setShowScrollBottom(false);
        setUnreadCount(0);
      } else {
        // If reading older history, preserve reading position and update scroll indicators
        const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
        const isNearBottom = distanceFromBottom <= 150;
        isNearBottomRef.current = isNearBottom;
        if (isNearBottom) {
          setShowScrollBottom(false);
          setUnreadCount(0);
        }
      }
    };

    handleViewportChange();

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportChange);
      window.visualViewport.addEventListener('scroll', handleViewportChange);
    }
    window.addEventListener('resize', handleViewportChange);

    return () => {
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', handleViewportChange);
        window.visualViewport.removeEventListener('scroll', handleViewportChange);
      }
      window.removeEventListener('resize', handleViewportChange);
    };
  }, []);

  useEffect(() => {
    if (!socket || !conversationId) return;

    const joinRoom = () => {
      socket.emit('join_conversation', conversationId);
    };

    if (socket.connected) {
      joinRoom();
    }

    socket.on('connect', joinRoom);

    const handleNewMessage = async (rawMessage: any) => {
      let message = normalizeMessage(rawMessage);

      // Filter by conversationId if present
      if (message.conversationId && message.conversationId !== conversationId) {
        return;
      }

      if (message.e2ee) {
        message = await decryptMessage(message);
      }

      setMessages(prev => {
        // Prevent duplicates
        if (prev.some(m => m._id === message._id)) {
          return prev;
        }
        
        // If incoming, acknowledge delivery
        if (message.senderId !== user?.uid) {
          socket.emit('message:delivery-ack', {
            messageId: message._id,
            conversationId
          });
        }

        let next: Message[];
        // Reconcile optimistic message
        if (message.clientMessageId) {
          const index = prev.findIndex(m => 
            (m.clientMessageId && m.clientMessageId === message.clientMessageId) || 
            (m._id && m._id === message.clientMessageId)
          );
          if (index !== -1) {
            next = [...prev];
            next[index] = message;
            return next;
          }
        }
        next = [...prev, message];
        return next;
      });

      const container = scrollContainerRef.current;
      const isCurrentlyNearBottom = container
        ? (container.scrollHeight - container.scrollTop - container.clientHeight <= 150)
        : isNearBottomRef.current;

      const isOwnMessage = message.senderId === user?.uid;

      setIsPartnerTyping(false);
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }

      if (isCurrentlyNearBottom || isOwnMessage) {
        setTimeout(() => scrollToBottom('smooth'), 50);
        setShowScrollBottom(false);
        setUnreadCount(0);
        isNearBottomRef.current = true;
      } else {
        setShowScrollBottom(true);
        setUnreadCount(prev => prev + 1);
      }
    };

    const handleTypingStart = (data: { conversationId: string, userId: string }) => {
      if (data.conversationId !== conversationId) return;
      if (data.userId === user?.uid) return;

      setIsPartnerTyping(true);
      const container = scrollContainerRef.current;
      const isCurrentlyNearBottom = container
        ? (container.scrollHeight - container.scrollTop - container.clientHeight <= 150)
        : isNearBottomRef.current;
      if (isCurrentlyNearBottom) {
        setTimeout(scrollToBottom, 50);
      }

      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
      typingTimeoutRef.current = setTimeout(() => {
        setIsPartnerTyping(false);
        typingTimeoutRef.current = null;
      }, 3500);
    };

    const handleTypingStop = (data: { conversationId: string, userId: string }) => {
      if (data.conversationId !== conversationId) return;
      if (data.userId === user?.uid) return;

      setIsPartnerTyping(false);
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
    };

    const handleStatusUpdate = (data: { messageId: string, status: string }) => {
      setMessages(prev => prev.map(m => 
        m._id === data.messageId ? { ...m, status: data.status as any } : m
      ));
    };

    const handleReaction = async (data: {
      messageId: string;
      senderId: string;
      emoji: string | null;
      e2ee?: { ciphertext: string; iv: string; version?: number; senderPub?: string; recipientPub?: string } | null;
    }) => {
      let resolvedEmoji = data.emoji;
      if (data.e2ee?.ciphertext && data.e2ee?.iv && partnerUid) {
        const plain = await e2eeService.decrypt({
          ciphertext: data.e2ee.ciphertext,
          iv: data.e2ee.iv,
          version: data.e2ee.version || 1,
          senderPub: data.e2ee.senderPub,
          recipientPub: data.e2ee.recipientPub
        }, partnerUid);
        if (plain) resolvedEmoji = plain;
      }

      setMessages(prev => prev.map(m => {
        if (m._id === data.messageId) {
          const otherReactions = (m.reactions || []).filter(r => r.senderId !== data.senderId);
          return {
            ...m,
            reactions: resolvedEmoji
              ? [...otherReactions, { senderId: data.senderId, emoji: resolvedEmoji, ...(data.e2ee ? { e2ee: { ...data.e2ee, version: data.e2ee.version || 1 } } : {}) }]
              : otherReactions
          };
        }
        return m;
      }));
    };

    const handleUpdate = async (updatedMessage: any) => {
      let normalized = normalizeMessage(updatedMessage);
      if (normalized.e2ee) {
        normalized = await decryptMessage(normalized);
      }
      setMessages(prev => prev.map(m => 
        m._id === normalized._id ? normalized : m
      ));
    };

    const handleDeleteEvent = (data: { messageId: string, conversationId: string, everyone?: boolean, deletedAt?: string }) => {
      if (data.conversationId !== conversationId) return;
      if (data.everyone === false) {
        // Delete for me: remove message completely from local view (Req 09)
        setMessages(prev => prev.filter(msg => msg._id !== data.messageId));
      } else {
        // Delete for everyone: update with deleted placeholder
        setMessages(prev => prev.map(msg => 
          msg._id === data.messageId ? { ...msg, deletedAt: data.deletedAt || new Date().toISOString(), text: 'This message was deleted' } : msg
        ));
      }
    };

    const handlePollUpdate = (data: { messageId: string; poll: PollData }) => {
      setMessages(prev => prev.map(m => m._id === data.messageId ? { ...m, poll: data.poll } : m));
    };

    const handlePinUpdate = (data: { messageId: string; isPinned: boolean; pinnedAt?: string; pinnedBy?: string }) => {
      setMessages(prev => prev.map(m => m._id === data.messageId ? { ...m, isPinned: data.isPinned, pinnedAt: data.pinnedAt, pinnedBy: data.pinnedBy } : m));
    };

    const handleStarUpdate = (data: { messageId: string; starredBy: string[] }) => {
      setMessages(prev => prev.map(m => m._id === data.messageId ? { ...m, starredBy: data.starredBy } : m));
    };

    const handleLiveLocationUpdate = async (data: {
      messageId: string;
      e2ee?: { ciphertext: string; iv: string; version?: number; senderPub?: string; recipientPub?: string };
      latitude?: number;
      longitude?: number;
      accuracy?: number;
      speed?: number;
      heading?: number;
    }) => {
      let coords: { latitude?: number; longitude?: number; accuracy?: number; speed?: number; heading?: number } = data;
      if (data.e2ee && data.e2ee.ciphertext && data.e2ee.iv && partnerUid) {
        const plain = await e2eeService.decrypt({
          ciphertext: data.e2ee.ciphertext,
          iv: data.e2ee.iv,
          version: data.e2ee.version || 1,
          senderPub: data.e2ee.senderPub,
          recipientPub: data.e2ee.recipientPub
        }, partnerUid);
        if (!plain) return;
        try {
          coords = JSON.parse(plain);
        } catch {
          return;
        }
      }
      if (typeof coords.latitude !== 'number' || typeof coords.longitude !== 'number') return;

      setMessages(prev => prev.map(m => {
        if (m._id === data.messageId || m.clientMessageId === data.messageId) {
          return {
            ...m,
            location: {
              ...m.location!,
              latitude: coords.latitude!,
              longitude: coords.longitude!,
              accuracy: coords.accuracy ?? m.location?.accuracy,
              speed: coords.speed ?? m.location?.speed,
              heading: coords.heading ?? m.location?.heading
            }
          };
        }
        return m;
      }));
    };

    const handleLiveLocationStop = (data: { messageId: string; stoppedAt: string }) => {
      setMessages(prev => prev.map(m => {
        if (m._id === data.messageId || m.clientMessageId === data.messageId) {
          return {
            ...m,
            location: {
              ...m.location!,
              stoppedAt: data.stoppedAt
            }
          };
        }
        return m;
      }));
    };

    const handleConversationCleared = (data: { conversationId: string; clearMediaAndStarred: boolean }) => {
      if (data.conversationId !== conversationId) return;
      if (data.clearMediaAndStarred) {
        setMessages([]);
      } else {
        setMessages(prev => prev.filter(m => 
          (m.type && ['image', 'video', 'file', 'audio'].includes(m.type)) ||
          (user?.uid && m.starredBy && m.starredBy.includes(user.uid))
        ));
      }
    };

    socket.on('new_message', handleNewMessage);
    socket.on('typing:start', handleTypingStart);
    socket.on('typing:stop', handleTypingStop);
    socket.on('message:status-update', handleStatusUpdate);
    socket.on('message:reaction', handleReaction);
    socket.on('message:update', handleUpdate);
    socket.on('message:delete', handleDeleteEvent);
    socket.on('poll:update', handlePollUpdate);
    socket.on('message:pin', handlePinUpdate);
    socket.on('message:unpin', handlePinUpdate);
    socket.on('message:star', handleStarUpdate);
    socket.on('location:live_update', handleLiveLocationUpdate);
    socket.on('location:live_stop', handleLiveLocationStop);
    socket.on('conversation:cleared', handleConversationCleared);

    return () => {
      socket.off('connect', joinRoom);
      socket.off('new_message', handleNewMessage);
      socket.off('typing:start', handleTypingStart);
      socket.off('typing:stop', handleTypingStop);
      socket.off('message:status-update', handleStatusUpdate);
      socket.off('message:reaction', handleReaction);
      socket.off('message:update', handleUpdate);
      socket.off('message:delete', handleDeleteEvent);
      socket.off('poll:update', handlePollUpdate);
      socket.off('message:pin', handlePinUpdate);
      socket.off('message:unpin', handlePinUpdate);
      socket.off('message:star', handleStarUpdate);
      socket.off('location:live_update', handleLiveLocationUpdate);
      socket.off('location:live_stop', handleLiveLocationStop);
      socket.off('conversation:cleared', handleConversationCleared);
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
    };
  }, [socket, conversationId, user?.uid, partnerUid, scrollToBottom, decryptMessage]);

  const handleMessageVisible = useCallback((msgId: string) => {
    if (socket && conversationId) {
      socket.emit('message:read-ack', {
        messageId: msgId,
        conversationId
      });
    }
  }, [socket, conversationId]);

  // Active Live Location GPS Watcher for sender
  const activeLiveMsgIdsKey = useMemo(() => {
    if (!user) return '';
    return messages
      .filter(
        m => m.senderId === user.uid && 
             m.location?.isLive && 
             (!m.location.liveUntil || new Date(m.location.liveUntil) > new Date()) && 
             !m.location.stoppedAt
      )
      .map(m => m._id)
      .sort()
      .join(',');
  }, [messages, user]);

  const activeLiveMsgsRef = useRef<Message[]>([]);
  useEffect(() => {
    activeLiveMsgsRef.current = messages.filter(
      m => m.senderId === user?.uid && 
           m.location?.isLive && 
           (!m.location.liveUntil || new Date(m.location.liveUntil) > new Date()) && 
           !m.location.stoppedAt
    );
  }, [messages, user?.uid]);

  useEffect(() => {
    if (!socket || !user || !conversationId || !activeLiveMsgIdsKey) return;
    if (!('geolocation' in navigator)) return;

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        if (!partnerUid || !e2eeService.hasSession(partnerUid)) return;
        const { latitude, longitude, accuracy, speed, heading } = pos.coords;
        const enc = await e2eeService.encrypt(
          JSON.stringify({
            latitude,
            longitude,
            accuracy: Math.round(accuracy),
            speed,
            heading
          }),
          partnerUid
        );
        if (!enc) return;
        activeLiveMsgsRef.current.forEach(msg => {
          socket.emit('location:live_update', {
            conversationId,
            messageId: msg._id,
            e2ee: { ...enc, version: 1 }
          });
        });
      },
      (err) => {
        console.warn('[WIBBY LIVE LOCATION] GPS watch error:', err);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [activeLiveMsgIdsKey, socket, user?.uid, partnerUid, conversationId]);

  const handleStopLiveLocation = useCallback(async (messageId: string) => {
    const previousMsg = messageMap.get(messageId);
    const previousStoppedAt = previousMsg?.location?.stoppedAt;
    const optimisticStoppedAt = new Date().toISOString();

    setMessages(prev => prev.map(m =>
      m._id === messageId && m.location
        ? { ...m, location: { ...m.location, stoppedAt: optimisticStoppedAt } }
        : m
    ));

    try {
      const token = await user?.getIdToken();
      const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const res = await fetch(`${apiUrl}/api/conversations/${conversationId}/messages/${messageId}/stop-live`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });
      if (!res.ok) {
        throw new Error(`Failed to stop live location (${res.status})`);
      }
      if (socket) {
        socket.emit('location:live_stop', { conversationId, messageId });
      }
    } catch (err) {
      console.error('Failed to stop live location:', err);
      setMessages(prev => prev.map(m =>
        m._id === messageId && m.location
          ? { ...m, location: { ...m.location, stoppedAt: previousStoppedAt } }
          : m
      ));
      showToast('Could not stop live location. Please try again.');
    }
  }, [socket, user, conversationId, messageMap, showToast]);

  const handleTyping = useCallback((isTyping: boolean) => {
    if (socket && conversationId) {
      socket.emit(isTyping ? 'typing:start' : 'typing:stop', { conversationId });
    }
  }, [socket, conversationId]);

  const handleSend = async (
    text: string, 
    forwardedFromMessageId?: string, 
    mediaProps?: Partial<Message>,
    explicitReplyToMessageId?: string
  ) => {
    if (!user || !conversationId) return;

    let e2eeData: { ciphertext: string; iv: string; version: number } | undefined;

    // Strict E2EE: Always require partnerUid and ECDH+AES-GCM encryption. Never fall back to plaintext.
    if (!partnerUid) {
      showToast('Message blocked: Partner key is unavailable for E2EE.');
      throw new Error('E2EE partner unavailable');
    }

    await e2eeReadyRef.current;
    if (!e2eeService.hasSession(partnerUid)) {
      try {
        const token = await user.getIdToken();
        await e2eeService.init(user.uid, token);
        await e2eeService.ensureSession(partnerUid, partner?.e2eePublicKey, token);
      } catch (err) {
        console.warn('[E2EE] Key exchange check error:', err);
      }
    }

    if (e2eeService.hasSession(partnerUid)) {
      try {
        // If mediaProps are attached, encrypt metadata alongside text
        const payloadToEncrypt = mediaProps?.fileName ? JSON.stringify({
          text,
          fileName: mediaProps.fileName,
          fileSize: mediaProps.fileSize,
          mimeType: mediaProps.mimeType
        }) : text;

        const enc = await e2eeService.encrypt(payloadToEncrypt, partnerUid);
        if (enc) {
          e2eeData = { ...enc, version: 1 };
        }
      } catch (err) {
        console.error('[E2EE] Encryption failed:', err);
      }
    }

    // CRITICAL: Block sending if E2EE encryption failed or partner key is missing. NEVER silently fall back to plaintext.
    if (!e2eeData) {
      showToast('Message blocked: E2EE key for partner is unavailable. Plaintext fallback is disabled.');
      throw new Error('E2EE key unavailable');
    }

    const replyTargetId = explicitReplyToMessageId || (replyingTo ? replyingTo.id : undefined);
    // Immediately clear reply mode when message is accepted into send flow
    setReplyingTo(null);

    const tempId = generateUUID();
    const tempMsg: Message = {
      _id: tempId,
      clientMessageId: tempId,
      conversationId,
      senderId: user.uid,
      text,
      e2ee: e2eeData,
      type: mediaProps?.type || 'text',
      mediaUrl: mediaProps?.mediaUrl,
      mediaKey: mediaProps?.mediaKey,
      mimeType: mediaProps?.mimeType,
      fileName: mediaProps?.fileName,
      fileSize: mediaProps?.fileSize,
      thumbnailUrl: mediaProps?.thumbnailUrl,
      createdAt: new Date().toISOString(),
      status: 'sent',
      replyToMessageId: replyTargetId,
      forwardedFromMessageId
    };

    setMessages(prev => [...prev, tempMsg]);
    setShowScrollBottom(false);
    setUnreadCount(0);
    isNearBottomRef.current = true;
    setTimeout(() => scrollToBottom('smooth'), 50);

    sendQueueRef.current = sendQueueRef.current.then(async () => {
      try {
        const token = await user.getIdToken();
        const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages`;
        
        // Plaintext NEVER reaches the server or MongoDB Atlas for encrypted messages
        const payload: any = { 
          text: e2eeData ? '[Encrypted Message]' : text, 
          e2ee: e2eeData,
          clientMessageId: tempId,
          clientCreatedAt: tempMsg.createdAt,
          type: mediaProps?.type || 'text',
          mediaUrl: mediaProps?.mediaUrl,
          mediaKey: mediaProps?.mediaKey,
          mimeType: mediaProps?.mimeType,
          fileName: mediaProps?.fileName,
          fileSize: mediaProps?.fileSize,
          thumbnailUrl: mediaProps?.thumbnailUrl
        };
        if (replyTargetId) {
          payload.replyToMessageId = replyTargetId;
        }
        if (forwardedFromMessageId) {
          payload.forwardedFromMessageId = forwardedFromMessageId;
        }

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify(payload)
        });

        if (!response.ok) throw new Error('Failed to send');

        const data = await response.json();
        const normalizedSent = normalizeMessage(data.message);
        if (e2eeData) {
          normalizedSent.text = text;
        }
        setMessages(prev => prev.map(m => m.clientMessageId === tempId || m._id === tempId ? normalizedSent : m));
      } catch (err) {
        console.error('Send error:', err);
        setMessages(prev => prev.map(m => m.clientMessageId === tempId || m._id === tempId ? { ...m, status: 'failed' } : m));
      }
    });

    return sendQueueRef.current;
  };

  const handleSendSpecial = async (specialData: { 
    type: string; 
    poll?: any; 
    location?: any; 
    contact?: any; 
    sticker?: any;
    mediaUrl?: string;
    gifUrl?: string;
    fileName?: string;
    mimeType?: string;
    text?: string;
  }) => {
    if (!user || !conversationId) return;

    let e2eeData: { ciphertext: string; iv: string; version: number } | undefined;

    // Strict E2EE for special/GIF messages (never silently fall back to plaintext)
    if (!partnerUid) {
      showToast('Message blocked: Partner key is unavailable for E2EE.');
      return;
    }

    await e2eeReadyRef.current;
    if (!e2eeService.hasSession(partnerUid)) {
      try {
        const token = await user.getIdToken();
        await e2eeService.init(user.uid, token);
        await e2eeService.ensureSession(partnerUid, partner?.e2eePublicKey, token);
      } catch (err) {
        console.warn('[E2EE] Key exchange check error:', err);
      }
    }

    if (e2eeService.hasSession(partnerUid)) {
      try {
        const encPayload = JSON.stringify({
          type: specialData.type,
          text: specialData.text || '',
          gifUrl: specialData.gifUrl || specialData.mediaUrl,
          fileName: specialData.fileName,
          poll: specialData.poll,
          location: specialData.location,
          contact: specialData.contact,
          sticker: specialData.sticker
        });
        const enc = await e2eeService.encrypt(encPayload, partnerUid);
        if (enc) {
          e2eeData = { ...enc, version: 1 };
        }
      } catch (err) {
        console.error('[E2EE] Special payload encryption failed:', err);
      }
    }

    // Block sending if E2EE encryption failed
    if (!e2eeData) {
      showToast('Message blocked: E2EE key for partner is unavailable. Plaintext fallback is disabled.');
      return;
    }

    const replyTargetId = replyingTo?.id;
    setReplyingTo(null);

    const tempId = generateUUID();
    const tempMsg: Message = {
      _id: tempId,
      clientMessageId: tempId,
      conversationId,
      senderId: user.uid,
      type: specialData.type as any,
      e2ee: e2eeData,
      poll: specialData.poll,
      location: specialData.location,
      contact: specialData.contact,
      sticker: specialData.sticker,
      mediaUrl: specialData.mediaUrl,
      gifUrl: specialData.gifUrl || specialData.mediaUrl,
      fileName: specialData.fileName,
      mimeType: specialData.mimeType,
      text: specialData.text,
      replyToMessageId: replyTargetId,
      createdAt: new Date().toISOString(),
      status: 'sent'
    };

    setMessages(prev => [...prev, tempMsg]);
    setShowScrollBottom(false);
    setUnreadCount(0);
    isNearBottomRef.current = true;
    setTimeout(() => scrollToBottom('smooth'), 50);

    sendQueueRef.current = sendQueueRef.current.then(async () => {
      try {
        const token = await user.getIdToken();
        const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages`;
        const isStructuredServerFeature = specialData.type === 'poll' || specialData.type === 'location';
        const requestBody: Record<string, any> = {
          type: specialData.type,
          text: `[Encrypted ${specialData.type.toUpperCase()}]`,
          e2ee: e2eeData,
          fileName: specialData.fileName,
          mimeType: specialData.mimeType,
          clientMessageId: tempId,
          clientCreatedAt: tempMsg.createdAt,
          replyToMessageId: replyTargetId
        };
        if (isStructuredServerFeature) {
          if (specialData.poll) requestBody.poll = specialData.poll;
          if (specialData.location) {
            // Only send non-coordinate live scheduling metadata; coordinates/name/address stay strictly in E2EE ciphertext
            requestBody.location = {
              isLive: Boolean(specialData.location.isLive),
              ...(specialData.location.liveUntil ? { liveUntil: specialData.location.liveUntil } : {}),
              ...(specialData.location.stoppedAt !== undefined ? { stoppedAt: specialData.location.stoppedAt } : {})
            };
          }
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify(requestBody)
        });

        if (!res.ok) throw new Error('Failed to send special message');
        const data = await res.json();
        const normalized = normalizeMessage(data.message);
        normalized.text = specialData.text;
        normalized.gifUrl = specialData.gifUrl || specialData.mediaUrl;
        normalized.contact = specialData.contact || normalized.contact;
        normalized.sticker = specialData.sticker || normalized.sticker;
        normalized.poll = specialData.poll || normalized.poll;
        normalized.location = specialData.location || normalized.location;
        setMessages(prev => prev.map(m => m.clientMessageId === tempId || m._id === tempId ? normalized : m));
      } catch (err) {
        console.error('Special send error:', err);
        setMessages(prev => prev.map(m => m.clientMessageId === tempId || m._id === tempId ? { ...m, status: 'failed' } : m));
      }
    });

    return sendQueueRef.current;
  };

  const handleVotePoll = useCallback(async (msgId: string, optionIndex: number) => {
    if (!user || !conversationId) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}/poll/vote`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ optionIndex })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.poll) {
          setMessages(prev => prev.map(m => m._id === msgId ? { ...m, poll: data.poll } : m));
        }
      }
    } catch (err) {
      console.error('Poll vote error:', err);
    }
  }, [user, conversationId]);

  const handleToggleStar = async (msgId: string) => {
    if (!user || !conversationId) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}/star`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setMessages(prev => prev.map(m => m._id === msgId ? { ...m, starredBy: data.starredBy } : m));
        showToast(data.starred ? 'Starred ⭐' : 'Unstarred');
      }
    } catch (err) {
      console.error('Star error:', err);
    }
  };

  const handleTogglePin = async (msgId: string) => {
    if (!user || !conversationId) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}/pin`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setMessages(prev => prev.map(m => m._id === msgId ? { ...m, isPinned: data.isPinned, pinnedAt: data.pinnedAt, pinnedBy: data.pinnedBy } : m));
        showToast(data.isPinned ? 'Pinned 📌' : 'Unpinned');
      }
    } catch (err) {
      console.error('Pin error:', err);
    }
  };

  const handleMediaSent = useCallback(async (rawMediaMsg: any) => {
    let newMediaMsg = normalizeMessage(rawMediaMsg);
    if (newMediaMsg.e2ee && newMediaMsg.text?.startsWith('[Encrypted')) {
      newMediaMsg = await decryptMessage(newMediaMsg);
    }
    setMessages(prev => {
      if (prev.some(m => m._id === newMediaMsg._id)) return prev;
      if (newMediaMsg.clientMessageId) {
        const index = prev.findIndex(m => 
          (m.clientMessageId && m.clientMessageId === newMediaMsg.clientMessageId) || 
          (m._id && m._id === newMediaMsg.clientMessageId)
        );
        if (index !== -1) {
          const next = [...prev];
          next[index] = newMediaMsg;
          return next;
        }
      }
      return [...prev, newMediaMsg];
    });
    showScrollBottomRef.current = false;
    setShowScrollBottom(false);
    setUnreadCount(0);
    isNearBottomRef.current = true;
    setTimeout(() => scrollToBottom('smooth'), 50);
  }, [scrollToBottom, decryptMessage]);

  const handleRetry = async (msg: Message) => {
    setMessages(prev => prev.filter(m => m._id !== msg._id));
    handleSend(
      msg.text || '', 
      msg.forwardedFromMessageId || undefined, 
      {
        type: msg.type,
        mediaUrl: msg.mediaUrl,
        mediaKey: msg.mediaKey,
        mimeType: msg.mimeType,
        fileName: msg.fileName,
        fileSize: msg.fileSize,
        thumbnailUrl: msg.thumbnailUrl
      },
      msg.replyToMessageId || undefined
    ).catch(() => {});
  };

  const handleImageClick = useCallback((m: Message) => {
    setSelectedLightboxMsg(m);
  }, []);

  const handleOpenLink = useCallback((url: string, title?: string) => {
    setLinkPlayer({ url, title });
  }, []);

  const handleDownloadFile = useCallback(async (msg: Message) => {
    if (!msg.mediaUrl) return;
    try {
      await downloadMediaFile(conversationId, msg.mediaUrl, msg.fileName || 'download');
    } catch (err) {
      console.error('Download error:', err);
      showToast('Failed to download file');
    }
  }, [conversationId]);

  const handleEditSubmit = async (msgId: string, newText: string) => {
    if (!user || !conversationId) return;
    if (!partnerUid) {
      showToast('Edit blocked: Partner E2EE key unavailable.');
      return;
    }

    await e2eeReadyRef.current;
    const token = await user.getIdToken();
    if (!e2eeService.hasSession(partnerUid)) {
      await e2eeService.init(user.uid, token);
      await e2eeService.ensureSession(partnerUid, partner?.e2eePublicKey, token);
    }

    const enc = await e2eeService.encrypt(newText, partnerUid);
    if (!enc) {
      showToast('Edit blocked: E2EE encryption failed.');
      return;
    }

    setMessages(prev => prev.map(m => 
      m._id === msgId ? { ...m, text: newText, e2ee: enc } : m
    ));

    try {
      await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ text: '[Encrypted Message]', e2ee: enc })
      });
    } catch (err) {
      console.error('Edit error:', err);
    }
  };

  const renderStatusTicks = (status: string) => {
    const neutralColor = 'rgba(240, 243, 255, 0.95)';
    const blueColor = '#38BDF8';
    const errorColor = 'var(--wibby-danger, #EF4444)';

    switch (status) {
      case 'sending':
        return (
          <span className="tick sending" title="Sending...">
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none">
              <circle cx="6" cy="6" r="5" stroke={neutralColor} strokeWidth="1.4"/>
              <path d="M6 3.5V6L7.5 7.5" stroke={neutralColor} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </span>
        );
      case 'sent':
        return (
          <span className="tick sent" title="Sent">
            <svg width="15" height="11" viewBox="0 0 18 12" fill="none">
              <path d="M4 7L7 10L13 4" stroke={neutralColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </span>
        );
      case 'delivered':
        return (
          <span className="tick delivered" title="Delivered">
            <svg width="16" height="11" viewBox="0 0 19 12" fill="none">
              <path d="M3 7L6 10L12 4" stroke={neutralColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M8 7L11 10L17 4" stroke={neutralColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </span>
        );
      case 'seen':
        return (
          <span className="tick seen" title="Seen">
            <svg width="16" height="11" viewBox="0 0 19 12" fill="none">
              <path d="M3 7L6 10L12 4" stroke={blueColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M8 7L11 10L17 4" stroke={blueColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </span>
        );
      case 'failed':
        return (
          <span className="tick failed" title="Failed to send">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={errorColor} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </span>
        );
      default:
        return null;
    }
  };

  const handleContextMenu = useCallback((e: React.MouseEvent, msgId: string) => {
    e.preventDefault();
    if (Date.now() - touchLongPressAtRef.current < 800) {
      return;
    }
    setActiveActionBar(null);
    setContextMenu({ msgId, x: e.clientX, y: e.clientY });
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const openActionBarForMessage = useCallback((msgId: string, isOwnMsg: boolean) => {
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    const wrapper = messageRefs.current.get(msgId);
    const bubble = wrapper?.querySelector('.message-bubble') as HTMLElement | null;
    if (!bubble) return;
    const anchorRect = bubble.getBoundingClientRect();
    setActiveActionBar({ msgId, anchorRect, isOwn: isOwnMsg });
  }, []);

  const scheduleCloseActionBar = useCallback((msgId: string) => {
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
    hoverCloseTimerRef.current = setTimeout(() => {
      setActiveActionBar(prev => (prev?.msgId === msgId ? null : prev));
      hoverCloseTimerRef.current = null;
    }, 260);
  }, []);

  const handleScroll = useCallback(() => {
    if (contextMenuRef.current) closeContextMenu();
    if (emojiPickerRef.current) setEmojiPicker(null);
    if (activeActionBarRef.current) setActiveActionBar(null);

    const container = scrollContainerRef.current;
    if (!container) return;

    // Upward pagination trigger: When within 150px of top
    if (container.scrollTop <= 150 && hasMoreOlderMessages && !isLoadingOlderMessagesRef.current) {
      loadOlderMessages();
    }

    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isNearBottom = distanceFromBottom <= 150;

    isNearBottomRef.current = isNearBottom;

    if (isNearBottom) {
      if (showScrollBottomRef.current) {
        showScrollBottomRef.current = false;
        setShowScrollBottom(false);
      }
      setUnreadCount(prev => (prev !== 0 ? 0 : prev));
    } else if (!showScrollBottomRef.current) {
      showScrollBottomRef.current = true;
      setShowScrollBottom(true);
    }
  }, [closeContextMenu, hasMoreOlderMessages, loadOlderMessages]);

  const handleJumpToLatest = useCallback(() => {
    isNearBottomRef.current = true;
    setUnreadCount(0);
    scrollToBottom('smooth');
    setTimeout(() => {
      const container = scrollContainerRef.current;
      if (container) {
        const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
        if (distanceFromBottom <= 150) {
          setShowScrollBottom(false);
        }
      }
    }, 400);
  }, [scrollToBottom]);

  const handleReactionSubmit = async (msgId: string, emoji: string) => {
    if (!user || !conversationId) return;
    closeContextMenu();
    setActiveActionBar(null);

    // Compute the final emoji to send FIRST, from the current snapshot — before the optimistic update mutates state
    const currentMsg = messages.find(msg => msg._id === msgId);
    const existingUserReaction = (currentMsg?.reactions || []).find(r => r.senderId === user.uid);
    const isToggleOff = existingUserReaction?.emoji === emoji;
    const finalEmojiToSubmit = isToggleOff ? null : emoji;

    let reactionE2ee: { ciphertext: string; iv: string; version: number; senderPub?: string; recipientPub?: string } | undefined;
    if (finalEmojiToSubmit) {
      if (!partnerUid) {
        showToast('Reaction blocked: Partner E2EE key unavailable.');
        return;
      }
      await e2eeReadyRef.current;
      if (!e2eeService.hasSession(partnerUid)) {
        try {
          const t = await user.getIdToken();
          await e2eeService.init(user.uid, t);
          await e2eeService.ensureSession(partnerUid, partner?.e2eePublicKey, t);
        } catch {}
      }
      const enc = await e2eeService.encrypt(finalEmojiToSubmit, partnerUid);
      if (!enc) {
        showToast('Reaction blocked: E2EE encryption unavailable.');
        return;
      }
      reactionE2ee = { ...enc, version: 1 };
    }

    // Snapshot prior reactions for automatic rollback if the server rejects the update
    const previousReactions = currentMsg?.reactions ? [...currentMsg.reactions] : [];

    // Optimistic UI update
    setMessages(prev => prev.map(m => {
      if (m._id === msgId) {
        const otherReactions = (m.reactions || []).filter(r => r.senderId !== user.uid);
        return {
          ...m,
          reactions: finalEmojiToSubmit
            ? [...otherReactions, { senderId: user.uid, emoji: finalEmojiToSubmit, e2ee: reactionE2ee }]
            : otherReactions
        };
      }
      return m;
    }));

    try {
      const token = await user.getIdToken();
      const res = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}/reactions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(
          finalEmojiToSubmit
            ? { emoji: '[Encrypted Reaction]', e2ee: reactionE2ee }
            : { emoji: null }
        )
      });
      if (!res.ok) {
        throw new Error(`Reaction failed (${res.status})`);
      }
    } catch (err) {
      console.error('Reaction error:', err);
      setMessages(prev => prev.map(m =>
        m._id === msgId ? { ...m, reactions: previousReactions } : m
      ));
      showToast('Could not update reaction. Please try again.');
    }
  };

  const handleReactionSubmitRef = useRef(handleReactionSubmit);
  handleReactionSubmitRef.current = handleReactionSubmit;

  const handleDelete = async (msgId: string, everyone = false) => {
    if (!user || !conversationId) return;
    closeContextMenu();

    if (!everyone) {
      // Delete for me: immediately hide from local view
      setMessages(prev => prev.filter(m => m._id !== msgId));
    }

    try {
      const token = await user.getIdToken();
      await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/conversations/${conversationId}/messages/${msgId}?everyone=${everyone}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
    } catch (err) {
      console.error('Delete error:', err);
    }
  };

  const handleCopy = (msgId: string) => {
    const msg = messages.find(m => m._id === msgId);
    if (msg) {
      const textToCopy = msg.text || msg.fileName || '';
      navigator.clipboard.writeText(textToCopy);
      showToast('Copied ✓');
      closeContextMenu();
    }
  };

  const handleForward = (msgId: string) => {
    const msg = messages.find(m => m._id === msgId);
    if (msg) {
      if (window.confirm('Forward this message to the current conversation?')) {
        handleSend(msg.text || '', msg._id, {
          type: msg.type,
          mediaUrl: msg.mediaUrl,
          mediaKey: msg.mediaKey,
          mimeType: msg.mimeType,
          fileName: msg.fileName,
          fileSize: msg.fileSize,
          thumbnailUrl: msg.thumbnailUrl
        }).catch(() => {});
      }
      closeContextMenu();
    }
  };

  const activeMessage = contextMenu ? messages.find(m => m._id === contextMenu.msgId) : null;

  const handleReplyClick = useCallback((msgId: string) => {
    const msg = messages.find(m => m._id === msgId);
    if (msg) {
      setReplyingTo({ 
        id: msgId, 
        text: getMediaReplySnippet(msg), 
        sender: msg.senderId === user?.uid ? 'You' : (partnerName || 'Them') 
      });
      setEditingMessage(null);
      closeContextMenu();
    }
  }, [messages, user?.uid, partnerName, closeContextMenu]);

  const handleEditClick = useCallback((msgId: string) => {
    const msg = messages.find(m => m._id === msgId);
    if (msg && (!msg.type || msg.type === 'text')) {
      const msgAge = Date.now() - new Date(msg.createdAt).getTime();
      if (msgAge > 120000) {
        showToast('Messages can only be edited within 2 minutes');
        closeContextMenu();
        return;
      }
      setEditingMessage({ id: msgId, text: msg.text || '' });
      setReplyingTo(null);
      closeContextMenu();
    }
  }, [messages, closeContextMenu, showToast]);

  const handleQuickEdit = useCallback(() => {
    const now = Date.now();
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.senderId === user?.uid && !msg.deletedAt && (!msg.type || msg.type === 'text') && msg.text) {
        const age = now - new Date(msg.createdAt).getTime();
        if (age <= 120000) {
          setEditingMessage({ id: msg._id, text: msg.text });
          setReplyingTo(null);
          return;
        }
      }
    }
  }, [messages, user?.uid]);

  const cancelReplyOrEdit = useCallback(() => {
    setReplyingTo(null);
    setEditingMessage(null);
  }, []);

  const handleBulkDelete = async () => {
    if (!window.confirm(`Delete ${selectedMessages.size} messages?`)) return;
    for (const msgId of selectedMessages) {
      await handleDelete(msgId, false);
    }
    setIsSelectMode(false);
    setSelectedMessages(new Set());
  };

  const handleBulkCopy = () => {
    const text = messages
      .filter(m => selectedMessages.has(m._id))
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map(m => m.text || m.fileName || '')
      .join('\n');
    navigator.clipboard.writeText(text);
    showToast('Copied ✓');
    setIsSelectMode(false);
    setSelectedMessages(new Set());
  };

  const handleBulkForward = async () => {
    if (!window.confirm(`Forward ${selectedMessages.size} messages to this conversation?`)) return;
    const msgsToForward = messages
      .filter(m => selectedMessages.has(m._id))
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    
    for (const msg of msgsToForward) {
      handleSend(msg.text || '', msg._id, {
        type: msg.type,
        mediaUrl: msg.mediaUrl,
        mediaKey: msg.mediaKey,
        mimeType: msg.mimeType,
        fileName: msg.fileName,
        fileSize: msg.fileSize,
        thumbnailUrl: msg.thumbnailUrl
      }).catch(() => {});
    }
    setIsSelectMode(false);
    setSelectedMessages(new Set());
  };

  const toggleSelection = (msgId: string) => {
    setSelectedMessages(prev => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  const currentUserUidRef = useRef<string | undefined>(user?.uid);
  currentUserUidRef.current = user?.uid;

  const renderReactions = useCallback((msgId: string, reactions?: Message['reactions']) => {
    if (!reactions || reactions.length === 0) return null;

    const uid = currentUserUidRef.current;
    const grouped = reactions.reduce((acc, r) => {
      const emoji = r.emoji && !r.emoji.startsWith('[Encrypted') ? r.emoji : null;
      if (!emoji) return acc;
      if (!acc[emoji]) acc[emoji] = { count: 0, isMine: false };
      acc[emoji].count += 1;
      if (uid && r.senderId === uid) acc[emoji].isMine = true;
      return acc;
    }, {} as Record<string, { count: number; isMine: boolean }>);

    const entries = Object.entries(grouped);
    if (entries.length === 0) return null;

    return (
      <div className="message-reactions">
        {entries.map(([emoji, info]) => (
          <button
            type="button"
            key={emoji}
            className={`reaction-badge ${info.isMine ? 'is-mine' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              handleReactionSubmitRef.current(msgId, emoji);
            }}
            title={info.isMine ? `Remove ${emoji} reaction` : `React with ${emoji}`}
            aria-label={info.isMine ? `Remove ${emoji} reaction` : `React with ${emoji}`}
            aria-pressed={info.isMine}
          >
            <span className="reaction-emoji">{emoji}</span>
            {info.count > 1 && <span className="reaction-count">{info.count}</span>}
          </button>
        ))}
      </div>
    );
  }, []);

  if (loading) {
    return (
      <div className="message-area loading">
        <div className="empty-state-pulse" />
      </div>
    );
  }

  const renderDateSeparator = (dateStr: string) => {
    const date = new Date(dateStr);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    
    let label = date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    if (date.toDateString() === today.toDateString()) label = 'Today';
    else if (date.toDateString() === yesterday.toDateString()) label = 'Yesterday';
    
    return (
      <div className="date-separator">
        <span>{label}</span>
      </div>
    );
  };



  return (
    <div 
      className="chat-area-container"
      onDragEnter={handleChatDragEnter}
      onDragLeave={handleChatDragLeave}
      onDragOver={handleChatDragOver}
      onDrop={handleChatDrop}
    >
      {/* Pinned Messages Top Banner */}
      {pinnedMsg && (
        <div className="pinned-messages-banner" onClick={() => handleNavigateToReply(pinnedMsg._id)}>
          <div className="pinned-banner-content">
            <span className="pinned-banner-icon"><IconPin size={16} color="var(--wibby-primary)" /></span>
            <div className="pinned-banner-text">
              <span className="pinned-banner-title">Pinned Message</span>
              <span className="pinned-banner-snippet">{pinnedMsg.text || pinnedMsg.fileName || pinnedMsg.poll?.question || 'Pinned content'}</span>
            </div>
          </div>
          <button
            className="pinned-banner-unpin-btn"
            onClick={(e) => {
              e.stopPropagation();
              handleTogglePin(pinnedMsg._id);
            }}
            title="Unpin message"
          >
            ✕
          </button>
        </div>
      )}

      {/* Full Chat Drag & Drop Overlay */}
      {isDraggingOverChat && (
        <div className="chat-drag-drop-overlay" aria-hidden="true">
          <div className="chat-drag-drop-card">
            <div className="chat-drop-glow-ring" />
            <div className="chat-drop-icon">
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <div className="chat-drop-title">Drop files to attach</div>
            <div className="chat-drop-subtitle">Photos (≤10MB) · Videos (≤50MB) · Documents (≤25MB)</div>
          </div>
        </div>
      )}

      <div className="messages-scroll-wrapper">
        {visibleMessages.length === 0 ? (
          <div className="message-area empty" ref={scrollContainerRef}>
            <div className="empty-state">
              <div className="empty-state-decor">
                <div className="decor-ring ring-1" />
                <div className="decor-ring ring-2" />
                <div className="decor-ring ring-3" />
              </div>
              <div className="empty-state-icon">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                <div className="empty-state-pulse" />
              </div>
              <h3 className="empty-state-title">Start your conversation</h3>
              <p className="empty-state-text">
                Send a message, share a photo, or just say hi.<br />
                This is your private space.
              </p>
              <div className="empty-state-hint">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 10 20 15 15 20" />
                  <path d="M4 4v7a4 4 0 0 0 4 4h12" />
                </svg>
                <span>Type a message below to begin</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="message-area has-messages" ref={scrollContainerRef} onScroll={handleScroll}>
          <div className="message-list">
            {isLoadingOlderMessages && (
              <div className="loading-older-messages">
                <div className="loading-older-spinner" />
                <span>Loading older messages...</span>
              </div>
            )}
            {visibleMessages.map((msg, index) => {
              const isOwn = msg.senderId === user?.uid;
              const prevMsg = visibleMessages[index - 1];
              const nextMsg = visibleMessages[index + 1];

              const GROUPING_TIME_LIMIT = 5 * 60 * 1000;
              const isSameSenderAsPrev = prevMsg && prevMsg.senderId === msg.senderId;
              const isSameSenderAsNext = nextMsg && nextMsg.senderId === msg.senderId;
              
              const timeDiffPrev = prevMsg ? Math.abs(new Date(msg.createdAt).getTime() - new Date(prevMsg.createdAt).getTime()) : Infinity;
              const timeDiffNext = nextMsg ? Math.abs(new Date(nextMsg.createdAt).getTime() - new Date(msg.createdAt).getTime()) : Infinity;

              const isCloseToPrev = timeDiffPrev < GROUPING_TIME_LIMIT;
              const isCloseToNext = timeDiffNext < GROUPING_TIME_LIMIT;

              const isFirstInGroup = !isSameSenderAsPrev || !isCloseToPrev;
              const isLastInGroup = !isSameSenderAsNext || !isCloseToNext;

              let position: 'single' | 'first' | 'middle' | 'last' = 'single';
              if (isFirstInGroup && !isLastInGroup) position = 'first';
              else if (!isFirstInGroup && !isLastInGroup) position = 'middle';
              else if (!isFirstInGroup && isLastInGroup) position = 'last';

              const showDateSeparator = !prevMsg || (new Date(msg.createdAt).toDateString() !== new Date(prevMsg.createdAt).toDateString());
              const isSelected = selectedMessages.has(msg._id);

              const handleTouchStart = (msgId: string, isOwnMsg: boolean, deletedAt: string | null | undefined, e: React.TouchEvent) => {
                if (isSelectMode) return;
                const touch = e.touches[0];
                const bubbleEl = (e.currentTarget as HTMLElement).querySelector('.message-bubble') as HTMLElement | null;
                touchStartRef.current = { x: touch.clientX, y: touch.clientY, id: msgId, offset: 0, bubbleEl };
                isHorizontalSwipeRef.current = null;
                if (longPressTimer.current) clearTimeout(longPressTimer.current);
                if (deletedAt) return;
                longPressTimer.current = setTimeout(() => {
                  touchLongPressAtRef.current = Date.now();
                  openActionBarForMessage(msgId, isOwnMsg);
                  if (window.navigator?.vibrate) {
                    try { window.navigator.vibrate(30); } catch {}
                  }
                }, 420);
              };

              const handleTouchMove = (msgId: string, isOwnMsg: boolean, e: React.TouchEvent) => {
                if (!touchStartRef.current || touchStartRef.current.id !== msgId) return;
                const touch = e.touches[0];
                const diffX = touch.clientX - touchStartRef.current.x;
                const diffY = touch.clientY - touchStartRef.current.y;

                if (isHorizontalSwipeRef.current === null) {
                  if (Math.abs(diffX) > 8 || Math.abs(diffY) > 8) {
                    if (Math.abs(diffY) > Math.abs(diffX)) {
                      isHorizontalSwipeRef.current = false;
                      if (longPressTimer.current) clearTimeout(longPressTimer.current);
                      return;
                    } else {
                      isHorizontalSwipeRef.current = true;
                      if (longPressTimer.current) clearTimeout(longPressTimer.current);
                    }
                  } else {
                    return;
                  }
                }

                if (!isHorizontalSwipeRef.current) return;
                if (longPressTimer.current) clearTimeout(longPressTimer.current);

                let clampedOffset = 0;
                if (!isOwnMsg) {
                  if (diffX > 0) clampedOffset = Math.min(diffX * 0.75, 75);
                } else {
                  if (diffX < 0) clampedOffset = Math.max(diffX * 0.75, -75);
                }
                touchStartRef.current.offset = clampedOffset;
                if (touchStartRef.current.bubbleEl) {
                  touchStartRef.current.bubbleEl.style.transition = 'none';
                  touchStartRef.current.bubbleEl.style.transform = `translateX(${clampedOffset}px)`;
                }
              };

              const handleTouchEnd = (msgId: string, isOwnMsg: boolean) => {
                if (longPressTimer.current) clearTimeout(longPressTimer.current);
                if (touchStartRef.current?.id === msgId) {
                  if (touchStartRef.current.bubbleEl) {
                    touchStartRef.current.bubbleEl.style.transition = 'transform 0.2s cubic-bezier(0.2, 0, 0, 1)';
                    touchStartRef.current.bubbleEl.style.transform = '';
                  }
                  if (isHorizontalSwipeRef.current) {
                    const offset = touchStartRef.current.offset;
                    const thresholdMet = !isOwnMsg ? offset >= 45 : offset <= -45;
                    if (thresholdMet) {
                      if (window.navigator?.vibrate) {
                        try { window.navigator.vibrate(20); } catch {}
                      }
                      handleReplyClick(msgId);
                    }
                  }
                }
                touchStartRef.current = null;
                isHorizontalSwipeRef.current = null;
              };

              const hasReactions = !msg.deletedAt && Boolean(msg.reactions && msg.reactions.length > 0);
              const messageWrapperProps = {
                'data-message-id': msg._id,
                id: `message-${msg._id}`,
                ref: (el: HTMLDivElement | null) => {
                  if (el) messageRefs.current.set(msg._id, el);
                  else messageRefs.current.delete(msg._id);
                },
                className: `message-wrapper ${msg.senderId === user?.uid ? 'own' : 'partner'} group-${position} ${hasReactions ? 'has-reactions' : ''} ${isSelectMode ? 'selectable' : ''} ${isSelected ? 'selected' : ''} ${highlightedMessageId === msg._id ? 'message--reply-target' : ''}`,
                onContextMenu: isSelectMode ? undefined : (e: React.MouseEvent) => handleContextMenu(e, msg._id),
                onClick: isSelectMode ? () => toggleSelection(msg._id) : undefined,
                onMouseEnter: () => {
                  if (!isSelectMode && !msg.deletedAt) {
                    openActionBarForMessage(msg._id, isOwn);
                  }
                },
                onMouseLeave: () => scheduleCloseActionBar(msg._id),
                onTouchStart: (e: React.TouchEvent) => handleTouchStart(msg._id, isOwn, msg.deletedAt, e),
                onTouchEnd: () => handleTouchEnd(msg._id, isOwn),
                onTouchMove: (e: React.TouchEvent) => handleTouchMove(msg._id, isOwn, e),
                onTouchCancel: () => handleTouchEnd(msg._id, isOwn),
              };

              const isStarred = Boolean(user?.uid && msg.starredBy?.includes(user.uid));
              const isSticker = Boolean(msg.type === 'sticker' || msg.sticker);
              const replyTargetMsg = msg.replyToMessageId ? messageMap.get(msg.replyToMessageId) : undefined;

              const content = isOwn ? (
                <div key={msg._id} {...messageWrapperProps}>
                  <div 
                    className={`message-bubble ${msg.deletedAt ? 'deleted' : ''} ${isSticker ? 'is-sticker-bubble' : ''}`}
                  >
                    {msg.deletedAt ? (
                      <div className="message-row">
                        <div className="message-content deleted-text">
                          <span className="deleted-icon" style={{ display: 'inline-flex', verticalAlign: 'middle', marginRight: '4px' }}>
                            <IconBan size={14} color="var(--wibby-text-muted)" />
                          </span> This message was deleted
                        </div>
                        <div className="message-meta">
                          <span className="message-time">{formatMessageTime(msg.createdAt)}</span>
                        </div>
                      </div>
                    ) : (
                      <>
                        {msg.forwardedFromMessageId && (
                          <div className="message-forwarded-indicator">
                            <span className="forward-icon">↗</span> Forwarded
                          </div>
                        )}
                        {msg.replyToMessageId && (
                          <div 
                            className="message-reply-preview"
                            role="button"
                            tabIndex={0}
                            aria-label="Jump to replied message"
                            title="Jump to original message"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (msg.replyToMessageId) {
                                handleNavigateToReply(msg.replyToMessageId);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                e.stopPropagation();
                                if (msg.replyToMessageId) {
                                  handleNavigateToReply(msg.replyToMessageId);
                                }
                              }
                            }}
                          >
                            <span className="reply-sender">
                              {!replyTargetMsg ? 'Original message' : (replyTargetMsg.senderId === user?.uid ? 'You' : (partnerName || 'Them'))}
                            </span>
                            <span className="reply-text">
                              {getMediaReplySnippet(replyTargetMsg)}
                            </span>
                          </div>
                        )}
                        <div className="message-row">
                          <MessageBubbleBody
                            msg={msg}
                            isOwn={msg.senderId === user?.uid}
                            currentUserId={user?.uid}
                            onImageClick={handleImageClick}
                            onDownloadFile={handleDownloadFile}
                            onVotePoll={handleVotePoll}
                            onOpenLink={handleOpenLink}
                            onStopLiveLocation={handleStopLiveLocation}
                          />
                          <div className="message-meta">
                            {msg.isPinned && <span className="badge-pin" title="Pinned message"><IconPin size={11} color="var(--wibby-primary)" /></span>}
                            {isStarred && <span className="badge-star" title="Starred message"><IconStar size={11} color="#FBBF24" /></span>}
                            <span className="message-time">{formatMessageTime(msg.createdAt)}</span>
                            <span className="message-status">
                              {msg.status === 'failed' ? (
                                <button className="retry-btn" onClick={() => handleRetry(msg)}>Retry</button>
                              ) : (
                                renderStatusTicks(msg.status)
                              )}
                            </span>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {!msg.deletedAt && renderReactions(msg._id, msg.reactions)}
                </div>
              ) : (
                <div key={msg._id} {...messageWrapperProps}>
                  <IncomingMessage 
                    msg={msg} 
                    onVisible={handleMessageVisible} 
                    replyToMessage={replyTargetMsg}
                    renderReactions={renderReactions}
                    onNavigateToReply={handleNavigateToReply}
                    partnerName={partnerName}
                    currentUserId={user?.uid}
                    onImageClick={handleImageClick}
                    onDownloadFile={handleDownloadFile}
                    onVotePoll={handleVotePoll}
                    onOpenLink={handleOpenLink}
                  />
                </div>
              );

              return (
                <React.Fragment key={msg._id}>
                  {showDateSeparator && renderDateSeparator(msg.createdAt)}
                  {content}
                </React.Fragment>
              );
            })}
            
            {/* Live Bouncing 3-Dots Typing Indicator Bubble on Chat Screen */}
            {isPartnerTyping && (
              <div className="typing-bubble-row" aria-label={`${partnerName} is typing`}>
                <div className="typing-bubble">
                  <span className="typing-dot dot-1" />
                  <span className="typing-dot dot-2" />
                  <span className="typing-dot dot-3" />
                </div>
              </div>
            )}
            <div ref={messagesEndRef} style={{ height: 1 }} />
          </div>
        </div>
      )}

      {/* Floating Jump to Latest Button */}
      {showScrollBottom && visibleMessages.length > 0 && (
        <button
          type="button"
          className={`jump-to-latest-btn ${unreadCount > 0 ? 'has-unread' : ''}`}
          onClick={handleJumpToLatest}
          aria-label={unreadCount > 0 ? `Jump to latest messages (${unreadCount} new)` : "Jump to latest messages"}
          title="Jump to latest"
        >
          <span className="jump-to-latest-icon">
            <IconChevronsDown size={20} strokeWidth={2.4} />
          </span>
          {unreadCount > 0 && (
            <span className="jump-to-latest-badge" aria-hidden="true">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      )}
    </div>
      
      {toastMessage && (
        <div className="toast-notification">
          {toastMessage}
        </div>
      )}
      
      {isSelectMode ? (
        <div className="selection-bar">
          <button className="selection-btn cancel" onClick={() => { setIsSelectMode(false); setSelectedMessages(new Set()); }}>Cancel</button>
          <span className="selection-count">{selectedMessages.size} selected</span>
          <div className="selection-actions">
            <button className="selection-btn" onClick={handleBulkCopy} disabled={selectedMessages.size === 0}>Copy</button>
            <button className="selection-btn" onClick={handleBulkForward} disabled={selectedMessages.size === 0}>Forward</button>
            <button className="selection-btn danger" onClick={handleBulkDelete} disabled={selectedMessages.size === 0}>Delete</button>
          </div>
        </div>
      ) : (
        <MessageComposer 
          conversationId={conversationId}
          partnerUid={partnerUid}
          partnerPublicKey={partner?.e2eePublicKey}
          onSend={handleSend}
          onSendSpecial={handleSendSpecial}
          onMediaSent={handleMediaSent}
          replyingTo={replyingTo}
          editingMessage={editingMessage}
          onCancelReplyOrEdit={cancelReplyOrEdit}
          onEdit={handleEditSubmit}
          onTyping={handleTyping}
          droppedFiles={droppedFilesForComposer}
          onClearDroppedFiles={() => setDroppedFilesForComposer(null)}
          onOpenGame={onOpenGame}
          onQuickEdit={handleQuickEdit}
        />
      )}
      
      {contextMenu && activeMessage && (
        <MessageContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          isOwn={activeMessage.senderId === user?.uid}
          isStarred={Boolean(user?.uid && activeMessage.starredBy?.includes(user.uid))}
          isPinned={Boolean(activeMessage.isPinned)}
          onClose={closeContextMenu}
          onReply={() => handleReplyClick(activeMessage._id)}
          onEdit={(
            activeMessage.senderId === user?.uid &&
            (!activeMessage.type || activeMessage.type === 'text') &&
            (Date.now() - new Date(activeMessage.createdAt).getTime() <= 120000)
          ) ? () => handleEditClick(activeMessage._id) : undefined}
          onCopy={() => handleCopy(activeMessage._id)}
          onForward={() => handleForward(activeMessage._id)}
          onStar={() => handleToggleStar(activeMessage._id)}
          onPin={() => handleTogglePin(activeMessage._id)}
          onInfo={() => {
            setSelectedInfoMsg(activeMessage);
            closeContextMenu();
          }}
          onDelete={() => handleDelete(activeMessage._id, false)}
          onSelect={() => {
            setIsSelectMode(true);
            setSelectedMessages(new Set([activeMessage._id]));
            closeContextMenu();
          }}
          onDeleteForEveryone={activeMessage.senderId === user?.uid ? () => handleDelete(activeMessage._id, true) : undefined}
        />
      )}

      {activeActionBar && !isSelectMode && (() => {
        const barMsg = messageMap.get(activeActionBar.msgId);
        if (!barMsg || barMsg.deletedAt) return null;
        const activeReaction = barMsg.reactions?.find(r => r.senderId === user?.uid)?.emoji;
        return (
          <MessageActionBar
            isOwn={activeActionBar.isOwn}
            anchorRect={activeActionBar.anchorRect}
            activeEmoji={activeReaction && !activeReaction.startsWith('[Encrypted') ? activeReaction : undefined}
            onReact={(emoji) => handleReactionSubmit(barMsg._id, emoji)}
            onContextMenu={(e: React.MouseEvent | React.TouchEvent) => {
              const clientX = 'clientX' in e ? e.clientX : activeActionBar.anchorRect.left + activeActionBar.anchorRect.width / 2;
              const clientY = 'clientY' in e ? e.clientY : activeActionBar.anchorRect.top;
              setActiveActionBar(null);
              setContextMenu({ msgId: barMsg._id, x: clientX, y: clientY });
            }}
            onEmojiPicker={() => {
              setEmojiPicker({ msgId: barMsg._id, anchorRect: activeActionBar.anchorRect, isOwn: activeActionBar.isOwn });
              setActiveActionBar(null);
            }}
            onReply={() => {
              handleReplyClick(barMsg._id);
              setActiveActionBar(null);
            }}
            onClose={() => setActiveActionBar(null)}
            onMouseEnter={() => {
              if (hoverCloseTimerRef.current) {
                clearTimeout(hoverCloseTimerRef.current);
                hoverCloseTimerRef.current = null;
              }
            }}
            onMouseLeave={() => scheduleCloseActionBar(barMsg._id)}
          />
        );
      })()}

      {emojiPicker && (
        <EmojiPicker
          anchorRect={emojiPicker.anchorRect}
          isOwn={emojiPicker.isOwn}
          showMediaTabs={false}
          onSelect={(emoji) => {
            handleReactionSubmit(emojiPicker.msgId, emoji);
            setEmojiPicker(null);
          }}
          onClose={() => setEmojiPicker(null)}
        />
      )}

      {/* Image Lightbox Viewer */}
      {selectedLightboxMsg && (
        <ImageLightbox
          conversationId={conversationId}
          imageUrl={selectedLightboxMsg.mediaUrl || ''}
          fileName={selectedLightboxMsg.fileName}
          caption={selectedLightboxMsg.text}
          onClose={() => setSelectedLightboxMsg(null)}
        />
      )}

      {/* Message Info Modal */}
      {selectedInfoMsg && (
        <MessageInfoModal
          message={selectedInfoMsg}
          currentUserId={user?.uid || ''}
          partnerName={partnerName}
          isOpen={Boolean(selectedInfoMsg)}
          onClose={() => setSelectedInfoMsg(null)}
        />
      )}

      {/* Link Media Player Popup Modal */}
      {linkPlayer && (
        <LinkPlayerModal
          isOpen={Boolean(linkPlayer)}
          url={linkPlayer.url}
          title={linkPlayer.title}
          onClose={() => setLinkPlayer(null)}
        />
      )}
    </div>
  );
}

