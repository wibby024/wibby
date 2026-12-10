import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import type { ChatThemePreset } from '../types/chat';
import { updatePassword, EmailAuthProvider, reauthenticateWithCredential } from 'firebase/auth';
import { notificationService, NOTIFICATION_TONES, type NotificationTone } from '../services/notificationService';
import { ringtoneService, WIBBY_RINGTONE_PRESETS } from '../services/ringtoneService';
import { e2eeService } from '../services/e2eeService';
import {
  IconSettings,
  IconClose,
  IconUser,
  IconPalette,
  IconBell,
  IconLock,
  IconShield,
  IconAlertTriangle,
  IconFolder,
  IconInfo
} from './common/Icons';
import { resolveAvatarUrl } from '../utils/avatar';
import './SettingsModal.css';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  currentThemePreset?: ChatThemePreset;
  onSelectThemePreset?: (preset: ChatThemePreset) => void;
  conversationId?: string;
  onOpenMediaGallery?: () => void;
}

const THEME_PRESETS: Array<{ id: ChatThemePreset; name: string; gradient: string; description: string }> = [
  { id: 'classic', name: 'Wibby Classic', gradient: 'linear-gradient(135deg, #7C3AED, #5B21B6)', description: 'Signature Purple & Violet' },
  { id: 'sunset', name: 'Sunset Glow', gradient: 'linear-gradient(135deg, #F43F5E, #FB7185)', description: 'Warm Amber, Coral & Rose' },
  { id: 'ocean', name: 'Ocean Breeze', gradient: 'linear-gradient(135deg, #06B6D4, #3B82F6)', description: 'Deep Cyan & Electric Blue' },
  { id: 'emerald', name: 'Emerald Forest', gradient: 'linear-gradient(135deg, #059669, #047857)', description: 'Sage, Mint & Emerald' },
  { id: 'rose', name: 'Rose Quartz', gradient: 'linear-gradient(135deg, #DB2777, #9D174D)', description: 'Blush Pink & Berry' },
  { id: 'midnight', name: 'Midnight Slate', gradient: 'linear-gradient(135deg, #6366F1, #1E1B4B)', description: 'Slate, Indigo & Monochrome' },
  { id: 'cyberpunk', name: 'Neon Cyberpunk', gradient: 'linear-gradient(135deg, #00F0FF, #FF007A)', description: 'Electric Cyan & Neon Magenta' },
  { id: 'sage', name: 'Calm Sage', gradient: 'linear-gradient(135deg, #10B981, #047857)', description: 'Eucalyptus & Earthy Greens' },
  { id: 'monochrome', name: 'Monochrome Slate', gradient: 'linear-gradient(135deg, #64748B, #1E293B)', description: 'Minimalist Steel & Charcoal' },
  { id: 'wibby-whatsapp', name: 'WhatsApp Style', gradient: 'linear-gradient(135deg, #25D366, #128C7E)', description: 'Classic Emerald & Forest Atmosphere' },
  { id: 'wibby-instagram', name: 'Instagram Style', gradient: 'linear-gradient(135deg, #833AB4, #FD1D1D, #FCB045)', description: 'Vibrant Sunset Purple & Coral Glow' }
];

export default function SettingsModal({
  isOpen,
  onClose,
  theme,
  onToggleTheme,
  currentThemePreset = 'classic',
  onSelectThemePreset,
  conversationId,
  onOpenMediaGallery
}: SettingsModalProps) {

  const { user, profile, refreshProfile, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<'profile' | 'appearance' | 'notifications' | 'privacy' | 'security' | 'storage' | 'account'>('profile');

  // Storage Audit & Media Stats State
  const [storageAudit, setStorageAudit] = useState<any>(null);
  const [mediaStats, setMediaStats] = useState<any>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<string | null>(null);
  const [cleaningUp, setCleaningUp] = useState(false);

  // Notification Sound & Browser Notification State
  const [soundEnabled, setSoundEnabled] = useState(() => notificationService.isSoundEnabled());
  const [selectedTone, setSelectedTone] = useState<NotificationTone>(() => notificationService.getNotificationTone());
  const [browserNotifications, setBrowserNotifications] = useState(() => notificationService.isBrowserNotificationsEnabled());
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(
    () => (typeof window !== 'undefined' && 'Notification' in window) ? Notification.permission : 'default'
  );
  const [requestingPermission, setRequestingPermission] = useState(false);

  useEffect(() => {
    const handleSoundChange = (e: any) => {
      if (e.detail && typeof e.detail.enabled === 'boolean') {
        setSoundEnabled(e.detail.enabled);
      }
    };
    const handleBrowserChange = (e: any) => {
      if (e.detail && typeof e.detail.enabled === 'boolean') {
        setBrowserNotifications(e.detail.enabled);
      }
    };
    const handleToneChange = (e: any) => {
      if (e.detail?.tone) {
        setSelectedTone(e.detail.tone);
      }
    };
    window.addEventListener('wibby:sound-setting-changed', handleSoundChange);
    window.addEventListener('wibby:browser-notification-changed', handleBrowserChange);
    window.addEventListener('wibby:notification-tone-changed', handleToneChange);
    return () => {
      window.removeEventListener('wibby:sound-setting-changed', handleSoundChange);
      window.removeEventListener('wibby:browser-notification-changed', handleBrowserChange);
      window.removeEventListener('wibby:notification-tone-changed', handleToneChange);
    };
  }, []);

  const handleToggleSound = (enabled: boolean) => {
    setSoundEnabled(enabled);
    notificationService.setSoundEnabled(enabled);
    if (enabled) {
      notificationService.playTestTone(selectedTone);
    }
  };

  const handleSelectTone = (tone: NotificationTone) => {
    setSelectedTone(tone);
    notificationService.setNotificationTone(tone);
    notificationService.playTestTone(tone);
  };

  const handleToggleBrowserNotifications = async (enabled: boolean) => {
    if (enabled) {
      setRequestingPermission(true);
      const granted = await notificationService.setBrowserNotificationsEnabled(true);
      setBrowserNotifications(granted);
      setNotificationPermission(
        ('Notification' in window) ? Notification.permission : 'default'
      );
      setRequestingPermission(false);
    } else {
      await notificationService.setBrowserNotificationsEnabled(false);
      setBrowserNotifications(false);
    }
  };

  // Ringtone State (Issue 13 & Account-Wide Sync)
  const [customRingtoneInfo, setCustomRingtoneInfo] = useState(() => ringtoneService.getCustomRingtoneInfo());
  const [ringtonePreviewing, setRingtonePreviewing] = useState(false);
  const [previewingPresetId, setPreviewingPresetId] = useState<string | null>(null);
  const [ringtoneError, setRingtoneError] = useState<string | null>(null);
  const [ringtoneLoading, setRingtoneLoading] = useState(false);
  const ringtoneFileInputRef = useRef<HTMLInputElement | null>(null);

  // Keep ringtone info in sync whenever the service updates
  useEffect(() => {
    const unsubscribe = ringtoneService.onStateChange((info) => {
      setCustomRingtoneInfo(info);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!isOpen) {
      ringtoneService.stopPreview();
      setRingtonePreviewing(false);
      setPreviewingPresetId(null);
    } else {
      setCustomRingtoneInfo(ringtoneService.getCustomRingtoneInfo());
    }
  }, [isOpen]);

  const handleSelectPreset = async (presetId: string, presetName: string) => {
    setRingtoneLoading(true);
    setRingtoneError(null);
    try {
      const token = await user?.getIdToken();
      await ringtoneService.selectPreset(presetId, presetName, token);
      setCustomRingtoneInfo(ringtoneService.getCustomRingtoneInfo());
    } catch (err: any) {
      setRingtoneError(err?.message || 'Failed to select ringtone');
    } finally {
      setRingtoneLoading(false);
    }
  };

  const handleRingtoneUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRingtoneLoading(true);
    setRingtoneError(null);
    try {
      const token = await user?.getIdToken();
      await ringtoneService.saveCustomRingtone(file, token);
      setCustomRingtoneInfo(ringtoneService.getCustomRingtoneInfo());
    } catch (err: any) {
      setRingtoneError(err?.message || 'Failed to upload custom ringtone');
    } finally {
      setRingtoneLoading(false);
      e.target.value = '';
    }
  };

  const handleToggleRingtonePreview = (presetId?: string) => {
    const target = presetId || customRingtoneInfo.activeId;
    if (ringtonePreviewing && previewingPresetId === target) {
      ringtoneService.stopPreview();
      setRingtonePreviewing(false);
      setPreviewingPresetId(null);
    } else {
      setRingtonePreviewing(true);
      setPreviewingPresetId(target);
      ringtoneService.startPreview(target, () => {
        setRingtonePreviewing(false);
        setPreviewingPresetId(null);
      });
    }
  };

  const handleResetRingtone = async () => {
    setRingtoneLoading(true);
    setRingtoneError(null);
    try {
      const token = await user?.getIdToken();
      await ringtoneService.resetToDefault(token);
      setCustomRingtoneInfo(ringtoneService.getCustomRingtoneInfo());
      setRingtonePreviewing(false);
      setPreviewingPresetId(null);
    } catch (err: any) {
      setRingtoneError(err?.message || 'Failed to reset ringtone');
    } finally {
      setRingtoneLoading(false);
    }
  };

  // Profile Form State
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [bio, setBio] = useState('');
  const [customStatus, setCustomStatus] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState('');
  const [isProfileError, setIsProfileError] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Privacy State
  const [lastSeen, setLastSeen] = useState<'partner' | 'nobody'>('partner');
  const [readReceipts, setReadReceipts] = useState(true);
  const [typingIndicator, setTypingIndicator] = useState(true);

  // Password Form State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordMsg, setPasswordMsg] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [changingPass, setChangingPass] = useState(false);

  // Devices State
  const [devices, setDevices] = useState<any[]>([]);

  // Delete Account State
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (profile || user) {
      const rawName = profile?.displayName || user?.displayName;
      const initialDisplayName = (rawName && rawName !== 'Unknown' && rawName !== 'unknown') ? rawName : '';
      const rawUsername = profile?.username;
      const initialUsername = (rawUsername && rawUsername !== 'unknown') ? rawUsername : '';
      setDisplayName(initialDisplayName);
      setUsername(initialUsername);
      setBio((profile as any)?.bio || '');
      setCustomStatus((profile as any)?.customStatus || '');
    }
  }, [profile, user]);

  useEffect(() => {
    if (!isOpen || !user) return;

    const fetchPrivacyAndDevices = async () => {
      try {
        const token = await user.getIdToken();
        const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';

        const privRes = await fetch(`${baseUrl}/api/users/privacy`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (privRes.ok) {
          const privData = await privRes.json();
          if (privData.lastSeen) setLastSeen(privData.lastSeen);
          if (privData.readReceipts !== undefined) setReadReceipts(privData.readReceipts);
          if (privData.typingIndicator !== undefined) setTypingIndicator(privData.typingIndicator);
        }

        const devRes = await fetch(`${baseUrl}/api/users/devices`, {
          headers: { 'Authorization': `Bearer ${token}` }
        });
        if (devRes.ok) {
          const devData = await devRes.json();
          setDevices(devData.devices || []);
        }
      } catch (err) {
        console.error('Fetch settings error:', err);
      }
    };

    fetchPrivacyAndDevices();
  }, [isOpen, user]);

  const fetchStorageAudit = async () => {
    setLoadingStorage(true);
    try {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const res = await fetch(`${baseUrl}/api/storage/status`);
      if (res.ok) {
        const data = await res.json();
        setStorageAudit(data);
      }

      if (conversationId && user) {
        try {
          const token = await user.getIdToken();
          const mediaRes = await fetch(`${baseUrl}/api/conversations/${conversationId}/media/storage-stats`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (mediaRes.ok) {
            const mData = await mediaRes.json();
            setMediaStats(mData);
          }
        } catch (mErr) {
          console.warn('Failed to fetch media stats:', mErr);
        }
      }
    } catch (err) {
      console.error('Fetch storage audit error:', err);
    } finally {
      setLoadingStorage(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'storage') {
      fetchStorageAudit();
    }
  }, [activeTab, conversationId]);

  const handleRunSafeCleanup = async () => {
    setCleaningUp(true);
    setCleanupResult(null);
    try {
      const baseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const res = await fetch(`${baseUrl}/api/storage/cleanup-temporary`, {
        method: 'POST'
      });
      if (res.ok) {
        const data = await res.json();
        const r = data.result;
        setCleanupResult(`Cleaned ${r.deletedPairingCodes} expired codes, ${r.deletedExpiredStories} expired stories, and ${r.deletedOrphanedChunks} orphaned chunks. All permanent messages and user data are 100% protected.`);
        fetchStorageAudit();
      }
    } catch {
      setCleanupResult('Failed to run safe cleanup');
    } finally {
      setCleaningUp(false);
    }
  };

  if (!isOpen) return null;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingProfile(true);
    setProfileMsg('');
    setIsProfileError(false);
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/profile`;
      const payload: any = { displayName, bio, customStatus };
      if (username && username.trim() !== (profile?.username || '')) {
        payload.username = username.trim().toLowerCase();
      }

      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok) {
        setProfileMsg('Profile updated successfully!');
        setIsProfileError(false);
        if (refreshProfile) refreshProfile();
      } else {
        setProfileMsg(data.error || 'Failed to update profile');
        setIsProfileError(true);
      }
    } catch {
      setProfileMsg('Failed to update profile');
      setIsProfileError(true);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0] || !user) return;
    const file = e.target.files[0];
    const fd = new FormData();
    fd.append('avatar', file);

    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/avatar`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: fd
      });
      if (res.ok) {
        setProfileMsg('Avatar photo updated!');
        setIsProfileError(false);
        if (refreshProfile) await refreshProfile();
      }
    } catch {
      setProfileMsg('Failed to upload avatar');
      setIsProfileError(true);
    }
  };

  const handleSwitchAvatarType = async (type: 'initial' | 'photo') => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/profile`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ avatarType: type })
      });
      if (res.ok) {
        setProfileMsg(type === 'initial' ? "Switched to Username's First Letter" : 'Switched to Original Photo');
        setIsProfileError(false);
        if (refreshProfile) await refreshProfile();
      }
    } catch {
      setProfileMsg('Failed to update avatar style');
      setIsProfileError(true);
    }
  };

  const handleRemovePhoto = async () => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/profile`;
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ avatarUrl: null, customAvatarUrl: null, avatarType: 'initial' })
      });
      if (res.ok) {
        setProfileMsg('Photo removed. Using default initial avatar.');
        setIsProfileError(false);
        if (refreshProfile) await refreshProfile();
      }
    } catch {
      setProfileMsg('Failed to remove photo');
      setIsProfileError(true);
    }
  };

  const handleSavePrivacy = async (updated: { lastSeen?: string; readReceipts?: boolean; typingIndicator?: boolean }) => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/privacy`;
      await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(updated)
      });
    } catch (e) {
      console.error('Save privacy error:', e);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !user.email) return;
    if (newPassword.length < 6) {
      setPasswordError('New password must be at least 6 characters');
      return;
    }

    setChangingPass(true);
    setPasswordMsg('');
    setPasswordError('');

    try {
      const cred = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, cred);
      await updatePassword(user, newPassword);
      try {
        const token = await user.getIdToken();
        await e2eeService.updatePasswordBackup(user.uid, newPassword, token);
      } catch {}
      setPasswordMsg('Password changed successfully!');
      setCurrentPassword('');
      setNewPassword('');
    } catch (err: any) {
      setPasswordError(err.message?.includes('auth/wrong-password') ? 'Current password is incorrect' : 'Failed to change password');
    } finally {
      setChangingPass(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!user) return;
    setDeleting(true);
    try {
      const token = await user.getIdToken();
      const url = `${import.meta.env.VITE_API_URL || 'http://localhost:3000'}/api/users/account`;
      await fetch(url, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      await signOut();
      window.location.reload();
    } catch (err) {
      console.error('Delete account error:', err);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="settings-modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Settings and Profile">
      <div className="settings-modal-card" onClick={e => e.stopPropagation()}>
        {/* Settings Header */}
        <div className="settings-modal-header">
          <div className="settings-header-title-wrap">
            <span className="settings-header-icon"><IconSettings size={20} color="var(--wibby-primary)" /></span>
            <h3 className="settings-header-title">Settings</h3>
          </div>
          <button className="settings-modal-close" onClick={onClose} aria-label="Close">
            <IconClose size={18} />
          </button>
        </div>

        <div className="settings-modal-layout">
          {/* Sidebar Tabs */}
          <nav className="settings-modal-nav">
            <button
              className={`settings-nav-item ${activeTab === 'profile' ? 'active' : ''}`}
              onClick={() => setActiveTab('profile')}
            >
              <IconUser size={16} />
              <span>Profile</span>
            </button>
            <button
              className={`settings-nav-item ${activeTab === 'appearance' ? 'active' : ''}`}
              onClick={() => setActiveTab('appearance')}
            >
              <IconPalette size={16} />
              <span>Appearance</span>
            </button>
            <button
              className={`settings-nav-item ${activeTab === 'notifications' ? 'active' : ''}`}
              onClick={() => setActiveTab('notifications')}
            >
              <IconBell size={16} />
              <span>Notifications & Sound</span>
            </button>
            <button
              className={`settings-nav-item ${activeTab === 'privacy' ? 'active' : ''}`}
              onClick={() => setActiveTab('privacy')}
            >
              <IconLock size={16} />
              <span>Privacy</span>
            </button>
            <button
              className={`settings-nav-item ${activeTab === 'security' ? 'active' : ''}`}
              onClick={() => setActiveTab('security')}
            >
              <IconShield size={16} />
              <span>Security & Sessions</span>
            </button>
            <button
              className={`settings-nav-item ${activeTab === 'storage' ? 'active' : ''}`}
              onClick={() => setActiveTab('storage')}
            >
              <IconFolder size={16} />
              <span>Storage & Data</span>
            </button>
            <button
              className={`settings-nav-item danger ${activeTab === 'account' ? 'active' : ''}`}
              onClick={() => setActiveTab('account')}
            >
              <IconAlertTriangle size={16} />
              <span>Account</span>
            </button>
          </nav>

          {/* Main Tab Panel */}
          <div className="settings-modal-panel">
            {/* 1. Profile Tab */}
            {activeTab === 'profile' && (
              <form onSubmit={handleSaveProfile} className="settings-panel-form">
                <div className="avatar-edit-section">
                  <div 
                    className="settings-avatar-preview" 
                    style={{ background: 'linear-gradient(135deg, #7C3AED, #5B21B6)' }}
                  >
                    {profile?.avatarUrl ? (
                      <img 
                        src={resolveAvatarUrl(profile.avatarUrl)} 
                        alt={displayName || 'Avatar'} 
                        className="settings-avatar-preview-img"
                        onError={(e) => {
                          (e.target as HTMLElement).style.display = 'none';
                        }}
                      />
                    ) : (
                      <span>{(displayName || profile?.username || 'You').charAt(0).toUpperCase()}</span>
                    )}
                  </div>

                  <div className="avatar-controls-column">
                    <div className="avatar-type-segmented-control">
                      <button
                        type="button"
                        className={`avatar-segment-btn ${!profile?.avatarUrl ? 'active' : ''}`}
                        onClick={() => handleSwitchAvatarType('initial')}
                        title="Display default initial of your username"
                      >
                        🔤 Default Letter
                      </button>
                      <button
                        type="button"
                        className={`avatar-segment-btn ${profile?.avatarUrl ? 'active' : ''} ${!profile?.customAvatarUrl && !profile?.avatarUrl ? 'disabled' : ''}`}
                        onClick={() => {
                          if (profile?.customAvatarUrl || profile?.avatarUrl) {
                            handleSwitchAvatarType('photo');
                          } else {
                            avatarInputRef.current?.click();
                          }
                        }}
                        title={profile?.customAvatarUrl || profile?.avatarUrl ? "Display your original uploaded photo" : "Upload a photo first"}
                      >
                        🖼️ Original Photo
                      </button>
                    </div>

                    <div className="avatar-actions-row">
                      <button
                        type="button"
                        className="avatar-change-btn"
                        onClick={() => avatarInputRef.current?.click()}
                      >
                        {profile?.customAvatarUrl || profile?.avatarUrl ? 'Change Photo' : 'Upload Photo'}
                      </button>
                      {(profile?.customAvatarUrl || profile?.avatarUrl) && (
                        <button
                          type="button"
                          className="avatar-remove-btn"
                          onClick={handleRemovePhoto}
                          title="Remove custom photo permanently"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={handleAvatarUpload}
                  />
                </div>

                {profileMsg && (
                  <div className={`settings-alert ${isProfileError ? 'error' : 'success'}`}>
                    {profileMsg}
                  </div>
                )}

                <div className="settings-field-group">
                  <label className="settings-label">Display Name <span className="settings-field-hint">(Unlimited changes)</span></label>
                  <input
                    type="text"
                    className="settings-input"
                    value={displayName}
                    onChange={e => setDisplayName(e.target.value)}
                    maxLength={50}
                    placeholder="Your Display Name"
                  />
                </div>

                <div className="settings-field-group">
                  <label className="settings-label">
                    Username <span className="settings-field-hint">(1 change every 14 days)</span>
                  </label>
                  <input
                    type="text"
                    className="settings-input"
                    value={username}
                    onChange={e => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    maxLength={30}
                    placeholder="username"
                  />
                </div>

                <div className="settings-field-group">
                  <label className="settings-label">Bio / Status</label>
                  <textarea
                    className="settings-textarea"
                    placeholder="Tell your partner what you're up to..."
                    value={bio}
                    onChange={e => setBio(e.target.value)}
                    maxLength={150}
                  />
                </div>

                <button type="submit" className="settings-submit-btn" disabled={savingProfile}>
                  {savingProfile ? 'Saving…' : 'Save Changes'}
                </button>
              </form>
            )}

            {/* 2. Appearance Tab */}
            {activeTab === 'appearance' && (
              <div className="settings-appearance-section">
                <div className="settings-group-card">
                  <label className="settings-group-title">App Theme</label>
                  <div className="theme-toggle-row">
                    <span>Current mode: <strong>{theme === 'dark' ? '🌙 Dark Mode' : '☀️ Light Mode'}</strong></span>
                    <button type="button" className="theme-switch-btn" onClick={onToggleTheme}>
                      Switch to {theme === 'dark' ? 'Light' : 'Dark'}
                    </button>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="theme-group-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <label className="settings-group-title" style={{ margin: 0 }}>Shared Theme Family</label>
                    <span className="theme-sync-badge" style={{ fontSize: '0.75rem', color: 'var(--wibby-primary)', fontWeight: 500 }}>⚡ Synced with partner</span>
                  </div>
                  <p className="settings-field-hint" style={{ marginBottom: '0.75rem', fontSize: '0.8125rem', color: 'var(--wibby-text-muted)' }}>
                    Selected theme family synchronizes with your partner. Light/Dark mode remains personal to each device.
                  </p>
                  <div className="settings-theme-grid">
                    {THEME_PRESETS.map(preset => {
                      const isSelected = currentThemePreset === preset.id ||
                        (preset.id === 'classic' && currentThemePreset === 'classic-purple') ||
                        (preset.id === 'sunset' && currentThemePreset === 'sunset-glow') ||
                        (preset.id === 'ocean' && currentThemePreset === 'ig-ocean') ||
                        (preset.id === 'emerald' && currentThemePreset === 'emerald-forest') ||
                        (preset.id === 'rose' && currentThemePreset === 'rose-quartz') ||
                        (preset.id === 'midnight' && (currentThemePreset === 'midnight-velvet' || currentThemePreset === 'slate-minimal'));

                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`preset-select-card ${isSelected ? 'active' : ''}`}
                          onClick={() => onSelectThemePreset?.(preset.id)}
                        >
                          <div className="preset-swatch-large" style={{ background: preset.gradient }} />
                          <div className="preset-meta" style={{ display: 'flex', flexDirection: 'column', gap: '2px', textAlign: 'left', marginTop: '4px' }}>
                            <span className="preset-name" style={{ fontWeight: 600 }}>{preset.name}</span>
                            <span className="preset-desc" style={{ fontSize: '0.75rem', color: 'var(--wibby-text-muted)' }}>{preset.description}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Notifications & Sound Tab */}
            {activeTab === 'notifications' && (
              <div className="settings-notifications-section">
                <div className="settings-group-card">
                  <label className="settings-group-title">In-App Notification Sounds</label>
                  <div className="privacy-toggle-row">
                    <div>
                      <span className="privacy-title">Message sound notifications</span>
                      <p className="privacy-desc">Play an acoustic tone inside Wibby when your partner sends a message</p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <input
                        type="checkbox"
                        className="settings-checkbox"
                        checked={soundEnabled}
                        onChange={e => handleToggleSound(e.target.checked)}
                      />
                    </div>
                  </div>

                  {soundEnabled && (
                    <div className="settings-tone-selection">
                      <div className="settings-tone-header-meta">
                        <span className="settings-tone-label">Notification Tone</span>
                        <span className="settings-tone-subtext">Select your preferred incoming message chime</span>
                      </div>
                      <div className="settings-tone-grid">
                        {NOTIFICATION_TONES.map(tone => {
                          const isSelected = selectedTone === tone.id;
                          return (
                            <div
                              key={tone.id}
                              className={`settings-tone-card ${isSelected ? 'active' : ''}`}
                              onClick={() => handleSelectTone(tone.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={e => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  handleSelectTone(tone.id);
                                }
                              }}
                            >
                              <div className="settings-tone-card-top">
                                <span className="settings-tone-icon">{tone.icon}</span>
                                <div className="settings-tone-info">
                                  <div className="settings-tone-name-row">
                                    <span className="settings-tone-name">
                                      {tone.name} {tone.badge ? `(${tone.badge.toLowerCase()})` : ''}
                                    </span>
                                  </div>
                                  <p className="settings-tone-desc">{tone.description}</p>
                                </div>
                                <div className={`settings-tone-radio ${isSelected ? 'checked' : ''}`}>
                                  {isSelected && <span className="settings-tone-radio-dot" />}
                                </div>
                              </div>
                              <div className="settings-tone-actions" onClick={e => e.stopPropagation()}>
                                {tone.id === 'none' ? (
                                  <span className="settings-tone-muted-hint">Muted</span>
                                ) : (
                                  <button
                                    type="button"
                                    className="settings-tone-preview-btn"
                                    onClick={() => notificationService.playTestTone(tone.id)}
                                    title={`Listen to sample ${tone.name}`}
                                  >
                                    ▶ Preview Sound
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Incoming Call Ringtone Section (Account-Wide Sync & Presets) */}
                <div className="settings-group-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <label className="settings-group-title" style={{ margin: 0 }}>Incoming Call Ringtone</label>
                    <span style={{ fontSize: '0.75rem', color: 'var(--wibby-accent)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                      ☁️ Account-Wide Sync
                    </span>
                  </div>
                  <p className="privacy-desc" style={{ marginTop: 6, marginBottom: 12 }}>
                    Your ringtone preference is saved to your Wibby account and automatically applies to all your devices.
                  </p>

                  <div className="settings-ringtone-options" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {WIBBY_RINGTONE_PRESETS.map((preset) => {
                      const isCustom = preset.id === 'custom';
                      const isActive = customRingtoneInfo.activeId === preset.id;
                      const isThisPreviewing = ringtonePreviewing && previewingPresetId === preset.id;
                      const displayName = isCustom
                        ? (customRingtoneInfo.hasCustom ? `Custom: ${customRingtoneInfo.customName || 'Uploaded Audio'}` : 'Upload Custom Ringtone')
                        : preset.name;

                      return (
                        <div
                          key={preset.id}
                          className={`settings-tone-card ${isActive ? 'active' : ''}`}
                          onClick={() => {
                            if (isCustom) {
                              if (!customRingtoneInfo.hasCustom) {
                                ringtoneFileInputRef.current?.click();
                              } else {
                                handleSelectPreset('custom', customRingtoneInfo.customName || 'Custom Ringtone');
                              }
                            } else {
                              handleSelectPreset(preset.id, preset.name);
                            }
                          }}
                          role="button"
                          tabIndex={0}
                        >
                          <div className="settings-tone-card-top">
                            <span className="settings-tone-icon">{preset.icon}</span>
                            <div className="settings-tone-info">
                              <span className="settings-tone-name">{displayName}</span>
                              <p className="settings-tone-desc">{preset.description}</p>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <button
                                type="button"
                                className="settings-tone-preview-btn"
                                style={{ padding: '4px 10px', fontSize: '0.75rem', height: 28 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleRingtonePreview(preset.id);
                                }}
                                disabled={ringtoneLoading}
                              >
                                {isThisPreviewing ? '⏹ Stop' : '▶ Play'}
                              </button>
                              <div className={`settings-tone-radio ${isActive ? 'checked' : ''}`}>
                                {isActive && <span className="settings-tone-radio-dot" />}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <input
                    ref={ringtoneFileInputRef}
                    type="file"
                    accept="audio/*,.mp3,.mp4,.wav,.m4a,.ogg"
                    style={{ display: 'none' }}
                    onChange={handleRingtoneUpload}
                  />

                  {ringtoneError && (
                    <div style={{ color: 'var(--wibby-danger, #ef4444)', fontSize: '0.8125rem', marginTop: 8 }}>
                      ⚠️ {ringtoneError}
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="settings-tone-preview-btn"
                      onClick={() => ringtoneFileInputRef.current?.click()}
                      disabled={ringtoneLoading}
                    >
                      📁 {customRingtoneInfo.hasCustom ? 'Change Audio File' : 'Upload Audio File'}
                    </button>

                    {customRingtoneInfo.hasCustom && (
                      <button
                        type="button"
                        className="settings-tone-preview-btn"
                        onClick={handleResetRingtone}
                        disabled={ringtoneLoading}
                        style={{ color: 'var(--wibby-text-muted)' }}
                      >
                        ↺ Reset to Default
                      </button>
                    )}
                  </div>
                </div>

                <div className="settings-group-card">
                  <label className="settings-group-title">Browser Notifications</label>
                  <div className="privacy-toggle-row">
                    <div style={{ flex: 1 }}>
                      <span className="privacy-title">Desktop popup banners</span>
                      <p className="privacy-desc">Show an OS notification when a message or call arrives while Wibby is in a background tab</p>
                      {notificationPermission === 'denied' && (
                        <span className="notifications-permission-denied">
                          ⚠️ Blocked by browser — go to <strong>Site Settings → Notifications</strong> and allow wibby024.web.app
                        </span>
                      )}
                      {notificationPermission === 'default' && !browserNotifications && (
                        <span className="notifications-quiet-hint">Click the toggle to allow browser notifications</span>
                      )}
                      {notificationPermission === 'granted' && !browserNotifications && (
                        <span className="notifications-quiet-hint">✓ Quiet mode — no browser popups</span>
                      )}
                      {notificationPermission === 'granted' && browserNotifications && (
                        <span className="notifications-granted-hint">✓ Active — you'll get OS banners when Wibby is in the background</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      {requestingPermission && (
                        <span style={{ fontSize: '12px', opacity: 0.6 }}>Requesting…</span>
                      )}
                      <input
                        type="checkbox"
                        className="settings-checkbox"
                        checked={browserNotifications}
                        disabled={notificationPermission === 'denied' || requestingPermission}
                        onChange={e => handleToggleBrowserNotifications(e.target.checked)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 3. Privacy Tab */}
            {activeTab === 'privacy' && (
              <div className="settings-privacy-section">
                <div className="privacy-toggle-row">
                  <div>
                    <span className="privacy-title">Last Seen & Online</span>
                    <p className="privacy-desc">Share when you were last active with your partner</p>
                  </div>
                  <select
                    className="settings-select"
                    value={lastSeen}
                    onChange={e => {
                      const val = e.target.value as 'partner' | 'nobody';
                      setLastSeen(val);
                      handleSavePrivacy({ lastSeen: val });
                    }}
                  >
                    <option value="partner">Partner</option>
                    <option value="nobody">Nobody</option>
                  </select>
                </div>

                <div className="privacy-toggle-row">
                  <div>
                    <span className="privacy-title">Read Receipts</span>
                    <p className="privacy-desc">Show blue checkmarks when you have read messages</p>
                  </div>
                  <input
                    type="checkbox"
                    className="settings-checkbox"
                    checked={readReceipts}
                    onChange={e => {
                      setReadReceipts(e.target.checked);
                      handleSavePrivacy({ readReceipts: e.target.checked });
                    }}
                  />
                </div>

                <div className="privacy-toggle-row">
                  <div>
                    <span className="privacy-title">Typing Indicator</span>
                    <p className="privacy-desc">Show when you are typing or recording in chat</p>
                  </div>
                  <input
                    type="checkbox"
                    className="settings-checkbox"
                    checked={typingIndicator}
                    onChange={e => {
                      setTypingIndicator(e.target.checked);
                      handleSavePrivacy({ typingIndicator: e.target.checked });
                    }}
                  />
                </div>
              </div>
            )}

            {/* 4. Security & Sessions Tab */}
            {activeTab === 'security' && (
              <div className="settings-security-section">
                <form onSubmit={handleChangePassword} className="settings-password-form">
                  <label className="settings-group-title">Change Password</label>
                  {passwordMsg && <div className="settings-alert success">{passwordMsg}</div>}
                  {passwordError && <div className="settings-alert error">{passwordError}</div>}

                  <div className="settings-field-group">
                    <label className="settings-label">Current Password</label>
                    <input
                      type="password"
                      className="settings-input"
                      value={currentPassword}
                      onChange={e => setCurrentPassword(e.target.value)}
                    />
                  </div>

                  <div className="settings-field-group">
                    <label className="settings-label">New Password</label>
                    <input
                      type="password"
                      className="settings-input"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                    />
                  </div>

                  <button type="submit" className="settings-submit-btn" disabled={changingPass}>
                    {changingPass ? 'Updating…' : 'Update Password'}
                  </button>
                </form>

                <div className="settings-devices-card">
                  <label className="settings-group-title">Active Devices</label>
                  {devices.map(d => (
                    <div key={d.deviceId} className="device-row">
                      <span className="device-icon">💻</span>
                      <div className="device-info">
                        <span className="device-name">{d.browser} {d.isCurrent && <span className="current-pill">Current Session</span>}</span>
                        <span className="device-meta">IP: {d.ip}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Storage & Data Protection Tab */}
            {activeTab === 'storage' && (
              <div className="settings-storage-section">
                {/* Wibby Storage & Media Breakdown (Req 10, 11, 18, 19) */}
                <div className="storage-status-card">
                  <div className="storage-card-header">
                    <div>
                      <h4 className="storage-card-title">Wibby Storage & Shared Media</h4>
                      <p className="storage-card-sub">
                        {mediaStats ? `Used: ${mediaStats.totalMediaFormatted} across ${mediaStats.totalMediaCount} files` : 'Calculating shared media storage…'}
                      </p>
                    </div>
                    {storageAudit && (
                      <span className={`storage-status-pill status-${storageAudit.status.toLowerCase()}`}>
                        {storageAudit.status} ({storageAudit.percentUsed}%)
                      </span>
                    )}
                  </div>

                  {storageAudit && (
                    <div className="storage-meter-wrap" style={{ marginBottom: 14 }}>
                      <div className="storage-meter-track">
                        <div
                          className={`storage-meter-fill fill-${storageAudit.status.toLowerCase()}`}
                          style={{ width: `${Math.min(100, storageAudit.percentUsed)}%` }}
                        />
                      </div>
                      <div className="storage-meter-labels">
                        <span>{storageAudit.usedMb} MB / {storageAudit.limitMb} MB Capacity</span>
                        <span>{storageAudit.percentUsed}% Utilized</span>
                      </div>
                    </div>
                  )}

                  {/* Advisory Storage Warning Banner (Req 19) */}
                  {storageAudit?.percentUsed >= 85 ? (
                    <div style={{ padding: '10px 12px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: 8, marginBottom: 14, fontSize: '0.8125rem', color: '#fca5a5' }}>
                      ⚠️ <strong>Critical Storage Limit:</strong> Your database storage is over 85%. You can export your media as a ZIP and delete older files using the Media Center. Wibby will never delete your files automatically.
                    </div>
                  ) : storageAudit?.percentUsed >= 75 ? (
                    <div style={{ padding: '10px 12px', background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: 8, marginBottom: 14, fontSize: '0.8125rem', color: '#fde68a' }}>
                      ⚡ <strong>High Usage Notice:</strong> Storage is approaching 75%. We recommend reviewing your shared Media and exporting a ZIP backup if desired.
                    </div>
                  ) : null}

                  {/* Media Category Breakdown */}
                  <div className="media-storage-breakdown">
                    <div className="media-breakdown-item">
                      <div className="media-breakdown-item-left">
                        <span>📸 Photos</span>
                      </div>
                      <div className="media-breakdown-item-right">
                        <span>{mediaStats?.breakdown?.photos?.count || 0} items</span>
                        <strong>{mediaStats?.breakdown?.photos?.formatted || '0 KB'}</strong>
                      </div>
                    </div>
                    <div className="media-breakdown-item">
                      <div className="media-breakdown-item-left">
                        <span>🎥 Videos</span>
                      </div>
                      <div className="media-breakdown-item-right">
                        <span>{mediaStats?.breakdown?.videos?.count || 0} items</span>
                        <strong>{mediaStats?.breakdown?.videos?.formatted || '0 KB'}</strong>
                      </div>
                    </div>
                    <div className="media-breakdown-item">
                      <div className="media-breakdown-item-left">
                        <span>📄 Documents</span>
                      </div>
                      <div className="media-breakdown-item-right">
                        <span>{mediaStats?.breakdown?.documents?.count || 0} items</span>
                        <strong>{mediaStats?.breakdown?.documents?.formatted || '0 KB'}</strong>
                      </div>
                    </div>
                    <div className="media-breakdown-item">
                      <div className="media-breakdown-item-left">
                        <span>🎙️ Voice Messages</span>
                      </div>
                      <div className="media-breakdown-item-right">
                        <span>{mediaStats?.breakdown?.voice?.count || 0} items</span>
                        <strong>{mediaStats?.breakdown?.voice?.formatted || '0 KB'}</strong>
                      </div>
                    </div>
                    <div className="media-breakdown-item">
                      <div className="media-breakdown-item-left">
                        <span>📦 Other Files</span>
                      </div>
                      <div className="media-breakdown-item-right">
                        <span>{mediaStats?.breakdown?.other?.count || 0} items</span>
                        <strong>{mediaStats?.breakdown?.other?.formatted || '0 KB'}</strong>
                      </div>
                    </div>
                  </div>

                  {onOpenMediaGallery && (
                    <button
                      type="button"
                      className="open-media-center-btn"
                      onClick={() => {
                        onClose();
                        onOpenMediaGallery();
                      }}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      <span>Open Media Gallery & Export ZIP</span>
                    </button>
                  )}
                </div>

                <div className="storage-status-card">
                  <div className="storage-card-header">
                    <div>
                      <h4 className="storage-card-title">MongoDB Storage Capacity</h4>
                      <p className="storage-card-sub">Real-time database utilization and threshold status</p>
                    </div>
                    {storageAudit && (
                      <span className={`storage-status-pill status-${storageAudit.status.toLowerCase()}`}>
                        {storageAudit.status} ({storageAudit.percentUsed}%)
                      </span>
                    )}
                  </div>

                  {loadingStorage ? (
                    <div className="storage-loading">Auditing MongoDB storage…</div>
                  ) : storageAudit ? (
                    <>
                      <div className="storage-meter-wrap">
                        <div className="storage-meter-track">
                          <div
                            className={`storage-meter-fill fill-${storageAudit.status.toLowerCase()}`}
                            style={{ width: `${Math.min(100, storageAudit.percentUsed)}%` }}
                          />
                        </div>
                        <div className="storage-meter-labels">
                          <span>{storageAudit.usedMb} MB Used</span>
                          <span>{storageAudit.limitMb} MB Limit ({storageAudit.percentUsed}%)</span>
                        </div>
                      </div>

                      <div className="storage-threshold-legend">
                        <span className="legend-chip normal">&lt;60% Normal</span>
                        <span className="legend-chip watch">60-75% Watch</span>
                        <span className="legend-chip warning">75-85% Warning</span>
                        <span className="legend-chip critical">85-90% Critical</span>
                        <span className="legend-chip emergency">&gt;90% Emergency</span>
                      </div>
                    </>
                  ) : (
                    <button type="button" className="refresh-audit-btn" onClick={fetchStorageAudit}>
                      Load Storage Metrics
                    </button>
                  )}
                </div>

                {/* Permanent Data Safety Guarantee */}
                <div className="storage-guarantee-card">
                  <div className="guarantee-header">
                    <IconShield size={20} color="#10B981" />
                    <h4>Permanent User Data Protected</h4>
                  </div>
                  <p className="guarantee-text">
                    Wibby <strong>never automatically wipes</strong> your messages, two-user conversations, call history, media files, or profiles based on age. All permanent user content is strictly preserved and protected from scheduled wipes.
                  </p>
                </div>

                {/* Safe Temporary Cleanup */}
                <div className="storage-cleanup-card">
                  <div className="cleanup-header">
                    <IconInfo size={18} color="var(--wibby-primary)" />
                    <h4>Safe Temporary Cleanup</h4>
                  </div>
                  <p className="cleanup-text">
                    Safely purges only temporary artifacts: expired 15-minute pairing codes, expired stories past retention grace period, and abandoned upload chunks. Permanent messages and user files are never touched.
                  </p>

                  {cleanupResult && (
                    <div className="cleanup-result-banner">
                      {cleanupResult}
                    </div>
                  )}

                  <button
                    type="button"
                    className="run-cleanup-btn"
                    disabled={cleaningUp}
                    onClick={handleRunSafeCleanup}
                  >
                    {cleaningUp ? 'Running Safe Cleanup…' : 'Run Safe Temporary Cleanup'}
                  </button>
                </div>

                {/* Collections Breakdown */}
                {storageAudit?.collections && (
                  <div className="storage-breakdown-card">
                    <h4 className="breakdown-title">Database Collections Breakdown</h4>
                    <div className="breakdown-table">
                      <div className="breakdown-row header">
                        <span>Collection</span>
                        <span>Type</span>
                        <span>Documents</span>
                        <span>Size</span>
                      </div>
                      {storageAudit.collections.permanent.map((col: any) => (
                        <div key={col.name} className="breakdown-row">
                          <span className="col-name font-mono">{col.name}</span>
                          <span className="col-badge permanent">Permanent</span>
                          <span className="col-count">{col.count}</span>
                          <span className="col-size">{col.sizeFormatted}</span>
                        </div>
                      ))}
                      {storageAudit.collections.media.map((col: any) => (
                        <div key={col.name} className="breakdown-row">
                          <span className="col-name font-mono">{col.name}</span>
                          <span className="col-badge media">Media GridFS</span>
                          <span className="col-count">{col.count}</span>
                          <span className="col-size">{col.sizeFormatted}</span>
                        </div>
                      ))}
                      {storageAudit.collections.temporary.map((col: any) => (
                        <div key={col.name} className="breakdown-row">
                          <span className="col-name font-mono">{col.name}</span>
                          <span className="col-badge temp">Temporary</span>
                          <span className="col-count">{col.count}</span>
                          <span className="col-size">{col.sizeFormatted}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 5. Account Deletion Tab */}
            {activeTab === 'account' && (
              <div className="settings-account-section">
                <div className="danger-box">
                  <h4 className="danger-title">Delete Account</h4>
                  <p className="danger-desc">
                    Permanently delete your Wibby account, unpair your connection, and remove all your messages and stories. This action cannot be undone.
                  </p>

                  {!confirmDelete ? (
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() => setConfirmDelete(true)}
                    >
                      Delete Account
                    </button>
                  ) : (
                    <div className="confirm-delete-box">
                      <p className="confirm-warn">Are you absolutely sure?</p>
                      <div className="confirm-actions">
                        <button
                          type="button"
                          className="cancel-delete-btn"
                          onClick={() => setConfirmDelete(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="confirm-delete-btn"
                          disabled={deleting}
                          onClick={handleDeleteAccount}
                        >
                          {deleting ? 'Deleting…' : 'Yes, Delete Everything'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
