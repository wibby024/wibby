import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { useSocket } from './SocketContext';
import {
  rtcService,
  type VoiceExperienceMode,
  type CallAudioQuality,
  type AudioPipelineMode,
  type VideoQualityMode,
  type RealtimeCallTelemetry
} from '../services/rtcService';
import { type VideoCodecPreference, fetchServerIceConfig } from '../config/rtcConfig';
import { ringtoneService } from '../services/ringtoneService';
import { resolvePartnerName } from '../utils/partnerName';
import { auth } from '../lib/firebase';

export type CallState =
  | 'IDLE'
  | 'OUTGOING_CALLING'
  | 'INCOMING_RINGING'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'ENDING'
  | 'ENDED'
  | 'FAILED'
  | 'BUSY';

export interface ActiveCall {
  callId: string;
  sessionId: string;
  conversationId: string;
  callType: 'voice' | 'video';
  isCaller: boolean;
  remoteUser: {
    id: string;
    name: string;
    avatar?: string | null;
  };
  duration: number;
  isMuted: boolean;
  isCameraOff?: boolean;
  isRemoteCameraOff?: boolean;
  isCameraUnavailable?: boolean;
  error?: string | null;
}

export interface RecoverableCallInfo {
  callId: string;
  conversationId: string;
  callType: 'voice' | 'video';
  callerId?: string;
  partnerName: string;
  partnerAvatar?: string | null;
  reconnectUntil: number;
}

interface CallContextType {
  callState: CallState;
  activeCall: ActiveCall | null;
  callType: 'voice' | 'video';
  sessionId: string | null;
  startCall: (conversationId: string, partner: any, type?: 'voice' | 'video') => Promise<void>;
  acceptCall: () => Promise<void>;
  rejectCall: (reason?: string) => void;
  cancelCall: () => void;
  hangup: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  switchCamera: (deviceId: string) => Promise<boolean>;
  flipCamera: () => Promise<boolean>;
  currentFacingMode: 'user' | 'environment';
  captureSnapshot: () => Promise<Blob | null>;
  isCameraOff: boolean;
  isRemoteCameraOff: boolean;
  isRemoteMuted: boolean;
  remoteMuteNotification: string | null;
  isCameraUnavailable: boolean;
  availableCameras: MediaDeviceInfo[];
  activeCameraDeviceId: string | null;
  reconnectStatusMessage: string | null;
  errorMessage: string | null;
  clearError: () => void;
  voiceExperience: VoiceExperienceMode;
  setVoiceExperience: (mode: VoiceExperienceMode) => void;
  callQuality: CallAudioQuality;
  isMinimized: boolean;
  minimizeCall: () => void;
  expandCall: () => void;
  requestKeyframe: () => void;
  isRemoteSpeaking: boolean;
  availableOutputDevices: MediaDeviceInfo[];
  selectedOutputDeviceId: string | null;
  setAudioOutputDevice: (deviceId: string) => Promise<void>;
  recoverableCall: RecoverableCallInfo | null;
  resumeRecoverableCall: () => Promise<void>;
  dismissRecoverableCall: () => void;
  audioPipelineMode: AudioPipelineMode;
  setAudioPipelineMode: (mode: AudioPipelineMode) => void;
  videoQualityMode: VideoQualityMode;
  setVideoQualityMode: (mode: VideoQualityMode) => Promise<void>;
  realtimeTelemetry: RealtimeCallTelemetry | null;
  videoCodecPreference: VideoCodecPreference;
  setVideoCodecPreference: (pref: VideoCodecPreference) => Promise<void>;
  enableSdpBandwidthPacing: boolean;
  setEnableSdpBandwidthPacing: (enabled: boolean) => void;
  videoBitrateTargetMbps: number;
  setVideoBitrateTargetMbps: (mbps: number) => Promise<void>;
  // Phase 10: Screen Sharing
  isScreenSharing: boolean;
  isRemoteScreenSharing: boolean;
  startScreenSharing: () => Promise<void>;
  stopScreenSharing: () => Promise<void>;
}

const CallContext = createContext<CallContextType | null>(null);

export function useCall() {
  const context = useContext(CallContext);
  if (!context) {
    throw new Error('useCall must be used within a CallProvider');
  }
  return context;
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { socket, isConnected } = useSocket();

  const [callState, setCallState] = useState<CallState>('IDLE');
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reconnectStatusMessage, setReconnectStatusMessage] = useState<string | null>(null);

  // Video State (Phase 9)
  const [isCameraOff, setIsCameraOff] = useState<boolean>(false);
  const [isRemoteCameraOff, setIsRemoteCameraOff] = useState<boolean>(false);
  const [isRemoteMuted, setIsRemoteMuted] = useState<boolean>(false);
  const [remoteMuteNotification, setRemoteMuteNotification] = useState<string | null>(null);
  const [isCameraUnavailable, setIsCameraUnavailable] = useState<boolean>(false);
  const [availableCameras, setAvailableCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeCameraDeviceId, setActiveCameraDeviceId] = useState<string | null>(null);
  const [currentFacingMode, setCurrentFacingMode] = useState<'user' | 'environment'>('user');

  // Recovery State
  const [recoverableCall, setRecoverableCall] = useState<RecoverableCallInfo | null>(null);

  // Floating Call State
  const [isMinimized, setIsMinimized] = useState<boolean>(false);

  // Speaking indicator (from rtcService RMS analysis)
  const [isRemoteSpeaking, setIsRemoteSpeaking] = useState<boolean>(false);

  // Audio output device routing
  const [availableOutputDevices, setAvailableOutputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedOutputDeviceId, setSelectedOutputDeviceId] = useState<string | null>(null);

  // Wibby Voice Engine: Voice Experience (Natural vs Focused vs Spatial Presence)
  const [voiceExperience, setVoiceExperienceState] = useState<VoiceExperienceMode>(() => {
    try {
      const saved = localStorage.getItem('wibby_voice_experience') as VoiceExperienceMode;
      return (saved === 'natural' || saved === 'focused' || saved === 'spatial') ? saved : 'natural';
    } catch {
      return 'natural';
    }
  });

  // Wibby Voice Engine: Real-time Audio Quality (derived from RTP packet loss & jitter)
  const [callQuality, setCallQuality] = useState<CallAudioQuality>('excellent');

  // Wibby Video & Audio Quality Modes (Phase 9 Final)
  const [audioPipelineMode, setAudioPipelineModeState] = useState<AudioPipelineMode>('native');
  const [videoQualityMode, setVideoQualityModeState] = useState<VideoQualityMode>('auto');
  const [realtimeTelemetry, setRealtimeTelemetry] = useState<RealtimeCallTelemetry | null>(null);
  const [videoCodecPreference, setVideoCodecPreferenceState] = useState<VideoCodecPreference>(() =>
    (rtcService.getVideoCodecPreference() || 'auto') as VideoCodecPreference
  );

  // Phase 10: Screen Sharing
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);
  const [isRemoteScreenSharing, setIsRemoteScreenSharing] = useState<boolean>(false);
  const [enableSdpBandwidthPacing, setEnableSdpBandwidthPacingState] = useState<boolean>(true);
  const [videoBitrateTargetMbps, setVideoBitrateTargetMbpsState] = useState<number>(6.0);

  useEffect(() => {
    rtcService.setOnTelemetryCallback((telemetry) => {
      setRealtimeTelemetry(telemetry);
    });
    rtcService.setOnFacingModeChangeCallback((mode) => {
      console.log('[CallContext] Camera facing mode updated:', mode);
      setCurrentFacingMode(mode);
    });
    rtcService.setOnAudioOutputDeviceChangedCallback((deviceId) => {
      console.log('[CallContext] Audio output device changed:', deviceId);
      setSelectedOutputDeviceId(deviceId);
      rtcService.getAudioOutputDevices().then(setAvailableOutputDevices).catch(() => {});
    });
    return () => {
      rtcService.setOnTelemetryCallback(null);
      rtcService.setOnFacingModeChangeCallback(null);
      rtcService.setOnAudioOutputDeviceChangedCallback(null);
    };
  }, []);

  const setAudioPipelineMode = useCallback((mode: AudioPipelineMode) => {
    setAudioPipelineModeState(mode);
    rtcService.setAudioPipelineMode(mode);
  }, []);

  const setVideoQualityMode = useCallback(async (mode: VideoQualityMode) => {
    setVideoQualityModeState(mode);
    await rtcService.setVideoQualityMode(mode);
  }, []);

  const setVideoCodecPreference = useCallback(async (pref: VideoCodecPreference) => {
    setVideoCodecPreferenceState(pref);
    await rtcService.setVideoCodecPreference(pref);
  }, []);

  const setEnableSdpBandwidthPacing = useCallback((enabled: boolean) => {
    setEnableSdpBandwidthPacingState(enabled);
    rtcService.setEnableSdpBandwidthPacing(enabled);
  }, []);

  const setVideoBitrateTargetMbps = useCallback(async (mbps: number) => {
    setVideoBitrateTargetMbpsState(mbps);
    await rtcService.setVideoBitrateTargetMbps(mbps);
  }, []);

  const activeCallRef = useRef<ActiveCall | null>(null);
  activeCallRef.current = activeCall;

  const callStateRef = useRef<CallState>('IDLE');
  callStateRef.current = callState;

  const sessionIdRef = useRef<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const errorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noAnswerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceRecoveryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isStartingCallRef = useRef(false);
  const inviteCountRef = useRef<Record<string, number>>({});
  const callRecoverableReceivedRef = useRef(false);

  // Stale call ID guard: if sessionStorage has a call ID from a prior session
  // but the server never sends call:recoverable, clear it after 10s to prevent ghost "active call" banner.
  useEffect(() => {
    const storedId = sessionStorage.getItem('wibby_active_call_id');
    if (!storedId) return;

    const timer = setTimeout(() => {
      if (!callRecoverableReceivedRef.current && callStateRef.current === 'IDLE') {
        console.log('[WIBBY CALL] Stale session call ID found but no recovery received — clearing.');
        sessionStorage.removeItem('wibby_active_call_id');
      }
    }, 10_000);

    return () => clearTimeout(timer);
  }, []);

  // Incoming call ringtone controller
  useEffect(() => {
    if (callState === 'INCOMING_RINGING') {
      const callId = activeCallRef.current?.callId || 'call_incoming';
      ringtoneService.start(callId);
    } else {
      ringtoneService.stop(activeCallRef.current?.callId);
    }
  }, [callState]);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearNoAnswerTimeout = useCallback(() => {
    if (noAnswerTimeoutRef.current) {
      clearTimeout(noAnswerTimeoutRef.current);
      noAnswerTimeoutRef.current = null;
    }
  }, []);

  const clearError = useCallback(() => {
    if (errorTimeoutRef.current) {
      clearTimeout(errorTimeoutRef.current);
      errorTimeoutRef.current = null;
    }
    setErrorMessage(null);
  }, []);

  const requestKeyframe = useCallback(() => {
    if (socket && activeCallRef.current) {
      socket.emit('call:keyframe-request', {
        callId: activeCallRef.current.callId,
        sessionId: rtcService.getSessionId()
      });
    }
  }, [socket]);

  const minimizeCall = useCallback(() => {
    setIsMinimized(true);
  }, []);

  const expandCall = useCallback(() => {
    setIsMinimized(false);
    setTimeout(() => {
      rtcService.recoverVideoPlayback();
      if (socket && activeCallRef.current) {
        socket.emit('call:keyframe-request', {
          callId: activeCallRef.current.callId,
          sessionId: rtcService.getSessionId()
        });
      }
    }, 40);
  }, [socket]);

  const setAudioOutputDevice = useCallback(async (deviceId: string) => {
    setSelectedOutputDeviceId(deviceId);
    await rtcService.setAudioOutputDevice(deviceId);
  }, []);

  const setVoiceExperience = useCallback((mode: VoiceExperienceMode) => {
    setVoiceExperienceState(mode);
    try {
      localStorage.setItem('wibby_voice_experience', mode);
    } catch {}
    rtcService.setVoiceExperience(mode);
  }, []);

  const handleQualityChange = useCallback((quality: CallAudioQuality) => {
    setCallQuality(quality);
  }, []);

  const handleSpeakingChange = useCallback((speaking: boolean) => {
    setIsRemoteSpeaking(speaking);
  }, []);

  const showTransientError = useCallback((msg: string, durationMs = 4000, rawError?: any) => {
    if (rawError) {
      console.error('[WIBBY WEBRTC ERROR] Call operation failed:', {
        userMessage: msg,
        errorName: rawError?.name,
        errorMessage: rawError?.message,
        errorConstraint: rawError?.constraint,
        stack: rawError?.stack,
        raw: rawError
      });
    }

    if (errorTimeoutRef.current) {
      clearTimeout(errorTimeoutRef.current);
      errorTimeoutRef.current = null;
    }

    setErrorMessage(msg);

    errorTimeoutRef.current = setTimeout(() => {
      setErrorMessage(null);
      errorTimeoutRef.current = null;
    }, durationMs);
  }, []);

  const formatMicrophoneError = useCallback((err: any): string => {
    const errorName = err?.name;
    if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
      return 'Microphone or camera permission denied. Please allow access in browser settings.';
    }
    if (errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError') {
      return 'No microphone or camera found. Please connect an input device.';
    }
    if (errorName === 'NotReadableError' || errorName === 'TrackStartError') {
      return 'Microphone or camera is already in use by another application.';
    }
    if (errorName === 'OverconstrainedError') {
      return 'Device does not support the requested media configuration.';
    }
    if (errorName === 'SecurityError') {
      return 'Media access is restricted by browser security policies.';
    }
    if (errorName === 'AbortError') {
      return 'Media access was aborted or interrupted.';
    }
    if (errorName === 'NotSupportedError') {
      return 'Media access is not supported by your browser.';
    }
    if (errorName === 'InvalidAccessError') {
      return 'Track is already configured for this call.';
    }
    if (errorName === 'InvalidStateError') {
      return 'Call connection was in an invalid state. Please try again.';
    }
    return 'Could not access microphone or camera';
  }, []);

  const resetCallState = useCallback((delayMs: number = 0) => {
    if (resetTimeoutRef.current) {
      clearTimeout(resetTimeoutRef.current);
      resetTimeoutRef.current = null;
    }
    if (iceRecoveryTimeoutRef.current) {
      clearTimeout(iceRecoveryTimeoutRef.current);
      iceRecoveryTimeoutRef.current = null;
    }
    clearTimer();
    clearNoAnswerTimeout();
    ringtoneService.stop();
    // Phase 10: stop screen sharing cleanly before full cleanup
    if (rtcService.isScreenSharingActive()) {
      rtcService.stopScreenSharing().catch(() => {});
      setIsScreenSharing(false);
      if (socket && activeCallRef.current) {
        socket.emit('call:screenshare-toggle', {
          callId: activeCallRef.current.callId,
          sessionId: sessionIdRef.current,
          isSharing: false
        });
      }
    }
    setIsRemoteScreenSharing(false);
    rtcService.cleanup();
    setCallQuality('excellent');
    setIsMinimized(false);
    setIsRemoteSpeaking(false);
    setIsCameraOff(false);
    setIsRemoteCameraOff(false);
    setIsRemoteMuted(false);
    setRemoteMuteNotification(null);
    setIsCameraUnavailable(false);
    setReconnectStatusMessage(null);
    setRecoverableCall(null);
    sessionIdRef.current = null;
    sessionStorage.removeItem('wibby_active_call_id');

    if (delayMs > 0) {
      resetTimeoutRef.current = setTimeout(() => {
        setActiveCall(null);
        setCallState('IDLE');
        resetTimeoutRef.current = null;
      }, delayMs);
    } else {
      setActiveCall(null);
      setCallState('IDLE');
    }
  }, [clearTimer, clearNoAnswerTimeout]);

  // Audio output device & camera enumeration when connected
  useEffect(() => {
    if (callState === 'CONNECTED') {
      rtcService.getAudioOutputDevices().then(devices => {
        setAvailableOutputDevices(devices);
      }).catch(() => {});

      if (activeCall?.callType === 'video') {
        rtcService.getAvailableCameras().then(cameras => {
          setAvailableCameras(cameras);
        }).catch(() => {});
      }
    }
  }, [callState, activeCall?.callType]);

  // WebRTC ICE Candidate & State Handlers
  const handleIceCandidate = useCallback((candidate: RTCIceCandidateInit) => {
    const currentCall = activeCallRef.current;
    if (socket && currentCall) {
      socket.emit('call:ice-candidate', {
        callId: currentCall.callId,
        sessionId: sessionIdRef.current,
        candidate
      });
    }
  }, [socket]);

  const handleConnectionStateChange = useCallback((state: RTCPeerConnectionState) => {
    console.log('[WIBBY CALL] WebRTC peerConnection state:', state);
    if (state === 'connected') {
      if (iceRecoveryTimeoutRef.current) {
        clearTimeout(iceRecoveryTimeoutRef.current);
        iceRecoveryTimeoutRef.current = null;
      }
      setCallState('CONNECTED');
      setReconnectStatusMessage(null);
    } else if (state === 'disconnected') {
      console.warn('[WIBBY CALL] WebRTC peerConnection temporarily disconnected');
      setCallState('RECONNECTING');
      setReconnectStatusMessage('Connection lost / Reconnecting...');
    } else if (state === 'failed') {
      console.warn('[WIBBY CALL] WebRTC peerConnection failed; allowing 12s recovery window before termination');
      setCallState('RECONNECTING');
      setReconnectStatusMessage('Reconnecting media...');
      if (!iceRecoveryTimeoutRef.current) {
        iceRecoveryTimeoutRef.current = setTimeout(() => {
          if (rtcService.isConnected()) {
            console.log('[WIBBY CALL] Media connection recovered during failure window');
            setCallState('CONNECTED');
            setReconnectStatusMessage(null);
          } else {
            console.error('[WIBBY CALL] Recovery window expired without reconnecting');
            setCallState('FAILED');
            showTransientError('Call connection failed. Please try again.', 4000);
            resetCallState(2500);
          }
          iceRecoveryTimeoutRef.current = null;
        }, 12000);
      }
    } else if (state === 'closed') {
      setCallState('ENDED');
      resetCallState(1500);
    }
  }, [resetCallState, showTransientError]);

  const handleIceConnectionStateChange = useCallback((state: RTCIceConnectionState) => {
    console.log('[WIBBY CALL] WebRTC ICE connection state:', state);
    if (state === 'connected' || state === 'completed') {
      if (iceRecoveryTimeoutRef.current) {
        clearTimeout(iceRecoveryTimeoutRef.current);
        iceRecoveryTimeoutRef.current = null;
      }
      setCallState('CONNECTED');
      setReconnectStatusMessage(null);
    } else if (state === 'disconnected') {
      setCallState('RECONNECTING');
      setReconnectStatusMessage('Connection lost / Reconnecting...');
    } else if (state === 'failed') {
      console.warn('[WIBBY CALL] ICE connection failed; allowing 12s recovery/restart window before termination');
      setCallState('RECONNECTING');
      setReconnectStatusMessage('Reconnecting media...');
      if (!iceRecoveryTimeoutRef.current) {
        iceRecoveryTimeoutRef.current = setTimeout(() => {
          if (rtcService.isConnected()) {
            console.log('[WIBBY CALL] Media connection recovered during ICE failure window');
            setCallState('CONNECTED');
            setReconnectStatusMessage(null);
          } else {
            console.error('[WIBBY CALL] ICE recovery window expired without reconnecting');
            setCallState('FAILED');
            showTransientError('Network connection lost during call.', 4000);
            resetCallState(2500);
          }
          iceRecoveryTimeoutRef.current = null;
        }, 12000);
      }
    }
  }, [resetCallState, showTransientError]);

  const handleRemoteAudioActive = useCallback(() => {
    console.log('[WIBBY CALL] Remote audio confirmed active and playing');
    setCallState(prev => (prev === 'CONNECTING' || prev === 'RECONNECTING') ? 'CONNECTED' : prev);
    setReconnectStatusMessage(null);
  }, []);

  const handleIceRestartNeeded = useCallback((offer: RTCSessionDescriptionInit) => {
    const currentCall = activeCallRef.current;
    if (socket && currentCall) {
      console.log('[WIBBY CALL] Transmitting ICE restart offer to peer:', currentCall.callId);
      socket.emit('call:offer', {
        callId: currentCall.callId,
        sessionId: sessionIdRef.current,
        sdp: offer
      });
    }
  }, [socket]);

  // Active call duration timer loop
  useEffect(() => {
    if (callState === 'CONNECTED') {
      clearTimer();
      timerRef.current = setInterval(() => {
        setActiveCall(prev => {
          if (!prev) return null;
          return { ...prev, duration: prev.duration + 1 };
        });
      }, 1000);
    } else {
      clearTimer();
    }
    return () => clearTimer();
  }, [callState, clearTimer]);

  // Check for recoverable calls & sync dynamic ICE servers on socket connect / reconnect
  useEffect(() => {
    if (!socket || !isConnected) return;

    if (auth.currentUser) {
      auth.currentUser.getIdToken().then(token => {
        fetchServerIceConfig(token).catch(() => {});
      }).catch(() => {});
    }

    socket.emit('call:check-recoverable');
    if (activeCallRef.current?.callId) {
      socket.emit('call:verify-active', { callId: activeCallRef.current.callId });
    }

    const handleRecoverable = (data: {
      callId: string;
      conversationId: string;
      callType: 'voice' | 'video';
      callerId?: string;
      partner: { id: string; name: string; avatar?: string | null };
      reconnectUntil: number;
    }) => {
      console.log('[WIBBY CALL] Received call:recoverable:', data);
      callRecoverableReceivedRef.current = true;
      const storedCallId = sessionStorage.getItem('wibby_active_call_id');

      const info: RecoverableCallInfo = {
        callId: data.callId,
        conversationId: data.conversationId,
        callType: data.callType,
        callerId: data.callerId,
        partnerName: resolvePartnerName(data.partner),
        partnerAvatar: data.partner?.avatar,
        reconnectUntil: data.reconnectUntil
      };

      // If user had this exact call in current tab before refresh/drop, auto-resume
      if (storedCallId === data.callId && callStateRef.current === 'IDLE') {
        console.log('[WIBBY CALL] Auto-resuming recent call from tab refresh:', data.callId);
        resumeCallWithInfo(info);
      } else {
        setRecoverableCall(info);
      }
    };

    socket.on('call:recoverable', handleRecoverable);
    return () => {
      socket.off('call:recoverable', handleRecoverable);
    };
  }, [socket, isConnected]);

  // Socket Signaling Event Listeners
  useEffect(() => {
    if (!socket) return;

    // 1. Incoming Call Invite
    const handleCallInvite = (data: {
      callId: string;
      sessionId?: string;
      conversationId: string;
      callerId: string;
      callerName: string;
      callerAvatar?: string | null;
      callType?: 'voice' | 'video';
    }) => {
      inviteCountRef.current[data.callId] = (inviteCountRef.current[data.callId] || 0) + 1;
      console.log(`[WIBBY CALL][INVITE] callId=${data.callId} inviteCount=${inviteCountRef.current[data.callId]}`, data);

      if (activeCallRef.current || callStateRef.current !== 'IDLE') {
        socket.emit('call:busy', { callId: data.callId, sessionId: data.sessionId });
        return;
      }

      const type = data.callType || 'voice';
      setActiveCall({
        callId: data.callId,
        sessionId: data.sessionId || '',
        conversationId: data.conversationId,
        callType: type,
        isCaller: false,
        remoteUser: {
          id: data.callerId,
          name: resolvePartnerName({ name: data.callerName, ...(data as any) }),
          avatar: data.callerAvatar
        },
        duration: 0,
        isMuted: false,
        isCameraOff: false,
        isRemoteCameraOff: false,
        isCameraUnavailable: false
      });
      setCallState('INCOMING_RINGING');
    };

    // 2. Call Ringing Acknowledgement (Caller receives)
    const handleCallRinging = (data: { callId: string }) => {
      if (activeCallRef.current?.callId === data.callId) {
        console.log('[WIBBY CALL] Call is ringing on recipient device');
      }
    };

    // 3. Call Accepted
    const handleCallAccepted = async (data: { callId: string; calleeSessionId?: string }) => {
      console.log('[WIBBY CALL] Received call:accepted:', data);
      const currentCall = activeCallRef.current;
      if (!currentCall || currentCall.callId !== data.callId) return;

      clearNoAnswerTimeout();
      clearError();
      setCallState('CONNECTING');

      // If we are the caller, we initiate the WebRTC offer
      if (currentCall.isCaller) {
        try {
          console.log('[WIBBY CALL] Caller creating WebRTC Offer...');
          const offer = await rtcService.createOffer();
          socket.emit('call:offer', {
            callId: currentCall.callId,
            sessionId: sessionIdRef.current,
            sdp: offer
          });
        } catch (err: any) {
          console.error('[WIBBY CALL] Error creating offer:', err);
          showTransientError('Failed to establish media connection.', 4000, err);
          resetCallState(2000);
        }
      }
    };

    // 4. WebRTC Offer received (Callee receives or reconnected peer receives)
    const handleCallOffer = async (data: { callId: string; sdp: RTCSessionDescriptionInit; sessionId?: string }) => {
      console.log('[WIBBY CALL] Received call:offer:', data.callId);
      const currentCall = activeCallRef.current;
      if (!currentCall || currentCall.callId !== data.callId) return;

      const wasConnected = callStateRef.current === 'CONNECTED' || rtcService.isConnected();
      try {
        if (!wasConnected) {
          setCallState('CONNECTING');
        }
        await rtcService.setRemoteDescription(data.sdp);
        const answer = await rtcService.createAnswer();
        socket.emit('call:answer', {
          callId: currentCall.callId,
          sessionId: sessionIdRef.current,
          sdp: answer
        });
        if (wasConnected || rtcService.isConnected()) {
          setCallState('CONNECTED');
        }
      } catch (err: any) {
        console.error('[WIBBY CALL] Error handling offer:', err);
        if (wasConnected || rtcService.isConnected()) {
          console.warn('[WIBBY CALL] Preserving active call despite offer handling error:', err);
        } else {
          showTransientError('Failed to connect call media.', 4000, err);
          resetCallState(2000);
        }
      }
    };

    // 5. WebRTC Answer received (Caller receives)
    const handleCallAnswer = async (data: { callId: string; sdp: RTCSessionDescriptionInit; sessionId?: string }) => {
      console.log('[WIBBY CALL] Received call:answer:', data.callId);
      const currentCall = activeCallRef.current;
      if (!currentCall || currentCall.callId !== data.callId) return;

      try {
        await rtcService.setRemoteDescription(data.sdp);
        if (rtcService.isConnected() && callStateRef.current !== 'CONNECTED') {
          setCallState('CONNECTED');
        }
      } catch (err: any) {
        console.error('[WIBBY CALL] Error setting remote description (answer):', err);
        if (callStateRef.current === 'CONNECTED' || rtcService.isConnected()) {
          console.warn('[WIBBY CALL] Preserving active call despite answer handling error:', err);
        } else {
          showTransientError('Failed to finalize media connection.', 4000, err);
          resetCallState(2000);
        }
      }
    };

    // 6. ICE Candidate received
    const handleRemoteIceCandidate = async (data: { callId: string; candidate: RTCIceCandidateInit; sessionId?: string }) => {
      const currentCall = activeCallRef.current;
      if (!currentCall || currentCall.callId !== data.callId) return;

      if (data.candidate) {
        await rtcService.addIceCandidate(data.candidate);
      }
    };

    // 7. Call Ended / Cancelled / Declined
    const handleCallEnded = (data: { callId: string; reason?: string; status?: string }) => {
      console.log('[WIBBY CALL] Received call:ended:', data);
      setRecoverableCall(prev => (prev?.callId === data.callId ? null : prev));
      sessionStorage.removeItem('wibby_active_call_id');
      const currentCall = activeCallRef.current;
      if (currentCall && currentCall.callId !== data.callId) return;

      setCallState('ENDED');
      if (data.reason === 'declined') {
        showTransientError('Call was declined', 4000);
      } else if (data.reason === 'cancelled') {
        showTransientError('Call was cancelled', 4000);
      } else if (data.reason === 'busy') {
        showTransientError('User is busy on another call', 4000);
      } else if (data.reason === 'disconnected') {
        showTransientError('Call ended: Partner disconnected', 4000);
      }

      resetCallState(1800);
    };

    // 8. User Busy
    const handleCallBusy = (data: { callId: string; message?: string }) => {
      console.log('[WIBBY CALL] Received call:busy');
      if (activeCallRef.current && activeCallRef.current.callId !== data.callId) return;
      setCallState('BUSY');
      showTransientError(data.message || 'User is currently on another call', 4000);
      resetCallState(3000);
    };

    // 9. Call Failed
    const handleCallFailed = (data: { callId?: string; message?: string }) => {
      console.log('[WIBBY CALL] Received call:failed:', data);
      if (data.callId && activeCallRef.current && activeCallRef.current.callId !== data.callId) return;
      setCallState('FAILED');
      showTransientError(data.message || 'Unable to place call', 4000);
      resetCallState(2500);
    };

    // 10. Remote Camera Toggle (Phase 9)

    const handleRemoteMute = (data: { callId: string; isMuted: boolean }) => {
      console.log('[WIBBY CALL] Received call:mute:', data);
      if (activeCallRef.current?.callId !== data.callId) return;
      setIsRemoteMuted(data.isMuted);
      setRemoteMuteNotification(data.isMuted ? "Microphone off" : null);
      if (data.isMuted) {
        setTimeout(() => setRemoteMuteNotification(null), 3000);
      }
    };

    const handleCameraToggle = (data: { callId: string; isCameraOff: boolean }) => {
      console.log('[WIBBY CALL] Received call:camera-toggle:', data);
      if (activeCallRef.current?.callId !== data.callId) return;
      setIsRemoteCameraOff(data.isCameraOff);
      rtcService.setIsRemoteCameraOff(data.isCameraOff);
      setActiveCall(prev => prev ? { ...prev, isRemoteCameraOff: data.isCameraOff } : null);
    };

    // 11. Peer Reconnecting (e.g. Network Drop or Tab Closed, Phase 9)
    const handlePeerReconnecting = (data: { callId: string; message?: string }) => {
      console.log('[WIBBY CALL] Received call:peer-reconnecting:', data);
      if (activeCallRef.current?.callId !== data.callId) return;
      setCallState('RECONNECTING');
      setReconnectStatusMessage(data.message || 'Connection lost / Reconnecting...');
    };

    // 12. Peer Reconnected (Phase 9)
    const handlePeerReconnected = async (data: {
      callId: string;
      callType: 'voice' | 'video';
      callerSessionId: string;
      calleeSessionId: string;
    }) => {
      console.log('[WIBBY CALL] Received call:peer-reconnected:', data);
      const currentCall = activeCallRef.current;
      if (!currentCall || currentCall.callId !== data.callId) return;

      setReconnectStatusMessage(null);
      setCallState('CONNECTING');

      // Re-trigger offer from caller side
      if (currentCall.isCaller) {
        try {
          console.log('[WIBBY CALL] Reconnected caller creating WebRTC offer...');
          const offer = await rtcService.createOffer();
          socket.emit('call:offer', {
            callId: currentCall.callId,
            sessionId: sessionIdRef.current,
            sdp: offer
          });
        } catch (err) {
          console.error('[WIBBY CALL] Failed to create offer after peer reconnected:', err);
        }
      }
    };

    // 13. Session Superseded (Old tab transport protection, Phase 9)
    const handleSessionSuperseded = (data: { callId: string }) => {
      console.warn('[WIBBY CALL] Session superseded by recovered instance; closing transport gracefully:', data.callId);
      clearTimer();
      rtcService.cleanup();
      setActiveCall(null);
      setCallState('IDLE');
      sessionStorage.removeItem('wibby_active_call_id');
    };

    // 14. Remote Screen Sharing Toggle (Phase 10)
    const handleRemoteScreenShareToggle = (data: { callId: string; userId?: string; isSharing: boolean }) => {
      console.log('[WIBBY CALL] Peer screen share toggle received:', data);
      const currentUid = auth.currentUser?.uid;
      if (data.userId && currentUid && String(data.userId) === String(currentUid)) {
        return;
      }
      setIsRemoteScreenSharing(data.isSharing);
    };

    // 15. Keyframe Request from partner (Phase 9 Video Freeze / Maximize Recovery)
    const handleKeyframeRequest = (data: { callId: string }) => {
      if (activeCallRef.current && activeCallRef.current.callId === data.callId) {
        console.log('[WIBBY CALL] Partner requested IDR keyframe; generating on sender');
        rtcService.sendKeyframe();
      }
    };

    // 16. Verified active call response after socket reconnection
    const handleCallVerifiedActive = (data: { callId: string; status: string }) => {
      console.log('[WIBBY CALL] Call verified active by server:', data);
      if (activeCallRef.current?.callId !== data.callId) return;
      setReconnectStatusMessage(null);
      if (rtcService.isConnected() || data.status === 'connected') {
        setCallState('CONNECTED');
      }
    };

    // 17. Partner resumed active socket connection
    const handleCallPeerResumed = (data: { callId: string }) => {
      console.log('[WIBBY CALL] Partner resumed active call connection:', data);
      if (activeCallRef.current?.callId !== data.callId) return;
      setReconnectStatusMessage(null);
      if (rtcService.isConnected()) {
        setCallState('CONNECTED');
      }
    };

    socket.on('call:invite', handleCallInvite);
    socket.on('call:ringing', handleCallRinging);
    socket.on('call:accepted', handleCallAccepted);
    socket.on('call:offer', handleCallOffer);
    socket.on('call:answer', handleCallAnswer);
    socket.on('call:ice-candidate', handleRemoteIceCandidate);
    socket.on('call:ended', handleCallEnded);
    socket.on('call:busy', handleCallBusy);
    socket.on('call:failed', handleCallFailed);
    socket.on('call:mute', handleRemoteMute);
    socket.on('call:camera-toggle', handleCameraToggle);
    socket.on('call:peer-reconnecting', handlePeerReconnecting);
    socket.on('call:peer-reconnected', handlePeerReconnected);
    socket.on('call:session-superseded', handleSessionSuperseded);
    socket.on('call:screenshare-toggle', handleRemoteScreenShareToggle);
    socket.on('call:keyframe-request', handleKeyframeRequest);
    socket.on('call:verified-active', handleCallVerifiedActive);
    socket.on('call:peer-resumed', handleCallPeerResumed);

    return () => {
      socket.off('call:invite', handleCallInvite);
      socket.off('call:ringing', handleCallRinging);
      socket.off('call:accepted', handleCallAccepted);
      socket.off('call:offer', handleCallOffer);
      socket.off('call:answer', handleCallAnswer);
      socket.off('call:ice-candidate', handleRemoteIceCandidate);
      socket.off('call:ended', handleCallEnded);
      socket.off('call:busy', handleCallBusy);
      socket.off('call:failed', handleCallFailed);
      socket.off('call:mute', handleRemoteMute);
      socket.off('call:camera-toggle', handleCameraToggle);
      socket.off('call:peer-reconnecting', handlePeerReconnecting);
      socket.off('call:peer-reconnected', handlePeerReconnected);
      socket.off('call:session-superseded', handleSessionSuperseded);
      socket.off('call:screenshare-toggle', handleRemoteScreenShareToggle);
      socket.off('call:keyframe-request', handleKeyframeRequest);
      socket.off('call:verified-active', handleCallVerifiedActive);
      socket.off('call:peer-resumed', handleCallPeerResumed);
    };
  }, [socket, resetCallState, clearError, showTransientError, clearTimer]);

  // Clean up on component unmount
  useEffect(() => {
    return () => {
      if (resetTimeoutRef.current) {
        clearTimeout(resetTimeoutRef.current);
        resetTimeoutRef.current = null;
      }
      clearTimer();
      clearError();
      ringtoneService.destroy();
      rtcService.cleanup();
    };
  }, [clearTimer, clearError]);

  // Phase 10: Register screen-sharing-ended callback so OS Stop Sharing syncs React state
  useEffect(() => {
    rtcService.setOnScreenSharingEndedCallback(() => {
      setIsScreenSharing(false);
      if (socket && activeCallRef.current) {
        socket.emit('call:screenshare-toggle', {
          callId: activeCallRef.current.callId,
          sessionId: sessionIdRef.current,
          isSharing: false
        });
      }
      // If a pending stop offer was generated (display audio was removed), emit it now
      const pendingOffer = (rtcService as any)._pendingStopOffer;
      if (pendingOffer && socket && activeCallRef.current) {
        socket.emit('call:offer', {
          callId: activeCallRef.current.callId,
          sessionId: sessionIdRef.current,
          sdp: pendingOffer
        });
        delete (rtcService as any)._pendingStopOffer;
      }
    });
    return () => {
      rtcService.setOnScreenSharingEndedCallback(null);
    };
  }, [socket]);

  /**
   * Action: Start Voice or Video Call (Caller)
   */
  const startCall = async (conversationId: string, partner: any, type: 'voice' | 'video' = 'voice') => {
    if (!socket || !isConnected) {
      showTransientError('Cannot make a call while disconnected from server', 4000);
      return;
    }
    if (callState !== 'IDLE' || isStartingCallRef.current) {
      console.warn('[WIBBY CALL] Cannot start call: already in progress');
      return;
    }

    isStartingCallRef.current = true;
    const callId = `call_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const freshSessionId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    sessionIdRef.current = freshSessionId;
    sessionStorage.setItem('wibby_active_call_id', callId);

    const partnerName = resolvePartnerName(partner);
    const partnerAvatar = partner?.avatarUrl || partner?.avatar || null;
    const newCall: ActiveCall = {
      callId,
      sessionId: freshSessionId,
      conversationId,
      callType: type,
      isCaller: true,
      remoteUser: {
        id: partner?.firebaseUid || '',
        name: partnerName,
        avatar: partnerAvatar
      },
      duration: 0,
      isMuted: false,
      isCameraOff: false,
      isRemoteCameraOff: false,
      isCameraUnavailable: false
    };

    // Instant UI feedback (Issue 3B - Call start feels instantaneous)
    setActiveCall(newCall);
    setIsCameraOff(false);
    setIsCameraUnavailable(false);
    setIsRemoteCameraOff(false);
    setIsRemoteMuted(false);
    setRemoteMuteNotification(null);
    setCallState('OUTGOING_CALLING');

    try {
      clearError();
      rtcService.unlockRemoteAudio();

      // 1. Acquire local media (audio + video, or audio-only fallback)
      const { stream, cameraUnavailable } = await rtcService.acquireLocalMedia(type);

      if (cameraUnavailable) {
        setIsCameraOff(true);
        setIsCameraUnavailable(true);
        setActiveCall(prev => prev ? {
          ...prev,
          isCameraOff: true,
          isCameraUnavailable: true
        } : prev);
      }

      // 2. Initialize PeerConnection (Caller is impolite peer)
      rtcService.setIsPolitePeer(false);
      rtcService.initPeerConnection(
        callId,
        stream,
        handleIceCandidate,
        handleConnectionStateChange,
        handleIceConnectionStateChange,
        handleRemoteAudioActive,
        handleIceRestartNeeded,
        handleQualityChange,
        voiceExperience,
        handleSpeakingChange,
        type,
        freshSessionId
      );

      // 3. Emit call invite to server
      socket.emit('call:invite', {
        callId,
        sessionId: freshSessionId,
        conversationId,
        callType: type
      });
      console.log(`[WIBBY CALL] Outgoing ${type} call initiated: ${callId}`);

      // 5. No-answer auto-cancel: if callee doesn't respond in 45s, cancel the call
      clearNoAnswerTimeout();
      noAnswerTimeoutRef.current = setTimeout(() => {
        if (callStateRef.current === 'OUTGOING_CALLING' && activeCallRef.current?.callId === callId) {
          console.log('[WIBBY CALL] No answer after 45s — auto-cancelling call');
          if (socket) {
            socket.emit('call:hangup', {
              callId,
              sessionId: sessionIdRef.current,
              reason: 'no_answer'
            });
          }
          showTransientError('No answer', 3000);
          resetCallState(1000);
        }
      }, 45000);
    } catch (err: any) {
      console.error('[WIBBY CALL] Error starting call:', err);
      const msg = formatMicrophoneError(err);
      showTransientError(msg, 4000, err);
      resetCallState(0);
    } finally {
      isStartingCallRef.current = false;
    }
  };

  /**
   * Action: Accept Incoming Call (Callee)
   */
  const acceptCall = async () => {
    const currentCall = activeCallRef.current;
    if (!socket || !currentCall || callState !== 'INCOMING_RINGING') return;

    try {
      clearError();
      console.log('[WIBBY CALL] Accepting call:', currentCall.callId);

      // Instant UI response: stop ringtone and show CONNECTING state immediately
      ringtoneService.stop(currentCall.callId);
      setCallState('CONNECTING');

      rtcService.unlockRemoteAudio();

      const freshSessionId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      sessionIdRef.current = freshSessionId;
      sessionStorage.setItem('wibby_active_call_id', currentCall.callId);

      // 1. Acquire local media upon acceptance
      const { stream, cameraUnavailable } = await rtcService.acquireLocalMedia(currentCall.callType);

      // 2. Initialize PeerConnection (Callee is polite peer)
      rtcService.setIsPolitePeer(true);
      rtcService.initPeerConnection(
        currentCall.callId,
        stream,
        handleIceCandidate,
        handleConnectionStateChange,
        handleIceConnectionStateChange,
        handleRemoteAudioActive,
        handleIceRestartNeeded,
        handleQualityChange,
        voiceExperience,
        handleSpeakingChange,
        currentCall.callType,
        freshSessionId
      );

      setIsCameraOff(cameraUnavailable);
      setIsCameraUnavailable(cameraUnavailable);
      setActiveCall(prev => prev ? {
        ...prev,
        sessionId: freshSessionId,
        isCameraOff: cameraUnavailable,
        isCameraUnavailable: cameraUnavailable
      } : null);

      setCallState('CONNECTING');

      // 3. Emit accept event to server
      socket.emit('call:accept', {
        callId: currentCall.callId,
        sessionId: freshSessionId
      });
    } catch (err: any) {
      console.error('[WIBBY CALL] Error accepting call:', err);
      const msg = formatMicrophoneError(err);
      showTransientError(msg, 4000, err);
      rejectCall('mic_permission_denied');
    }
  };

  /**
   * Action: Reject / Decline Incoming Call
   */
  const rejectCall = (reason: string = 'declined') => {
    clearError();
    const currentCall = activeCallRef.current;
    if (socket && currentCall) {
      socket.emit('call:reject', {
        callId: currentCall.callId,
        sessionId: sessionIdRef.current,
        reason
      });
    }
    setCallState('ENDED');
    resetCallState(800);
  };

  /**
   * Action: Cancel Outgoing Call (before callee accepts)
   */
  const cancelCall = () => {
    clearError();
    const currentCall = activeCallRef.current;
    if (socket && currentCall) {
      socket.emit('call:hangup', {
        callId: currentCall.callId,
        sessionId: sessionIdRef.current,
        reason: 'cancelled'
      });
    }
    setCallState('ENDED');
    resetCallState(800);
  };

  /**
   * Action: Hang Up Active / Connecting Call
   */
  const hangup = () => {
    clearError();
    const currentCall = activeCallRef.current;
    if (socket && currentCall) {
      socket.emit('call:hangup', {
        callId: currentCall.callId,
        sessionId: sessionIdRef.current,
        reason: 'hangup'
      });
    }
    setCallState('ENDED');
    resetCallState(800);
  };

  /**
   * Action: Toggle Local Microphone Mute
   */
  const toggleMute = () => {
    setActiveCall(prev => {
      if (!prev) return null;
      const nextMuted = !prev.isMuted;
      rtcService.setMuted(nextMuted);

      if (socket) {
        socket.emit('call:mute', {
          callId: prev.callId,
          sessionId: sessionIdRef.current,
          isMuted: nextMuted
        });
      }

      return { ...prev, isMuted: nextMuted };
    });
  };

  /**
   * Action: Toggle Local Camera (Phase 9)
   */
  const toggleCamera = () => {
    if (isCameraUnavailable) {
      showTransientError('Camera is unavailable on this device.', 3000);
      return;
    }
    const nextOff = !isCameraOff;
    rtcService.setCameraEnabled(!nextOff);
    setIsCameraOff(nextOff);
    setActiveCall(prev => prev ? { ...prev, isCameraOff: nextOff } : null);

    if (socket && activeCallRef.current) {
      socket.emit('call:camera-toggle', {
        callId: activeCallRef.current.callId,
        sessionId: sessionIdRef.current,
        isCameraOff: nextOff
      });
    }
  };

  /**
   * Action: Switch Camera Device (Phase 9)
   */
  const switchCamera = async (deviceId: string): Promise<boolean> => {
    const success = await rtcService.switchCamera(deviceId);
    if (success) {
      setActiveCameraDeviceId(deviceId);
      setCurrentFacingMode(rtcService.getFacingMode());
    }
    return success;
  };

  /**
   * Action: Flip Camera (front <-> rear) using facingMode toggle.
   * Works on mobile (physical camera switch) and desktop (graceful fallback).
   */
  const flipCamera = async (): Promise<boolean> => {
    const success = await rtcService.flipCamera();
    if (success) {
      setCurrentFacingMode(rtcService.getFacingMode());
    }
    return success;
  };

  /**
   * Action: Capture Photo Snapshot (Phase 9)
   */
  const captureSnapshot = async (): Promise<Blob | null> => {
    return rtcService.captureSnapshot();
  };

  /**
   * Phase 10: Start Screen Sharing.
   * Calls rtcService.startScreenSharing with a renegotiation callback that emits
   * call:offer through the existing signaling path when display audio is present.
   */
  const startScreenSharing = async () => {
    if (!socket || !activeCallRef.current) return;

    const handleNegotiationOffer = (offer: RTCSessionDescriptionInit) => {
      if (!socket || !activeCallRef.current) return;
      console.log('[WIBBY CALL] Screen share: emitting renegotiation offer for display audio');
      socket.emit('call:offer', {
        callId: activeCallRef.current.callId,
        sessionId: sessionIdRef.current,
        sdp: offer
      });
    };

    const result = await rtcService.startScreenSharing(handleNegotiationOffer);
    if (result === 'started') {
      setIsScreenSharing(true);
      if (socket && activeCallRef.current) {
        socket.emit('call:screenshare-toggle', {
          callId: activeCallRef.current.callId,
          sessionId: sessionIdRef.current,
          isSharing: true
        });
      }
    }
    // 'cancelled' and 'error' are intentionally silent — call continues normally
  };

  /**
   * Phase 10: Stop Screen Sharing.
   * Restores camera, removes display audio sender (if any), and triggers
   * renegotiation via the pending offer mechanism.
   */
  const stopScreenSharing = async () => {
    await rtcService.stopScreenSharing();
    setIsScreenSharing(false);
    if (socket && activeCallRef.current) {
      socket.emit('call:screenshare-toggle', {
        callId: activeCallRef.current.callId,
        sessionId: sessionIdRef.current,
        isSharing: false
      });
    }
    // Emit re-offer if display audio sender was removed (stored as _pendingStopOffer)
    const pendingOffer = (rtcService as any)._pendingStopOffer;
    if (pendingOffer && socket && activeCallRef.current) {
      console.log('[WIBBY CALL] Screen share stopped: emitting renegotiation offer to remove display audio');
      socket.emit('call:offer', {
        callId: activeCallRef.current.callId,
        sessionId: sessionIdRef.current,
        sdp: pendingOffer
      });
      delete (rtcService as any)._pendingStopOffer;
    }
  };

  /**
   * Helper: Rehydrate an existing ongoing call (Persistent Recovery)
   */
  const resumeCallWithInfo = async (info: RecoverableCallInfo) => {
    if (!socket || !isConnected) return;

    try {
      clearError();
      rtcService.unlockRemoteAudio();

      const freshSessionId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      sessionIdRef.current = freshSessionId;
      sessionStorage.setItem('wibby_active_call_id', info.callId);

      const { stream, cameraUnavailable } = await rtcService.acquireLocalMedia(info.callType);

      const currentUid = auth.currentUser?.uid;
      const isCaller = info.callerId && currentUid ? info.callerId === currentUid : true;
      rtcService.setIsPolitePeer(!isCaller);

      rtcService.initPeerConnection(
        info.callId,
        stream,
        handleIceCandidate,
        handleConnectionStateChange,
        handleIceConnectionStateChange,
        handleRemoteAudioActive,
        handleIceRestartNeeded,
        handleQualityChange,
        voiceExperience,
        handleSpeakingChange,
        info.callType,
        freshSessionId
      );
      const recoveredCall: ActiveCall = {
        callId: info.callId,
        sessionId: freshSessionId,
        conversationId: info.conversationId,
        callType: info.callType,
        isCaller, // Only authoritative caller initiates offer on reconnect
        remoteUser: {
          id: '',
          name: info.partnerName,
          avatar: info.partnerAvatar || null
        },
        duration: 0,
        isMuted: false,
        isCameraOff: cameraUnavailable,
        isRemoteCameraOff: false,
        isCameraUnavailable: cameraUnavailable
      };

      setActiveCall(recoveredCall);
      setIsCameraOff(cameraUnavailable);
      setIsCameraUnavailable(cameraUnavailable);
      setRecoverableCall(null);
      setCallState('CONNECTING');
      setReconnectStatusMessage('Reconnecting...');

      socket.emit('call:reconnect', {
        callId: info.callId,
        sessionId: freshSessionId
      });
      console.log(`[WIBBY CALL] Reconnecting to call ${info.callId} with new session ${freshSessionId} (isCaller=${isCaller})`);
    } catch (err: any) {
      console.error('[WIBBY CALL] Error resuming call:', err);
      const msg = formatMicrophoneError(err);
      showTransientError(msg, 4000, err);
      resetCallState(0);
    }
  };

  const resumeRecoverableCall = async () => {
    if (recoverableCall) {
      await resumeCallWithInfo(recoverableCall);
    }
  };

  const dismissRecoverableCall = () => {
    if (recoverableCall?.callId && socket) {
      socket.emit('call:dismiss-recoverable', { callId: recoverableCall.callId });
    }
    sessionStorage.removeItem('wibby_active_call_id');
    setRecoverableCall(null);
    clearTimer();
    rtcService.cleanup();
    setActiveCall(null);
    setCallState('IDLE');
  };

  return (
    <CallContext.Provider
      value={{
        isRemoteMuted,
        remoteMuteNotification,
        callState,
        activeCall,
        callType: activeCall?.callType || 'voice',
        sessionId: sessionIdRef.current,
        startCall,
        acceptCall,
        rejectCall,
        cancelCall,
        hangup,
        toggleMute,
        toggleCamera,
        switchCamera,
        flipCamera,
        captureSnapshot,
        isCameraOff,
        isRemoteCameraOff,
        isCameraUnavailable,
        availableCameras,
        activeCameraDeviceId,
        currentFacingMode,
        reconnectStatusMessage,
        errorMessage,
        clearError,
        voiceExperience,
        setVoiceExperience,
        callQuality,
        isMinimized,
        minimizeCall,
        expandCall,
        requestKeyframe,
        isRemoteSpeaking,
        availableOutputDevices,
        selectedOutputDeviceId,
        setAudioOutputDevice,
        recoverableCall,
        resumeRecoverableCall,
        dismissRecoverableCall,
        audioPipelineMode,
        setAudioPipelineMode,
        videoQualityMode,
        setVideoQualityMode,
        realtimeTelemetry,
        videoCodecPreference,
        setVideoCodecPreference,
        enableSdpBandwidthPacing,
        setEnableSdpBandwidthPacing,
        videoBitrateTargetMbps,
        setVideoBitrateTargetMbps,
        // Phase 10: Screen Sharing
        isScreenSharing,
        isRemoteScreenSharing,
        startScreenSharing,
        stopScreenSharing
      }}
    >
      {children}
    </CallContext.Provider>
  );
}
