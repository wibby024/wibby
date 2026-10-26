import {
  RTC_CONFIG,
  AUDIO_MEDIA_CONSTRAINTS,
  PRODUCTION_CAMERA_CONSTRAINTS,
  formatNegotiatedSdp,
  type VideoCodecPreference
} from '../config/rtcConfig';

export type VoiceExperienceMode = 'natural' | 'focused' | 'spatial';
export type AudioPipelineMode = 'native' | 'processed';
export type VideoQualityMode = 'auto' | '1080p' | '720p' | 'data-saver';
export type CallAudioQuality = 'excellent' | 'degraded' | 'poor';

export interface CallQualityMetrics {
  packetLossRate: number;
  jitterMs: number;
  rttMs: number;
  audioLevel: number;
  packetsReceived: number;
  packetsLost: number;
}

export interface RealtimeCallTelemetry {
  // 1. Capture & Local Camera Monitor (Test 1)
  cameraCapability?: string;
  actualCaptureResolution?: string;
  captureWidth: number;
  captureHeight: number;
  captureFps: number;
  localPresentedFps: number;
  localAvgFrameIntervalMs: number;
  localFrameIntervalVarianceMs: number;
  localMaxFrameGapMs: number;

  // 2. WebRTC Outbound Sender (Test 2)
  sendWidth: number;
  sendHeight: number;
  sendFps: number;
  encodedFps: number;
  sentFps: number;
  sendBitrateMbps: number;
  staticBitrateMbps?: number;
  motionBitrateMbps?: number;
  bitrateCeilingMbps?: number;
  framesSent?: number;
  framesEncoded?: number;
  qualityLimitationReason: string;
  qualityLimitationDurations?: string;
  encoderImplementation?: string;

  // 3. WebRTC Inbound Receiver (Test 4)
  receiveWidth: number;
  receiveHeight: number;
  receiveFps: number;
  decodedFps: number;
  droppedFps: number;
  receiveBitrateMbps: number;
  framesReceived?: number;
  framesDecoded?: number;
  framesDropped?: number;
  decoderImplementation?: string;
  videoPacketsLost: number;
  videoPacketLossRate: number;
  videoJitterMs: number;

  // Audio Receiver
  audioCodec: string;
  audioSampleRate: number;
  audioBitrateKbps: number;
  audioPacketsLost: number;
  audioPacketLossRate: number;
  audioJitterMs: number;
  audioJitterBufferDelayMs: number;
  audioConcealedSamples: number;
  audioLevel: number;

  // 4. Network & Transport (Test 3)
  rttMs: number;
  availableOutgoingBitrateKbps: number;
  availableIncomingBitrateKbps?: number;
  iceCandidateType: string;
  candidatePairRoute?: string;
  turnStatus: string;
  qualityScore: 'excellent' | 'degraded' | 'poor';

  // 5. Remote Display Pacing & Freeze Telemetry (Test 5 - rVFC)
  presentedFps: number;
  avgFrameIntervalMs: number;
  frameIntervalVarianceMs: number;
  maxFrameGapMs: number;
  freezeCount: number;
  maxFreezeDurationMs: number;
  activeVideoCodec: string;
}

export class RTCService {
  private peerConnection: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private remoteAudioElement: HTMLAudioElement | null = null;
  private remoteDisplayAudioElement: HTMLAudioElement | null = null;
  private remoteDisplayAudioTrack: MediaStreamTrack | null = null;
  private remoteAudioTrack: MediaStreamTrack | null = null;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;

  // Audio Output Routing & Device Change Detection (Issue 4)
  private selectedOutputDeviceId: string | null = null;
  private onAudioOutputDeviceChangedCallback: ((deviceId: string) => void) | null = null;

  constructor() {
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', this.handleDeviceChange);
    }
  }

  setOnAudioOutputDeviceChangedCallback(cb: ((deviceId: string) => void) | null) {
    this.onAudioOutputDeviceChangedCallback = cb;
  }

  handleDeviceChange = async () => {
    console.log('[WIBBY AUDIO] Browser devicechange event detected');
    try {
      const outputDevices = await this.getAudioOutputDevices();
      console.log('[WIBBY AUDIO] Available audio outputs on devicechange:', outputDevices.map(d => ({ label: d.label, id: d.deviceId })));

      // If there is an active call or remote audio element
      if (this.peerConnection || this.remoteAudioElement) {
        let targetId = 'default';
        if (this.selectedOutputDeviceId && outputDevices.some(d => d.deviceId === this.selectedOutputDeviceId)) {
          targetId = this.selectedOutputDeviceId;
        } else if (outputDevices.length > 0) {
          targetId = outputDevices.find(d => d.deviceId === 'default')?.deviceId || outputDevices[0].deviceId;
        }

        await this.setAudioOutputDevice(targetId);

        if (this.onAudioOutputDeviceChangedCallback) {
          this.onAudioOutputDeviceChangedCallback(targetId);
        }
      }
    } catch (err) {
      console.warn('[WIBBY AUDIO] Error handling devicechange:', err);
    }
  };

  // Video Engine State (Phase 9)
  private callType: 'voice' | 'video' = 'voice';
  private sessionId: string | null = null;
  private localVideoElement: HTMLVideoElement | null = null;
  private remoteVideoElement: HTMLVideoElement | null = null;
  private localVideoElements = new Set<HTMLVideoElement>();
  private remoteVideoElements = new Set<HTMLVideoElement>();
  private remoteVideoStream: MediaStream | null = null;
  private remoteVideoTrack: MediaStreamTrack | null = null;
  private isCameraOff = false;
  private isCameraUnavailable = false;
  private isRemoteCameraOff = false;
  private isPolitePeer = false;
  private lastStatsLogTimestamp = 0;
  private lastIceRestartTimestamp = 0;
  private diagnosticRingBuffer: Array<{ timestamp: number; trigger: string; data: any }> = [];

  setIsPolitePeer(isPolite: boolean): void {
    this.isPolitePeer = isPolite;
  }

  setIsRemoteCameraOff(off: boolean): void {
    this.isRemoteCameraOff = off;
  }

  recordDiagnostic(trigger: string, data: any): void {
    this.diagnosticRingBuffer.push({ timestamp: Date.now(), trigger, data });
    if (this.diagnosticRingBuffer.length > 50) {
      this.diagnosticRingBuffer.shift();
    }
  }

  getDiagnostics(): Array<{ timestamp: number; trigger: string; data: any }> {
    return [...this.diagnosticRingBuffer];
  }

  // Phase 10: Screen Sharing State
  private screenStream: MediaStream | null = null;
  private screenVideoElements = new Set<HTMLVideoElement>();
  private preSharingVideoTrack: MediaStreamTrack | null = null;
  private screenVideoSender: RTCRtpSender | null = null;
  private remoteScreenTrack: MediaStreamTrack | null = null;
  private remoteScreenStream: MediaStream | null = null;
  private displayAudioSender: RTCRtpSender | null = null;
  private isScreenSharing = false;
  private onScreenSharingEndedCallback: (() => void) | null = null;
  private cameraHardwareCapability = 'Detecting...';
  private currentCaptureWidth = 0;
  private currentCaptureHeight = 0;
  private currentCaptureFps = 0;
  private videoQualityMode: VideoQualityMode = 'auto';
  private videoBitrateTargetMbps = 6.0; // 6.0 Mbps optimal smooth HD motion budget
  private peakMotionBitrateMbps = 0;
  private minStaticBitrateMbps = 0;

  // Remote Display Pacing & Freeze Telemetry (Guardrail #4)
  private rvfcHandle: number | null = null;
  private rvfcTargetElement: HTMLVideoElement | null = null;
  private frameTimestamps: number[] = [];
  private frameIntervals: number[] = [];
  private lastPresentationTime = 0;
  private totalPresentedFrames = 0;
  private displayPresentedFps = 0;
  private displayAvgFrameIntervalMs = 0;
  private displayFrameIntervalVarianceMs = 0;
  private displayMaxFrameGapMs = 0;
  private displayFreezeCount = 0;
  private displayMaxFreezeDurationMs = 0;

  // Local Camera Display Pacing Telemetry (Test 1 - Direct Hardware Pacing)
  private localRvfcHandle: number | null = null;
  private localRvfcTargetElement: HTMLVideoElement | null = null;
  private localFrameTimestamps: number[] = [];
  private localFrameIntervals: number[] = [];
  private localLastPresentationTime = 0;
  private localDisplayPresentedFps = 0;
  private localDisplayAvgFrameIntervalMs = 0;
  private localDisplayFrameIntervalVarianceMs = 0;
  private localDisplayMaxFrameGapMs = 0;

  private activeNegotiatedVideoCodec = 'VP8';
  private enableSdpBandwidthPacing = true;
  private videoCodecPreference: VideoCodecPreference = 'auto';
  private latestTelemetry: RealtimeCallTelemetry | null = null;

  // Audio Architecture (Guardrail #1 & #3: Single Output Path & Native Reference)
  private audioPipelineMode: AudioPipelineMode = 'native'; // Default is NATIVE

  private currentCallId: string | null = null;
  private pcId: string | null = null;
  private addTrackInvocationCount = 0;
  private sessionGeneration = 0;

  // Voice Engine Web Audio Nodes (Natural / Focused / Spatial)
  private audioCtx: AudioContext | null = null;
  private mediaStreamSource: MediaStreamAudioSourceNode | null = null;
  private naturalGain: GainNode | null = null;
  private highpassFilter: BiquadFilterNode | null = null;
  private presenceFilter: BiquadFilterNode | null = null;
  private lowpassFilter: BiquadFilterNode | null = null;
  private dynamicsCompressor: DynamicsCompressorNode | null = null;
  private voiceGainNode: GainNode | null = null;
  private focusedGain: GainNode | null = null;
  private spatialGain: GainNode | null = null;
  private spatialPanner: PannerNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private speakingInterval: ReturnType<typeof setInterval> | null = null;
  private isRemoteSpeaking = false;
  private lastSpeechTime = 0;
  private voiceExperience: VoiceExperienceMode = 'natural';
  private voiceEngineActive = false;

  // Real-time quality telemetry
  private statsInterval: ReturnType<typeof setInterval> | null = null;
  private prevPacketsReceived = 0;
  private prevPacketsLost = 0;
  private prevAudioBytesReceived = 0;
  private prevVideoBytesSent = 0;
  private prevVideoBytesReceived = 0;
  private prevVideoPacketsReceived = 0;
  private prevVideoPacketsLost = 0;
  private prevFramesSent = 0;
  private prevFramesEncoded = 0;
  private prevFramesReceived = 0;
  private prevFramesDecoded = 0;
  private prevFramesDropped = 0;
  private prevTimestamp = 0;
  private currentAudioQuality: CallAudioQuality = 'excellent';
  private consecutivePoorStatsCount = 0;
  private consecutiveCongestedStatsCount = 0;
  private consecutiveCleanStatsCount = 0;
  private currentNetworkAdaptationState: 'normal' | 'degraded_bitrate' | 'degraded_resolution' = 'normal';
  private lastAudioLevelFromStats = 0; // Updated by stats loop, used for native-mode speaking detection
  private onQualityChangeCallback: ((quality: CallAudioQuality, metrics: CallQualityMetrics) => void) | null = null;
  private onTelemetryCallback: ((telemetry: RealtimeCallTelemetry) => void) | null = null;
  private onSpeakingChangeCallback: ((speaking: boolean) => void) | null = null;

  private iceDisconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private isRestartingIce = false;

  // Autonomous Frozen-Video Recovery Watchdog state
  private lastRemoteVideoCurrentTime = -1;
  private lastRemoteVideoProgressTimestamp = 0;
  private lastWatchdogRecoveryTimestamp = 0;

  private onIceCandidateCallback: ((candidate: RTCIceCandidateInit) => void) | null = null;
  private onConnectionStateChangeCallback: ((state: RTCPeerConnectionState) => void) | null = null;
  private onIceConnectionStateChangeCallback: ((state: RTCIceConnectionState) => void) | null = null;
  private onRemoteAudioActiveCallback: (() => void) | null = null;
  private onRemoteVideoActiveCallback: (() => void) | null = null;
  private onRemoteVideoTrackCallback: ((stream: MediaStream) => void) | null = null;
  private onIceRestartNeededCallback: ((offer: RTCSessionDescriptionInit) => void) | null = null;

  /**
   * Acquire local microphone audio stream with device echo cancellation & noise suppression
   */
  async acquireLocalMicrophone(): Promise<MediaStream> {
    if (this.localStream) {
      const existingAudio = this.localStream.getAudioTracks()[0];
      if (existingAudio && existingAudio.readyState === 'live') {
        console.log('[WIBBY WEBRTC] Fast-path: reusing existing live local microphone track');
        return this.localStream;
      }
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      const unsupportedErr = new Error('Microphone access is not supported by your browser');
      unsupportedErr.name = 'NotSupportedError';
      throw unsupportedErr;
    }

    try {
      console.log('[WIBBY WEBRTC] Requesting microphone access with constraints:', AUDIO_MEDIA_CONSTRAINTS);
      const stream = await navigator.mediaDevices.getUserMedia(AUDIO_MEDIA_CONSTRAINTS);
      this.localStream = stream;

      const track = stream.getAudioTracks()[0];
      const settings = track?.getSettings ? track.getSettings() : null;

      console.log('[WIBBY WEBRTC] Local microphone stream acquired successfully:', {
        streamId: stream.id,
        streamActive: stream.active,
        trackId: track?.id,
        trackLabel: track?.label,
        trackReadyState: track?.readyState,
        trackEnabled: track?.enabled,
        trackMuted: track?.muted,
        settings: {
          sampleRate: settings?.sampleRate,
          channelCount: settings?.channelCount,
          echoCancellation: settings?.echoCancellation,
          noiseSuppression: settings?.noiseSuppression,
          autoGainControl: settings?.autoGainControl
        }
      });

      return stream;
    } catch (err: any) {
      console.error('[WIBBY WEBRTC] Failed to acquire microphone with primary constraints:', {
        name: err?.name,
        message: err?.message,
        constraint: err?.constraint,
        stack: err?.stack
      });

      // If constraints were too strict for the hardware/browser, attempt standard fallback
      if (err.name === 'OverconstrainedError') {
        try {
          console.log('[WIBBY WEBRTC] Attempting fallback to basic audio constraints: { audio: true }');
          const fallbackStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          this.localStream = fallbackStream;
          console.log('[WIBBY WEBRTC] Local microphone acquired via basic constraints:', {
            streamId: fallbackStream.id,
            streamActive: fallbackStream.active
          });
          return fallbackStream;
        } catch (fallbackErr: any) {
          console.error('[WIBBY WEBRTC] Fallback microphone acquisition also failed:', {
            name: fallbackErr?.name,
            message: fallbackErr?.message,
            stack: fallbackErr?.stack
          });
          throw fallbackErr;
        }
      }

      throw err;
    }
  }

  /**
   * Acquire local media stream for voice or video calls.
   * If callType is 'video', attempts 1080p target and steps down to 720p/540p/480p on OverconstrainedError.
   * If camera access is denied or hardware unavailable, automatically falls back to voice-only.
   */
  async acquireLocalMedia(
    callType: 'voice' | 'video',
    preferredVideoDeviceId?: string
  ): Promise<{ stream: MediaStream; cameraUnavailable: boolean }> {
    this.callType = callType;

    // Fast-path: Reuse existing live stream if tracks are live (Issue 3C - fast call reconnect)
    if (this.localStream && !preferredVideoDeviceId) {
      const audioTrack = this.localStream.getAudioTracks()[0];
      const videoTrack = this.localStream.getVideoTracks()[0];
      const hasLiveAudio = audioTrack && audioTrack.readyState === 'live';
      const hasLiveVideo = videoTrack && videoTrack.readyState === 'live';

      if (callType === 'voice' && hasLiveAudio) {
        console.log('[WIBBY WEBRTC] Fast-path: reusing existing live audio stream for voice call');
        this.isCameraUnavailable = false;
        this.isCameraOff = false;
        return { stream: this.localStream, cameraUnavailable: false };
      }
      if (callType === 'video' && hasLiveAudio && hasLiveVideo) {
        console.log('[WIBBY WEBRTC] Fast-path: reusing existing live audio+video stream for video call');
        this.isCameraUnavailable = false;
        this.isCameraOff = false;
        return { stream: this.localStream, cameraUnavailable: false };
      }
    }

    if (callType === 'voice') {
      const stream = await this.acquireLocalMicrophone();
      this.isCameraUnavailable = false;
      this.isCameraOff = false;
      this.currentCaptureWidth = 0;
      this.currentCaptureHeight = 0;
      this.currentCaptureFps = 0;
      return { stream, cameraUnavailable: false };
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      const unsupportedErr = new Error('Media access is not supported by your browser');
      unsupportedErr.name = 'NotSupportedError';
      throw unsupportedErr;
    }

    // High-Clarity Camera Constraints:
    // Requests ideal 1080p/720p target with 30 FPS ceiling, allowing the browser
    // to negotiate native camera resolution without OverconstrainedError failures.
    const currentFacing = this.currentFacingMode || 'user';
    const constraintsList: MediaTrackConstraints[] = preferredVideoDeviceId
      ? [
          { deviceId: { exact: preferredVideoDeviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1920 }, frameRate: { ideal: 30, max: 30 } },
          { deviceId: { ideal: preferredVideoDeviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1920 }, frameRate: { ideal: 30, max: 30 } },
          { deviceId: { ideal: preferredVideoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        ]
      : PRODUCTION_CAMERA_CONSTRAINTS.map(c => ({
          ...c,
          facingMode: c.facingMode ? { ideal: currentFacing } : undefined
        }));

    let acquiredStream: MediaStream | null = null;
    let cameraUnavailable = false;

    for (let i = 0; i < constraintsList.length; i++) {
      const videoConstraint = constraintsList[i];
      try {
        console.log(`[WIBBY WEBRTC] Attempting camera acquisition step [${i + 1}/${constraintsList.length}]:`, videoConstraint);
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: AUDIO_MEDIA_CONSTRAINTS.audio,
          video: Object.keys(videoConstraint).length > 0 ? videoConstraint : true
        });
        acquiredStream = stream;
        break;
      } catch (err: any) {
        console.warn(`[WIBBY WEBRTC] Camera acquisition step [${i + 1}] failed:`, err?.name, err?.message);
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          // If permission was denied by user, do not keep looping through constraints
          break;
        }
      }
    }

    if (!acquiredStream) {
      console.warn('[WIBBY WEBRTC] Camera unavailable/denied. Falling back to audio-only gracefully.');
      try {
        acquiredStream = await this.acquireLocalMicrophone();
        cameraUnavailable = true;
        this.isCameraUnavailable = true;
        this.isCameraOff = true;
      } catch (audioErr) {
        throw audioErr;
      }
    } else {
      this.isCameraUnavailable = false;
      this.isCameraOff = false;
    }

    this.localStream = acquiredStream;

    // Inspect actual camera capture settings & capabilities
    const vTrack = acquiredStream.getVideoTracks()[0];
    if (vTrack) {
      const settings = vTrack.getSettings ? vTrack.getSettings() : {};
      const caps = vTrack.getCapabilities ? vTrack.getCapabilities() : {};
      this.currentCaptureWidth = settings.width || 0;
      this.currentCaptureHeight = settings.height || 0;
      this.currentCaptureFps = Math.round(settings.frameRate || 0);
      const maxWidth = (caps as any).width?.max || settings.width || 1920;
      const maxHeight = (caps as any).height?.max || settings.height || 1080;
      this.cameraHardwareCapability = maxWidth >= 3840 ? '3840×2160 (4K UHD)' : maxWidth >= 1920 ? '1920×1080 (1080p FHD)' : `${maxWidth}×${maxHeight}`;

      const vTrackLabel = (vTrack.label || '').toLowerCase();
      if (settings.facingMode === 'user' || settings.facingMode === 'environment') {
        this.currentFacingMode = settings.facingMode;
      } else if (vTrackLabel) {
        if (/back|rear|environment|camera2 0|camera 0|outer|main/i.test(vTrackLabel)) {
          this.currentFacingMode = 'environment';
        } else if (/front|user|facing front|camera2 1|camera 1|inner|selfie/i.test(vTrackLabel)) {
          this.currentFacingMode = 'user';
        }
      }

      if (this.onFacingModeChangeCallback) {
        this.onFacingModeChangeCallback(this.currentFacingMode);
      }

      // Do NOT set contentHint = 'motion' on camera video track as it degrades spatial resolution and causes blocky pixelation!
      // Native camera capture preserves pristine sharpness and facial detail without artificial downclocking.

      console.log('[WIBBY WEBRTC] Actual camera capture settings & capabilities:', {
        label: vTrack.label,
        hardwareCapability: this.cameraHardwareCapability,
        actualWidth: this.currentCaptureWidth,
        actualHeight: this.currentCaptureHeight,
        actualFps: this.currentCaptureFps,
        capabilities: {
          maxWidth: (caps as any).width?.max,
          maxHeight: (caps as any).height?.max,
          maxFps: (caps as any).frameRate?.max
        }
      });
    }

    // Attach to all registered local video preview elements
    this.localVideoElements.forEach(el => {
      if (el.srcObject !== acquiredStream) el.srcObject = acquiredStream;
      el.play().catch(() => {});
      this.startLocalDisplayPacingMonitor(el);
    });

    console.log('[WIBBY WEBRTC] Local stream acquired successfully:', {
      streamId: acquiredStream.id,
      audioTracks: acquiredStream.getAudioTracks().length,
      videoTracks: acquiredStream.getVideoTracks().length,
      cameraUnavailable
    });

    return { stream: acquiredStream, cameraUnavailable };
  }

  /**
   * Start requestVideoFrameCallback monitor on local camera preview (Test 1).
   * Verifies whether raw local camera motion is smooth and delivering ~30 FPS at 33.3ms intervals.
   */
  private startLocalDisplayPacingMonitor(el: HTMLVideoElement): void {
    this.stopLocalDisplayPacingMonitor();
    if (!el || typeof (el as any).requestVideoFrameCallback !== 'function') return;

    this.localRvfcTargetElement = el;
    this.localFrameTimestamps = [];
    this.localFrameIntervals = [];
    this.localLastPresentationTime = 0;

    const onLocalFrame = (now: DOMHighResTimeStamp) => {
      if (this.localRvfcTargetElement !== el) return;

      if (this.localLastPresentationTime > 0) {
        const interval = now - this.localLastPresentationTime;
        this.localFrameIntervals.push(interval);
        if (this.localFrameIntervals.length > 30) {
          this.localFrameIntervals.shift();
        }

        if (interval > this.localDisplayMaxFrameGapMs) {
          this.localDisplayMaxFrameGapMs = Number(interval.toFixed(1));
        }

        const sum = this.localFrameIntervals.reduce((a, b) => a + b, 0);
        const avg = sum / this.localFrameIntervals.length;
        this.localDisplayAvgFrameIntervalMs = Number(avg.toFixed(1));

        const sumSquareDiffs = this.localFrameIntervals.reduce((acc, val) => acc + Math.pow(val - avg, 2), 0);
        this.localDisplayFrameIntervalVarianceMs = Number((sumSquareDiffs / this.localFrameIntervals.length).toFixed(2));
      }

      this.localLastPresentationTime = now;
      this.localFrameTimestamps.push(now);
      const oneSecondAgo = now - 1000;
      while (this.localFrameTimestamps.length > 0 && this.localFrameTimestamps[0] < oneSecondAgo) {
        this.localFrameTimestamps.shift();
      }
      this.localDisplayPresentedFps = this.localFrameTimestamps.length;

      this.localRvfcHandle = (el as any).requestVideoFrameCallback(onLocalFrame);
    };

    this.localRvfcHandle = (el as any).requestVideoFrameCallback(onLocalFrame);
  }

  private stopLocalDisplayPacingMonitor(): void {
    if (this.localRvfcHandle !== null && this.localRvfcTargetElement && typeof (this.localRvfcTargetElement as any).cancelVideoFrameCallback === 'function') {
      try {
        (this.localRvfcTargetElement as any).cancelVideoFrameCallback(this.localRvfcHandle);
      } catch {}
    }
    this.localRvfcHandle = null;
    this.localRvfcTargetElement = null;
  }

  /**
   * Bind local video preview HTML element (supports multiple elements e.g. full view + mini PiP)
   */
  bindLocalVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    this.localVideoElements.add(el);
    this.localVideoElement = el;
    el.autoplay = true;
    (el as any).playsInline = true;
    el.muted = true; // Local preview must always be muted to prevent acoustic feedback
    if (this.localStream && this.localStream.getVideoTracks().length > 0) {
      if (el.srcObject !== this.localStream) {
        el.srcObject = this.localStream;
      }
      el.play().catch(() => {});
      this.startLocalDisplayPacingMonitor(el);
    }
  }

  /**
   * Unbind local video preview element
   */
  unbindLocalVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    if (this.localRvfcTargetElement === el) {
      this.stopLocalDisplayPacingMonitor();
    }
    this.localVideoElements.delete(el);
    try {
      el.pause();
      el.srcObject = null;
    } catch {}
    if (this.localVideoElement === el) {
      this.localVideoElement = this.localVideoElements.values().next().value || null;
      if (this.localVideoElement) {
        this.startLocalDisplayPacingMonitor(this.localVideoElement);
      }
    }
  }

  /**
   * Bind dedicated screen share preview HTML element (used by hero presentation frame)
   */
  bindScreenVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    this.screenVideoElements.add(el);
    el.autoplay = true;
    (el as any).playsInline = true;
    el.muted = true;
    const stream = this.screenStream || this.remoteScreenStream || (this.isScreenSharing ? null : this.remoteVideoStream);
    if (stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.play().catch(() => {});
    }
  }

  /**
   * Unbind dedicated screen share preview HTML element
   */
  unbindScreenVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    this.screenVideoElements.delete(el);
    if (el.srcObject) {
      try {
        el.srcObject = null;
      } catch {}
    }
  }

  /**
   * Get active local screen share stream if sharing.
   */
  getScreenStream(): MediaStream | null {
    return this.screenStream;
  }

  /**
   * Get active remote screen share stream if remote partner is sharing with dedicated track.
   */
  getRemoteScreenStream(): MediaStream | null {
    return this.remoteScreenStream;
  }

  /**
   * Get active remote screen share track if remote partner is sharing.
   */
  getRemoteScreenTrack(): MediaStreamTrack | null {
    return this.remoteScreenTrack;
  }

  /**
   * Get active remote video stream (remote camera or received screen share).
   */
  getRemoteVideoStream(): MediaStream | null {
    return this.remoteVideoStream;
  }

  /**
   * Get active local media stream (camera + mic).
   */
  getLocalStream(): MediaStream | null {
    return this.localStream;
  }

  /**
   * Diagnostic inspector for active screen sharing verification
   */
  getScreenShareDiagnostics() {
    const screenTrack = this.screenStream?.getVideoTracks()[0];
    const localTrack = this.localStream?.getVideoTracks()[0];
    const remoteTrack = this.remoteVideoStream?.getVideoTracks()[0];
    const videoSender =
      this.peerConnection?.getSenders().find(s => s.track?.kind === 'video' || (s as any).kind === 'video') ||
      this.peerConnection?.getTransceivers().find(t => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video' || (t as any).kind === 'video')?.sender;
    const videoReceiver = this.peerConnection?.getReceivers().find(r => r.track?.kind === 'video');

    return {
      isScreenSharing: this.isScreenSharing,
      screenStreamId: this.screenStream?.id ?? null,
      screenTrackKind: screenTrack?.kind ?? null,
      screenTrackReadyState: screenTrack?.readyState ?? null,
      screenTrackLabel: screenTrack?.label ?? null,
      localCameraTrackLabel: localTrack?.label ?? null,
      remoteCameraTrackLabel: remoteTrack?.label ?? null,
      senderTrackKind: videoSender?.track?.kind ?? null,
      senderTrackLabel: videoSender?.track?.label ?? null,
      receiverTrackKind: videoReceiver?.track?.kind ?? null,
      receiverTrackLabel: videoReceiver?.track?.label ?? null,
    };
  }

  /**
   * Start requestVideoFrameCallback display pacing monitor on remote video element (Guardrail #4).
   * Measures real frame presentation timing, actual presented FPS, interval variance, and freezes.
   */
  private startDisplayPacingMonitor(el: HTMLVideoElement): void {
    this.stopDisplayPacingMonitor();
    if (!el || typeof (el as any).requestVideoFrameCallback !== 'function') {
      console.log('[WIBBY WEBRTC PACING] requestVideoFrameCallback not supported by browser; display pacing fallback enabled');
      return;
    }

    this.rvfcTargetElement = el;
    this.frameTimestamps = [];
    this.frameIntervals = [];
    this.lastPresentationTime = 0;
    this.totalPresentedFrames = 0;

    const onFrame = (now: DOMHighResTimeStamp, _metadata: any) => {
      if (this.rvfcTargetElement !== el) return;

      this.totalPresentedFrames++;
      if (this.lastPresentationTime > 0) {
        const interval = now - this.lastPresentationTime;
        this.frameIntervals.push(interval);
        if (this.frameIntervals.length > 30) {
          this.frameIntervals.shift();
        }

        // Freeze detection: frame gap > 250ms indicates a visible freeze
        if (interval > 250) {
          this.displayFreezeCount++;
          if (interval > this.displayMaxFreezeDurationMs) {
            this.displayMaxFreezeDurationMs = Number(interval.toFixed(1));
          }
        }
        if (interval > this.displayMaxFrameGapMs) {
          this.displayMaxFrameGapMs = Number(interval.toFixed(1));
        }

        // Calculate rolling average interval and variance over last 30 frames
        const sum = this.frameIntervals.reduce((a, b) => a + b, 0);
        const avg = sum / this.frameIntervals.length;
        this.displayAvgFrameIntervalMs = Number(avg.toFixed(1));

        const sumSquareDiffs = this.frameIntervals.reduce((acc, val) => acc + Math.pow(val - avg, 2), 0);
        this.displayFrameIntervalVarianceMs = Number((sumSquareDiffs / this.frameIntervals.length).toFixed(2));
      }

      this.lastPresentationTime = now;
      this.frameTimestamps.push(now);
      // Keep only timestamps within the last 1000ms to calculate instant presented FPS
      const oneSecondAgo = now - 1000;
      while (this.frameTimestamps.length > 0 && this.frameTimestamps[0] < oneSecondAgo) {
        this.frameTimestamps.shift();
      }
      this.displayPresentedFps = this.frameTimestamps.length;

      // Schedule next callback
      this.rvfcHandle = (el as any).requestVideoFrameCallback(onFrame);
    };

    this.rvfcHandle = (el as any).requestVideoFrameCallback(onFrame);
  }

  private stopDisplayPacingMonitor(): void {
    if (this.rvfcHandle !== null && this.rvfcTargetElement && typeof (this.rvfcTargetElement as any).cancelVideoFrameCallback === 'function') {
      try {
        (this.rvfcTargetElement as any).cancelVideoFrameCallback(this.rvfcHandle);
      } catch {}
    }
    this.rvfcHandle = null;
    this.rvfcTargetElement = null;
  }

  /**
   * Bind remote video HTML element (supports multiple elements e.g. full view + floating mini video)
   */
  bindRemoteVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    this.remoteVideoElements.add(el);
    this.remoteVideoElement = el;
    el.autoplay = true;
    (el as any).playsInline = true;
    // HARD RULE: Always muted to guarantee single audio output path!
    el.muted = true;

    // Auto-resume if browser tries to pause in background/docked state
    el.onpause = () => {
      if (this.remoteVideoStream && this.remoteVideoElements.has(el)) {
        el.play().catch(() => {});
      }
    };

    if (this.remoteVideoStream) {
      if (el.srcObject !== this.remoteVideoStream) {
        el.srcObject = this.remoteVideoStream;
      }
      el.play().catch(() => {});
      this.startDisplayPacingMonitor(el);
    }
  }

  unbindRemoteVideoElement(el: HTMLVideoElement | null): void {
    if (!el) return;
    if (this.rvfcTargetElement === el) {
      this.stopDisplayPacingMonitor();
    }
    this.remoteVideoElements.delete(el);
    try {
      el.pause();
      el.onpause = null;
      el.srcObject = null;
    } catch {}
    if (this.remoteVideoElement === el) {
      this.remoteVideoElement = this.remoteVideoElements.values().next().value || null;
      if (this.remoteVideoElement) {
        this.startDisplayPacingMonitor(this.remoteVideoElement);
      }
    }
  }

  /**
   * Comprehensive recovery for video playback on minimize/maximize, visibility changes, or decoder stalls.
   * Checks every local and remote video element. If paused or readyState indicates stalled frames,
   * kicks the video element, re-verifies srcObject, and calls play().
   */
  recoverVideoPlayback(): void {
    console.log('[WIBBY WEBRTC] Comprehensive video recovery triggered (wake up paused elements)');
    this.remoteVideoElements.forEach(el => {
      try {
        if (this.remoteVideoStream && el.srcObject !== this.remoteVideoStream) {
          el.srcObject = this.remoteVideoStream;
        }
        el.muted = true;
        el.autoplay = true;
        (el as any).playsInline = true;
        el.play().catch(err => console.warn('[WIBBY WEBRTC] Recover remote video play error:', err));
      } catch (e) {}
    });
    this.localVideoElements.forEach(el => {
      try {
        if (this.localStream && el.srcObject !== this.localStream) {
          el.srcObject = this.localStream;
        }
        el.muted = true;
        el.autoplay = true;
        (el as any).playsInline = true;
        el.play().catch(err => console.warn('[WIBBY WEBRTC] Recover local video play error:', err));
      } catch (e) {}
    });
    const activeScreenStream = this.screenStream || this.remoteScreenStream;
    if (activeScreenStream) {
      this.screenVideoElements.forEach(el => {
        try {
          if (el.srcObject !== activeScreenStream) {
            el.srcObject = activeScreenStream;
          }
          el.muted = true;
          el.autoplay = true;
          (el as any).playsInline = true;
          el.play().catch(err => console.warn('[WIBBY WEBRTC] Recover screen video play error:', err));
        } catch (e) {}
      });
    }
  }

  /**
   * Generate an IDR Keyframe on the video sender upon remote partner request
   * (e.g. when remote partner expands from minimized state)
   */
  sendKeyframe(): void {
    if (!this.peerConnection) return;
    try {
      const senders = this.peerConnection.getSenders();
      const videoSender = senders.find((s: RTCRtpSender) => s.track?.kind === 'video');
      if (videoSender && typeof (videoSender as any).generateKeyFrame === 'function') {
        (videoSender as any).generateKeyFrame();
        console.log('[WIBBY WEBRTC] Keyframe generated on video sender');
      }
    } catch (e) {
      console.warn('[WIBBY WEBRTC] Failed to generate keyframe:', e);
    }
  }

  /**
   * Imperatively trigger playback on all bound video elements.
   * Required to fix black/frozen video in Safari when removing 'display: none' (hidden class).
   */
  triggerVideoPlayback(): void {
    this.recoverVideoPlayback();
  }

  /**
   * Toggle local camera track (mute/unmute video without renegotiation)
   */
  setCameraEnabled(enabled: boolean): boolean {
    if (!this.localStream) return false;
    const videoTracks = this.localStream.getVideoTracks();
    if (videoTracks.length === 0) return false;

    videoTracks.forEach(track => {
      track.enabled = enabled;
      console.log(`[WIBBY WEBRTC] Local video track ${track.label} enabled=${track.enabled}`);
    });
    this.isCameraOff = !enabled;
    return enabled;
  }

  getIsCameraOff(): boolean {
    return this.isCameraOff;
  }

  getIsCameraUnavailable(): boolean {
    return this.isCameraUnavailable;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * Enumerate available video input cameras
   */
  async getAvailableCameras(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(d => d.kind === 'videoinput');
    } catch (e) {
      console.warn('[WIBBY WEBRTC] Failed to enumerate video cameras:', e);
      return [];
    }
  }

  private currentFacingMode: 'user' | 'environment' = 'user';
  private onFacingModeChangeCallback: ((facingMode: 'user' | 'environment') => void) | null = null;

  /** Register listener for camera facingMode changes (user <-> environment) */
  setOnFacingModeChangeCallback(cb: ((facingMode: 'user' | 'environment') => void) | null): void {
    this.onFacingModeChangeCallback = cb;
  }

  /**
   * Switch active camera device in-place via RTCRtpSender.replaceTrack()
   * Supports:
   * - Mobile front/rear toggle (facingMode: 'user' <-> 'environment')
   * - Unlocks camera hardware lock on Android/iOS by stopping previous track first
   * - Desktop multi-camera selection (external webcams, capture cards)
   * - Graceful fallbacks preventing OverconstrainedError
   */
  async switchCamera(deviceId?: string): Promise<boolean> {
    if (!this.localStream) return false;

    // Inspect active track before stopping so we can query devices and determine orientation
    const currentVideoTrack = this.localStream.getVideoTracks()[0];
    const currentSettings = currentVideoTrack?.getSettings ? currentVideoTrack.getSettings() : {};
    const currentTrackDeviceId = currentSettings.deviceId;
    const currentLabel = (currentVideoTrack?.label || '').toLowerCase();

    // Determine current facing mode accurately
    let detectedCurrentFacing = this.currentFacingMode;
    if (currentSettings.facingMode === 'user' || currentSettings.facingMode === 'environment') {
      detectedCurrentFacing = currentSettings.facingMode;
    } else if (currentLabel) {
      if (/back|rear|environment|camera2 0|camera 0|outer|main/i.test(currentLabel)) {
        detectedCurrentFacing = 'environment';
      } else if (/front|user|facing front|camera2 1|camera 1|inner|selfie/i.test(currentLabel)) {
        detectedCurrentFacing = 'user';
      }
    }
    this.currentFacingMode = detectedCurrentFacing;

    const previousFacing = this.currentFacingMode;
    const nextFacing: 'user' | 'environment' = previousFacing === 'user' ? 'environment' : 'user';
    console.log(`[WIBBY WEBRTC] Switching camera. deviceId: ${deviceId || 'none (mobile toggle)'}, current: ${previousFacing}, target facing: ${nextFacing}`);

    // Enumerate video devices BEFORE stopping old track so labels are retained by the browser
    const isExplicitDeviceId = Boolean(deviceId && deviceId !== 'toggle-facing');
    let targetDeviceId = isExplicitDeviceId ? deviceId : undefined;
    let videoDevs: MediaDeviceInfo[] = [];
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const allDevs = await navigator.mediaDevices.enumerateDevices();
        videoDevs = allDevs.filter(d => d.kind === 'videoinput');
        console.log(`[WIBBY WEBRTC] Available video devices before stop (${videoDevs.length}):`, videoDevs.map(d => ({ id: d.deviceId, label: d.label })));
      }
    } catch (enumErr) {
      console.warn('[WIBBY WEBRTC] Pre-switch camera enumeration error:', enumErr);
    }

    // Only attempt label matching if an explicit deviceId was NOT supplied
    if (!targetDeviceId && videoDevs.length > 0) {
      const matchKeywords = nextFacing === 'environment'
        ? ['back', 'rear', 'environment', 'camera2 0', 'camera 0', 'outer', 'main']
        : ['front', 'user', 'facing front', 'camera2 1', 'camera 1', 'inner', 'selfie'];

      const matched = videoDevs.find(d => {
        const label = (d.label || '').toLowerCase();
        return matchKeywords.some(kw => label.includes(kw));
      });

      if (matched && matched.deviceId) {
        targetDeviceId = matched.deviceId;
        console.log(`[WIBBY WEBRTC] Found candidate target device by label match: ${matched.label} (${targetDeviceId})`);
      } else if (currentTrackDeviceId && videoDevs.length === 2) {
        // Dual-camera setup: other device is alternative
        const otherDev = videoDevs.find(d => d.deviceId && d.deviceId !== currentTrackDeviceId);
        if (otherDev && otherDev.deviceId) {
          targetDeviceId = otherDev.deviceId;
          console.log(`[WIBBY WEBRTC] Candidate other device in 2-camera setup: ${otherDev.label || otherDev.deviceId}`);
        }
      }
    }

    try {
      // CRITICAL: Stop previous video tracks so mobile OS (Android/iOS) releases exclusive camera sensor lock
      const oldVideoTracks = this.localStream.getVideoTracks();
      oldVideoTracks.forEach(t => {
        try {
          t.stop();
          this.localStream?.removeTrack(t);
        } catch {}
      });

      let newStream: MediaStream | null = null;
      let targetFacing: 'user' | 'environment' = nextFacing;

      const candidateConstraints: MediaTrackConstraints[] = [];

      // 1. If explicit verified deviceId was passed, prioritize it first (always maintaining 720p/1080p target)
      if (isExplicitDeviceId && targetDeviceId) {
        candidateConstraints.push(
          { deviceId: { exact: targetDeviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } },
          { deviceId: { ideal: targetDeviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } },
          { deviceId: targetDeviceId, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        );
      }

      // 2. High-clarity facing mode ladder (ALWAYS specifies ideal 720p/1080p to prevent 640x480 SD drop):
      candidateConstraints.push(
        { facingMode: { exact: nextFacing }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } },
        { facingMode: { ideal: nextFacing }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } },
        { facingMode: { ideal: nextFacing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
      );

      // 3. Fallback for desktop / environments without native facingMode support: try enumerated deviceId
      if (!isExplicitDeviceId && targetDeviceId) {
        candidateConstraints.push(
          { deviceId: { exact: targetDeviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } },
          { deviceId: { exact: targetDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
          { deviceId: targetDeviceId, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
        );
      }

      for (const constraint of candidateConstraints) {
        try {
          newStream = await navigator.mediaDevices.getUserMedia({ video: constraint });
          if (newStream && newStream.getVideoTracks().length > 0) {
            console.log('[WIBBY WEBRTC] Camera acquired successfully using constraint:', constraint);
            break;
          }
        } catch {
          // Continue to next constraint attempt
        }
      }

      // Verification check: did the browser satisfy the requested facingMode, or did it return the wrong camera?
      let newVideoTrack = newStream?.getVideoTracks()[0];
      if (newVideoTrack) {
        const trackSettings = newVideoTrack.getSettings ? newVideoTrack.getSettings() : {};
        const newTrackLabel = (newVideoTrack.label || '').toLowerCase();
        const isActuallyFront = /front|user|facing front|camera2 1|camera 1|inner|selfie/i.test(newTrackLabel) || trackSettings.facingMode === 'user';
        const isActuallyRear = /back|rear|environment|camera2 0|camera 0|outer|main/i.test(newTrackLabel) || trackSettings.facingMode === 'environment';

        // If we requested rear (environment) but got front camera:
        if (nextFacing === 'environment' && isActuallyFront && !isActuallyRear) {
          console.warn('[WIBBY WEBRTC] Browser gave front camera despite requesting rear. Attempting deviceId discovery with active permission.');
          try {
            const freshDevs = await navigator.mediaDevices.enumerateDevices();
            const freshVideoDevs = freshDevs.filter(d => d.kind === 'videoinput');
            const rearDev = freshVideoDevs.find(d => {
              const l = (d.label || '').toLowerCase();
              return /back|rear|environment|camera2 0|camera 0|outer|main/i.test(l) || (freshVideoDevs.length === 2 && d.deviceId !== trackSettings.deviceId);
            });
            if (rearDev && rearDev.deviceId && rearDev.deviceId !== trackSettings.deviceId) {
              newVideoTrack.stop();
              const directStream = await navigator.mediaDevices.getUserMedia({
                video: { deviceId: { exact: rearDev.deviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } }
              });
              if (directStream && directStream.getVideoTracks().length > 0) {
                newStream = directStream;
                newVideoTrack = directStream.getVideoTracks()[0];
              }
            }
          } catch (forceRearErr) {
            console.warn('[WIBBY WEBRTC] Direct rear device fallback failed:', forceRearErr);
          }
        } else if (nextFacing === 'user' && isActuallyRear && !isActuallyFront) {
          console.warn('[WIBBY WEBRTC] Browser gave rear camera despite requesting front. Attempting front deviceId discovery.');
          try {
            const freshDevs = await navigator.mediaDevices.enumerateDevices();
            const freshVideoDevs = freshDevs.filter(d => d.kind === 'videoinput');
            const frontDev = freshVideoDevs.find(d => {
              const l = (d.label || '').toLowerCase();
              return /front|user|selfie|camera2 1|camera 1/i.test(l) || (freshVideoDevs.length === 2 && d.deviceId !== trackSettings.deviceId);
            });
            if (frontDev && frontDev.deviceId && frontDev.deviceId !== trackSettings.deviceId) {
              newVideoTrack.stop();
              const directStream = await navigator.mediaDevices.getUserMedia({
                video: { deviceId: { exact: frontDev.deviceId }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } }
              });
              if (directStream && directStream.getVideoTracks().length > 0) {
                newStream = directStream;
                newVideoTrack = directStream.getVideoTracks()[0];
              }
            }
          } catch (forceFrontErr) {
            console.warn('[WIBBY WEBRTC] Direct front device fallback failed:', forceFrontErr);
          }
        }
      }

      if (!newVideoTrack) {
        throw new Error('No video track available in newly acquired camera stream');
      }

      // Inspect final track settings to determine true hardware facingMode
      const finalSettings = newVideoTrack.getSettings ? newVideoTrack.getSettings() : {};
      const finalLabel = (newVideoTrack.label || '').toLowerCase();

      if (finalSettings.facingMode === 'user' || finalSettings.facingMode === 'environment') {
        targetFacing = finalSettings.facingMode;
      } else if (/back|rear|environment|camera2 0|camera 0|outer|main/i.test(finalLabel)) {
        targetFacing = 'environment';
      } else if (/front|user|facing front|camera2 1|camera 1|inner|selfie/i.test(finalLabel)) {
        targetFacing = 'user';
      } else {
        targetFacing = nextFacing;
      }

      // Guard: Do NOT falsely update UI state if actual requested camera was not obtained
      if (nextFacing === 'environment' && targetFacing === 'user') {
        console.warn('[WIBBY WEBRTC] Camera switch failed to acquire rear camera (hardware returned user/front)');
        this.currentFacingMode = 'user';
        this.localStream.addTrack(newVideoTrack);
        if (this.peerConnection) {
          const transceivers = this.peerConnection.getTransceivers();
          const videoTransceiver = transceivers.find(
            t => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video' || (t as any).kind === 'video'
          );
          const videoSender = videoTransceiver?.sender || this.peerConnection.getSenders().find(s => s.track?.kind === 'video' || (s as any).kind === 'video');
          if (videoSender) {
            await videoSender.replaceTrack(newVideoTrack);
          }
        }
        this.localVideoElements.forEach(el => {
          try {
            el.muted = true;
            el.autoplay = true;
            (el as any).playsInline = true;
            el.srcObject = null;
            el.srcObject = this.localStream;
            el.play().catch(() => {});
          } catch {}
        });
        return false;
      }

      this.currentFacingMode = targetFacing;
      this.currentCaptureWidth = finalSettings.width || 0;
      this.currentCaptureHeight = finalSettings.height || 0;
      this.currentCaptureFps = Math.round(finalSettings.frameRate || 0);

      console.log(`[WIBBY WEBRTC] Camera switch succeeded. Active facingMode: ${this.currentFacingMode}, label: "${newVideoTrack.label}", capture: ${this.currentCaptureWidth}x${this.currentCaptureHeight}`);

      // Add new track to local stream
      this.localStream.addTrack(newVideoTrack);

    // Replace track on RTCPeerConnection sender
    if (this.peerConnection) {
      const transceivers = this.peerConnection.getTransceivers();
      const videoTransceiver = transceivers.find(
        t => t.sender?.track?.kind === 'video' || t.receiver?.track?.kind === 'video' || (t as any).kind === 'video'
      );
      const videoSender = videoTransceiver?.sender || this.peerConnection.getSenders().find(s => s.track?.kind === 'video' || (s as any).kind === 'video');
      if (videoSender) {
        await videoSender.replaceTrack(newVideoTrack);
        console.log('[WIBBY WEBRTC] RTCRtpSender.replaceTrack succeeded with new camera track');
      }
      // Re-apply 1080p sender parameters to preserve crisp resolution
      await this.applyVideoSenderParameters();
    }

    // Re-bind to all local video preview elements — force reload by clearing srcObject first
    this.localVideoElements.forEach(el => {
      try {
        el.muted = true;
        el.autoplay = true;
        (el as any).playsInline = true;
        el.srcObject = null;
        el.srcObject = this.localStream;
        el.play().catch(() => {});
      } catch {}
    });

    // Notify callback
    if (this.onFacingModeChangeCallback) {
      this.onFacingModeChangeCallback(this.currentFacingMode);
    }

    return true;
  } catch (err) {
    console.error('[WIBBY WEBRTC] Failed to switch camera device, attempting recovery:', err);
    // Recovery: re-acquire previous camera stream so user is never left without video
    try {
      const recoveryStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: previousFacing }, width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } }
      });
      const recoveryTrack = recoveryStream.getVideoTracks()[0];
      if (recoveryTrack && this.localStream) {
        this.localStream.addTrack(recoveryTrack);
        this.currentFacingMode = previousFacing;
        if (this.peerConnection) {
          const sender = this.peerConnection.getSenders().find(s => s.track?.kind === 'video');
          if (sender) await sender.replaceTrack(recoveryTrack);
        }
        this.localVideoElements.forEach(el => {
          el.srcObject = null;
          el.srcObject = this.localStream;
          el.play().catch(() => {});
        });
        if (this.onFacingModeChangeCallback) {
          this.onFacingModeChangeCallback(this.currentFacingMode);
        }
      }
    } catch (recoveryErr) {
      console.error('[WIBBY WEBRTC] Camera recovery failed:', recoveryErr);
    }
    return false;
  }
}

  /** Returns the current facing mode of the active camera */
  getFacingMode(): 'user' | 'environment' {
    return this.currentFacingMode;
  }

  /** Returns the active remote display audio track from screen share if any */
  getRemoteDisplayAudioTrack(): MediaStreamTrack | null {
    return this.remoteDisplayAudioTrack;
  }

  /**
   * Toggle front/rear camera using facingMode constraint.
   * Works on any device — on mobile it physically switches cameras,
   * on desktop it gracefully falls back to whatever camera is available.
   */
  async flipCamera(): Promise<boolean> {
    return this.switchCamera(undefined); // undefined triggers facingMode toggle path
  }

  /**
   * Capture instant photo/snapshot from active call video
   */
  async captureSnapshot(): Promise<Blob | null> {
    const videoEl = this.remoteVideoElement || this.localVideoElement;
    if (!videoEl || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      return null;
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      return new Promise<Blob | null>(resolve => {
        canvas.toBlob(blob => resolve(blob), 'image/jpeg', 0.92);
      });
    } catch (err) {
      console.error('[WIBBY WEBRTC] Snapshot capture failed:', err);
      return null;
    }
  }

  /**
   * Pre-warm and unlock dedicated remote audio element and Web Audio AudioContext during user gesture
   */
  unlockRemoteAudio(): void {
    try {
      if (!this.remoteAudioElement) {
        const audio = document.createElement('audio');
        audio.autoplay = true;
        (audio as any).playsInline = true;
        audio.style.display = 'none';
        document.body.appendChild(audio);
        this.remoteAudioElement = audio;

        audio.addEventListener('playing', () => {
          console.log('[WIBBY WEBRTC AUDIO] Remote audio element playing successfully');
          if (this.onRemoteAudioActiveCallback) {
            this.onRemoteAudioActiveCallback();
          }
        });
        audio.addEventListener('waiting', () => {
          console.warn('[WIBBY WEBRTC AUDIO] Remote audio element waiting for data (buffering)...');
        });
        audio.addEventListener('stalled', () => {
          console.warn('[WIBBY WEBRTC AUDIO] Remote audio element playback stalled');
        });
        audio.addEventListener('error', (e) => {
          console.error('[WIBBY WEBRTC AUDIO] Remote audio element error:', e);
        });
      }

      if (!this.remoteDisplayAudioElement) {
        const displayAudio = document.createElement('audio');
        displayAudio.autoplay = true;
        (displayAudio as any).playsInline = true;
        displayAudio.style.display = 'none';
        document.body.appendChild(displayAudio);
        this.remoteDisplayAudioElement = displayAudio;
      }

      // Warm up audio element during user interaction
      if (this.remoteAudioElement.paused && !this.remoteAudioElement.srcObject) {
        this.remoteAudioElement.play().catch(() => {});
      }

      // Pre-warm Web Audio AudioContext during user gesture
      try {
        if (!this.audioCtx || this.audioCtx.state === 'closed') {
          const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
          if (AudioCtxClass) {
            this.audioCtx = new AudioCtxClass();
          }
        }
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
      } catch (ctxErr) {
        console.warn('[WIBBY VOICE ENGINE] Pre-warming AudioContext error:', ctxErr);
      }
    } catch (err) {
      console.warn('[WIBBY WEBRTC] Error warming up remote audio resources:', err);
    }
  }

  /**
   * Initialize RTCPeerConnection instance with centralized RTC_CONFIG
   */
  initPeerConnection(
    callId: string,
    localStream: MediaStream | null,
    onIceCandidate: (candidate: RTCIceCandidateInit) => void,
    onConnectionStateChange: (state: RTCPeerConnectionState) => void,
    onIceConnectionStateChange: (state: RTCIceConnectionState) => void,
    onRemoteAudioActive?: () => void,
    onIceRestartNeeded?: (offer: RTCSessionDescriptionInit) => void,
    onQualityChange?: (quality: CallAudioQuality, metrics: CallQualityMetrics) => void,
    initialVoiceExperience?: VoiceExperienceMode,
    onSpeakingChange?: (speaking: boolean) => void,
    callType: 'voice' | 'video' = 'voice',
    sessionId?: string,
    onRemoteVideoActive?: () => void,
    onRemoteVideoTrack?: (stream: MediaStream) => void
  ): RTCPeerConnection {
    this.cleanupPeerConnection();

    this.currentCallId = callId;
    this.callType = callType;
    this.sessionId = sessionId || null;
    this.sessionGeneration++;
    const currentGen = this.sessionGeneration;
    this.pcId = `pc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    this.addTrackInvocationCount = 0;
    this.isRestartingIce = false;

    this.onIceCandidateCallback = onIceCandidate;
    this.onConnectionStateChangeCallback = onConnectionStateChange;
    this.onIceConnectionStateChangeCallback = onIceConnectionStateChange;
    this.onRemoteAudioActiveCallback = onRemoteAudioActive || null;
    this.onRemoteVideoActiveCallback = onRemoteVideoActive || null;
    this.onRemoteVideoTrackCallback = onRemoteVideoTrack || null;
    this.onIceRestartNeededCallback = onIceRestartNeeded || null;
    this.onQualityChangeCallback = onQualityChange || null;
    this.onSpeakingChangeCallback = onSpeakingChange || null;
    this.currentAudioQuality = 'excellent';
    if (initialVoiceExperience) {
      this.voiceExperience = initialVoiceExperience;
    }
    this.pendingIceCandidates = [];
    this.remoteDescriptionSet = false;

    console.log(`[WIBBY WEBRTC] Creating RTCPeerConnection [id=${this.pcId}, callId=${callId}, callType=${callType}, gen=${currentGen}]`);
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.peerConnection = pc;

    // ICE Candidate Generation
    pc.onicecandidate = (event) => {
      if (this.sessionGeneration !== currentGen) return;
      if (event.candidate && this.onIceCandidateCallback) {
        this.onIceCandidateCallback(event.candidate.toJSON());
      }
    };

    // Connection State Changes
    pc.onconnectionstatechange = () => {
      if (this.sessionGeneration !== currentGen) return;
      console.log(`[WIBBY WEBRTC][${this.pcId}] Connection state changed:`, pc.connectionState);

      if (pc.connectionState === 'connected') {
        this.startStatsMonitoring();
        this.logPipelineDiagnostics('connectionstate:connected');
        this.applyVideoSenderParameters().catch(() => {});
        this.applyAudioSenderParameters().catch(() => {});
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.stopStatsMonitoring();
      }

      if (this.onConnectionStateChangeCallback) {
        this.onConnectionStateChangeCallback(pc.connectionState);
      }
    };

    // ICE Connection State Changes with RFC graceful recovery
    pc.oniceconnectionstatechange = () => {
      if (this.sessionGeneration !== currentGen) return;
      console.log(`[WIBBY WEBRTC][${this.pcId}] ICE connection state changed:`, pc.iceConnectionState);

      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        if (this.iceDisconnectTimeout) {
          clearTimeout(this.iceDisconnectTimeout);
          this.iceDisconnectTimeout = null;
          console.log(`[WIBBY WEBRTC][${this.pcId}] ICE connection recovered before timeout`);
        }
      } else if (pc.iceConnectionState === 'disconnected') {
        console.warn(`[WIBBY WEBRTC][${this.pcId}] ICE temporarily disconnected; starting 10s recovery window`);
        if (!this.iceDisconnectTimeout) {
          this.iceDisconnectTimeout = setTimeout(() => {
            if (this.sessionGeneration !== currentGen) return;
            if (pc.iceConnectionState === 'disconnected') {
              console.error(`[WIBBY WEBRTC][${this.pcId}] ICE recovery window expired without reconnecting`);
              this.attemptIceRestart();
            }
          }, 10000);
        }
      } else if (pc.iceConnectionState === 'failed') {
        if (this.iceDisconnectTimeout) {
          clearTimeout(this.iceDisconnectTimeout);
          this.iceDisconnectTimeout = null;
        }
        this.attemptIceRestart();
      }

      if (this.onIceConnectionStateChangeCallback) {
        this.onIceConnectionStateChangeCallback(pc.iceConnectionState);
      }
    };

    // Handle incoming remote audio and video tracks
    pc.ontrack = (event) => {
      if (this.sessionGeneration !== currentGen) return;
      console.log(`[WIBBY WEBRTC][${this.pcId}] ontrack event received:`, {
        kind: event.track.kind,
        id: event.track.id,
        readyState: event.track.readyState,
        enabled: event.track.enabled,
        muted: event.track.muted,
        streamCount: event.streams.length
      });

      if (event.track.kind === 'audio') {
        // If an active primary remote audio track is already playing in remoteAudioElement,
        // this incoming track is a secondary audio stream (display audio from screen share!)
        if (this.remoteAudioTrack && this.remoteAudioTrack.id !== event.track.id && this.remoteAudioTrack.readyState === 'live') {
          console.log('[WIBBY WEBRTC] Secondary display audio track from screen share received:', event.track.id);
          this.remoteDisplayAudioTrack = event.track;
          const displayAudioStream = new MediaStream([event.track]);
          this.attachRemoteDisplayAudio(displayAudioStream);
          event.track.onended = () => {
            console.log('[WIBBY WEBRTC] Display audio track ended');
            this.remoteDisplayAudioTrack = null;
            if (this.remoteDisplayAudioElement) {
              this.remoteDisplayAudioElement.srcObject = null;
            }
          };
        } else {
          this.remoteAudioTrack = event.track;
          const audioOnlyStream = new MediaStream([event.track]);
          this.remoteStream = audioOnlyStream;
          this.attachRemoteAudio(audioOnlyStream);
        }
      } else if (event.track.kind === 'video') {
        // Distinguish between primary remote camera video track and secondary remote screen share track
        if (this.remoteVideoTrack && this.remoteVideoTrack.readyState === 'live' && this.remoteVideoTrack.id !== event.track.id) {
          console.log('[WIBBY WEBRTC] Secondary remote screen video track received:', event.track.id);
          this.remoteScreenTrack = event.track;
          const screenVideoOnlyStream = new MediaStream([event.track]);
          this.remoteScreenStream = screenVideoOnlyStream;

          event.track.onunmute = () => {
            console.log('[WIBBY WEBRTC] Remote screen video track unmuted — triggering playback on screen video elements');
            this.screenVideoElements.forEach(el => {
              el.muted = true;
              el.autoplay = true;
              (el as any).playsInline = true;
              if (el.srcObject !== screenVideoOnlyStream) {
                el.srcObject = screenVideoOnlyStream;
              }
              el.play().catch(err => console.warn('[WIBBY WEBRTC] Remote screen video play on unmute error:', err));
            });
          };

          event.track.onended = () => {
            console.log('[WIBBY WEBRTC] Remote screen video track ended');
            this.remoteScreenTrack = null;
            this.remoteScreenStream = null;
            this.screenVideoElements.forEach(el => {
              if (el.srcObject === screenVideoOnlyStream) {
                el.srcObject = null;
              }
            });
            // Restore camera stream to all registered video elements after React
            // re-mounts the normal stacked layout.
            setTimeout(() => { this.recoverVideoPlayback(); }, 150);
            setTimeout(() => { this.recoverVideoPlayback(); }, 500);
          };

          this.screenVideoElements.forEach(el => {
            el.muted = true;
            el.autoplay = true;
            (el as any).playsInline = true;
            if (el.srcObject !== screenVideoOnlyStream) {
              el.srcObject = screenVideoOnlyStream;
            }
            el.play().catch(err => console.warn('[WIBBY WEBRTC] Remote screen video play on attach error:', err));
          });
        } else {
          // Primary Camera Video Track
          this.remoteVideoTrack = event.track;
          const videoOnlyStream = new MediaStream([event.track]);
          this.remoteVideoStream = videoOnlyStream;

          // When the first RTP packet arrives and track un-mutes, ensure play() is triggered (Req 25, 26)
          event.track.onunmute = () => {
            console.log('[WIBBY WEBRTC] Remote video track unmuted — triggering playback on all remote video elements');
            this.remoteVideoElements.forEach(el => {
              el.muted = true;
              el.autoplay = true;
              (el as any).playsInline = true;
              if (el.srcObject !== videoOnlyStream) {
                el.srcObject = videoOnlyStream;
              }
              el.play().catch(err => console.warn('[WIBBY WEBRTC] Remote video play on unmute error:', err));
            });
          };

          this.remoteVideoElements.forEach(el => {
            // Imperatively enforce muting before setting srcObject
            el.muted = true;
            el.autoplay = true;
            (el as any).playsInline = true;
            if (el.srcObject !== videoOnlyStream) el.srcObject = videoOnlyStream;
            el.play().catch(err => console.warn('[WIBBY WEBRTC] Remote video play on attach error:', err));
            this.startDisplayPacingMonitor(el);
          });
          if (this.onRemoteVideoActiveCallback) {
            this.onRemoteVideoActiveCallback();
          }
          if (this.onRemoteVideoTrackCallback) {
            this.onRemoteVideoTrackCallback(videoOnlyStream);
          }
        }
      }
    };

    // Add local tracks if stream was provided or already acquired
    const streamToAttach = localStream || this.localStream;
    if (streamToAttach) {
      this.localStream = streamToAttach;
      this.attachLocalTracksToPC(pc, streamToAttach, callId);
    }

    return pc;
  }

  /**
   * Attempt non-competing ICE restart with backoff protection
   */
  private async attemptIceRestart() {
    if (this.isRestartingIce || !this.peerConnection) return;
    const now = Date.now();
    if (this.lastIceRestartTimestamp && now - this.lastIceRestartTimestamp < 12000) {
      console.warn(`[WIBBY WEBRTC][${this.pcId}] ICE restart throttled (${now - this.lastIceRestartTimestamp}ms since last attempt)`);
      return;
    }
    this.isRestartingIce = true;
    this.lastIceRestartTimestamp = now;
    console.log(`[WIBBY WEBRTC][${this.pcId}] Initiating ICE restart negotiation...`);

    try {
      const offer = await this.createOffer({ iceRestart: true });
      if (this.onIceRestartNeededCallback) {
        this.onIceRestartNeededCallback(offer);
      }
    } catch (err) {
      console.error(`[WIBBY WEBRTC][${this.pcId}] ICE restart offer generation failed:`, err);
    } finally {
      this.isRestartingIce = false;
    }
  }

  /**
   * Attach local tracks (audio + video) to RTCPeerConnection with duplicate prevention and forensic diagnostics.
   * Guardrail #5: Single Video Track Rule — exactly ONE authoritative camera track per call.
   */
  private attachLocalTracksToPC(pc: RTCPeerConnection, stream: MediaStream, callId?: string) {
    const tracksToAttach = [...stream.getAudioTracks(), ...stream.getVideoTracks()];

    console.log(`[WIBBY][WEBRTC] Preparing to attach local tracks: count=${tracksToAttach.length}, streamId=${stream.id}, streamActive=${stream.active}`);

    tracksToAttach.forEach(track => {
      this.addTrackInvocationCount++;
      const invocation = this.addTrackInvocationCount;

      console.log('[WIBBY][WEBRTC] addTrack attempt:', {
        invocation,
        callId: callId || this.currentCallId,
        pcId: this.pcId,
        pcConnectionState: pc.connectionState,
        pcSignalingState: pc.signalingState,
        trackId: track.id,
        trackLabel: track.label,
        trackKind: track.kind,
        trackReadyState: track.readyState,
        trackEnabled: track.enabled,
        trackMuted: track.muted,
        streamId: stream.id,
        streamActive: stream.active
      });

      // 1. Verify track state before addTrack
      if (track.readyState !== 'live') {
        const stateErr = new Error(`Cannot attach ${track.kind} track: track readyState is '${track.readyState}', expected 'live'`);
        stateErr.name = 'InvalidStateError';
        console.error(`[WIBBY][WEBRTC][addTrack] Track is not live:`, {
          invocation,
          trackId: track.id,
          readyState: track.readyState
        });
        throw stateErr;
      }

      // 2. Check for duplicate track attachment via pc.getSenders() (Guardrail #5: Single Video Sender)
      const existingSenders = pc.getSenders();
      const existingSenderForKind = existingSenders.find(sender => sender.track && sender.track.kind === track.kind);
      if (existingSenderForKind) {
        if (existingSenderForKind.track?.id === track.id) {
          console.warn('[WIBBY][WEBRTC] addTrack skipped: track already attached to RTCPeerConnection senders:', {
            invocation,
            trackId: track.id,
            pcId: this.pcId
          });
          return;
        }
        // If a sender of this kind already exists with a different track, replace it in-place
        console.log(`[WIBBY][WEBRTC] Reusing existing ${track.kind} sender via replaceTrack with track ${track.id}`);
        existingSenderForKind.replaceTrack(track).catch(err => {
          console.warn(`[WIBBY][WEBRTC] replaceTrack failed for ${track.kind}:`, err);
        });
        return;
      }

      // 3. Perform addTrack with forensic error capture
      try {
        pc.addTrack(track, stream);
        console.log('[WIBBY][WEBRTC] addTrack success:', {
          invocation,
          callId: callId || this.currentCallId,
          pcId: this.pcId,
          trackId: track.id,
          trackKind: track.kind,
          streamId: stream.id
        });
      } catch (error: any) {
        console.error('[WIBBY][WEBRTC][addTrack]', {
          name: error?.name,
          message: error?.message,
          stack: error?.stack,
          invocation,
          callId: callId || this.currentCallId,
          pcId: this.pcId,
          trackReadyState: track?.readyState,
          trackKind: track?.kind,
          trackEnabled: track?.enabled,
          streamId: stream?.id,
          streamActive: stream?.active,
          pcConnectionState: pc?.connectionState,
          pcSignalingState: pc?.signalingState,
        });
        throw error;
      }
    });
  }

  /**
   * Add local media stream to active RTCPeerConnection (idempotent)
   */
  addLocalStream(stream: MediaStream, callId?: string) {
    this.localStream = stream;
    if (this.peerConnection) {
      this.attachLocalTracksToPC(this.peerConnection, stream, callId || this.currentCallId || undefined);
    }
  }

  /**
   * Apply video codec preference to transceivers where supported (Guardrail #3).
   * Allows real-world A/B comparison between H.264 (hardware-accelerated on macOS) and VP8.
   */
  private applyTransceiverCodecPreferences(): void {
    if (!this.peerConnection || this.callType !== 'video') return;
    try {
      const transceivers = this.peerConnection.getTransceivers();
      const videoTransceiver = transceivers.find(
        t => t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video'
      );
      if (!videoTransceiver || typeof videoTransceiver.setCodecPreferences !== 'function') return;

      const senderCaps = (RTCRtpSender as any).getCapabilities?.('video');
      const receiverCaps = (RTCRtpReceiver as any).getCapabilities?.('video');
      const capabilities = receiverCaps || senderCaps;
      if (!capabilities?.codecs) return;

      const codecs = [...capabilities.codecs];
      if (this.videoCodecPreference === 'h264' || this.videoCodecPreference === 'auto') {
        codecs.sort((a, b) => {
          const getScore = (c: any) => {
            const mime = (c.mimeType || '').toLowerCase();
            const fmtp = (c.sdpFmtpLine || '').toLowerCase();
            if (mime.includes('h264')) {
              // High profile first (640c) for superior clarity and reduced macroblocking, then Constrained Baseline (42e0)
              if (fmtp.includes('profile-level-id=640c')) return 100;
              if (fmtp.includes('profile-level-id=42e0')) return 90;
              return 85;
            }
            if (mime.includes('vp8')) return 80; // High-quality, fast universal WebRTC codec
            if (mime.includes('vp9')) return 60; // High-compression codec
            if (mime.includes('av1')) return 40;
            return 10;
          };
          return getScore(b) - getScore(a);
        });
        videoTransceiver.setCodecPreferences(codecs);
        console.log('[WIBBY WEBRTC] Prioritized high-clarity video codecs (H.264 High/Baseline, VP8)');
      } else if (this.videoCodecPreference === 'vp8') {
        codecs.sort((a, b) => {
          const aVP8 = a.mimeType?.toLowerCase().includes('vp8') ? 1 : 0;
          const bVP8 = b.mimeType?.toLowerCase().includes('vp8') ? 1 : 0;
          return bVP8 - aVP8;
        });
        videoTransceiver.setCodecPreferences(codecs);
        console.log('[WIBBY WEBRTC] Prioritized VP8 video codec on transceiver');
      }
    } catch (err) {
      console.warn('[WIBBY WEBRTC] Failed to set codec preferences on transceiver:', err);
    }
  }

  /**
   * Create SDP Offer with Opus FEC optimization & adaptive video capability
   */
  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    if (!this.peerConnection) {
      throw new Error('RTCPeerConnection not initialized');
    }

    this.applyTransceiverCodecPreferences();

    console.log('[WIBBY WEBRTC] Creating SDP Offer with options:', options, 'callType:', this.callType);
    const offer = await this.peerConnection.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: this.callType === 'video',
      ...options
    });

    // Negotiated SDP with Opus FEC and controlled video bandwidth pacing (Guardrail #2)
    const formattedSdp = formatNegotiatedSdp(
      offer.sdp || '',
      this.callType,
      this.enableSdpBandwidthPacing,
      this.videoCodecPreference
    );
    const finalOffer: RTCSessionDescriptionInit = {
      type: offer.type,
      sdp: formattedSdp
    };

    await this.peerConnection.setLocalDescription(finalOffer);
    console.log('[WIBBY WEBRTC] Set local description with negotiated Offer');
    if (this.callType === 'video') {
      await this.applyVideoSenderParameters();
    }
    return finalOffer;
  }

  /**
   * Create SDP Answer with Opus FEC optimization & adaptive video capability
   */
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    if (!this.peerConnection) {
      throw new Error('RTCPeerConnection not initialized');
    }

    this.applyTransceiverCodecPreferences();

    console.log('[WIBBY WEBRTC] Creating SDP Answer... callType:', this.callType);
    const answer = await this.peerConnection.createAnswer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: this.callType === 'video'
    });

    // Negotiated SDP with Opus FEC and controlled video bandwidth pacing (Guardrail #2)
    const formattedSdp = formatNegotiatedSdp(
      answer.sdp || '',
      this.callType,
      this.enableSdpBandwidthPacing,
      this.videoCodecPreference
    );
    const finalAnswer: RTCSessionDescriptionInit = {
      type: answer.type,
      sdp: formattedSdp
    };

    await this.peerConnection.setLocalDescription(finalAnswer);
    console.log('[WIBBY WEBRTC] Set local description with negotiated Answer');
    if (this.callType === 'video') {
      await this.applyVideoSenderParameters();
    }
    return finalAnswer;
  }

  /**
   * Set Remote Description & flush queued ICE candidates with glare/collision resilience
   */
  async setRemoteDescription(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.peerConnection) {
      throw new Error('RTCPeerConnection not initialized');
    }

    const signalingState = this.peerConnection.signalingState;
    console.log('[WIBBY WEBRTC] Setting remote description type:', sdp.type, 'signalingState:', signalingState);

    // Polite Peer & Glare Protection
    if (sdp.type === 'offer') {
      if (signalingState !== 'stable') {
        if (this.isPolitePeer) {
          console.warn('[WIBBY WEBRTC] Offer collision detected (glare). Polite peer rolling back local offer...');
          try {
            await this.peerConnection.setLocalDescription({ type: 'rollback' });
          } catch (rollbackErr) {
            console.warn('[WIBBY WEBRTC] Local offer rollback failed or unsupported, proceeding:', rollbackErr);
          }
        } else {
          console.warn('[WIBBY WEBRTC] Offer collision detected (glare). Impolite peer safely ignoring colliding offer.');
          return;
        }
      }
    } else if (sdp.type === 'answer') {
      if (signalingState === 'stable') {
        console.warn('[WIBBY WEBRTC] Redundant answer received while signalingState is already stable. Safely ignoring.');
        return;
      }
    }

    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    this.remoteDescriptionSet = true;

    // Re-apply video sender parameters after remote description is set (prevents browser reset)
    if (this.callType === 'video') {
      await this.applyVideoSenderParameters();
    }

    // Flush any ICE candidates that arrived before remote description
    if (this.pendingIceCandidates.length > 0) {
      console.log(`[WIBBY WEBRTC] Flushing ${this.pendingIceCandidates.length} queued ICE candidates`);
      for (const candidate of this.pendingIceCandidates) {
        try {
          await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('[WIBBY WEBRTC] Error adding queued ICE candidate:', err);
        }
      }
      this.pendingIceCandidates = [];
    }
  }

  /**
   * Add ICE candidate received from signaling
   */
  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.peerConnection || !this.remoteDescriptionSet) {
      console.log('[WIBBY WEBRTC] Remote description not set yet. Queuing ICE candidate.');
      this.pendingIceCandidates.push(candidate);
      return;
    }

    try {
      await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (err) {
      console.warn('[WIBBY WEBRTC] Error adding ICE candidate:', err);
    }
  }

  /**
   * Set voice experience mode (natural, focused, or spatial presence)
   * Toggles smoothly with a 20ms crossfade without reconnecting, recreating RTCPeerConnection, or reacquiring mic
   */
  setVoiceExperience(mode: VoiceExperienceMode): void {
    this.voiceExperience = mode;
    console.log('[WIBBY VOICE ENGINE] Switching voice experience mode to:', mode);

    if (this.audioCtx && this.naturalGain && this.focusedGain && this.spatialGain) {
      try {
        const now = this.audioCtx.currentTime;
        if (mode === 'natural') {
          this.naturalGain.gain.setTargetAtTime(1.0, now, 0.02);
          this.focusedGain.gain.setTargetAtTime(0.0, now, 0.02);
          this.spatialGain.gain.setTargetAtTime(0.0, now, 0.02);
        } else if (mode === 'focused') {
          this.naturalGain.gain.setTargetAtTime(0.0, now, 0.02);
          this.focusedGain.gain.setTargetAtTime(1.0, now, 0.02);
          this.spatialGain.gain.setTargetAtTime(0.0, now, 0.02);
        } else if (mode === 'spatial') {
          this.naturalGain.gain.setTargetAtTime(0.0, now, 0.02);
          this.focusedGain.gain.setTargetAtTime(0.0, now, 0.02);
          this.spatialGain.gain.setTargetAtTime(1.0, now, 0.02);
        }
      } catch (e) {
        console.warn('[WIBBY VOICE ENGINE] Error crossfading voice experience:', e);
      }
    }
  }

  getVoiceExperience(): VoiceExperienceMode {
    return this.voiceExperience;
  }

  isVoiceEngineActive(): boolean {
    return this.voiceEngineActive;
  }

  /**
   * Set audio pipeline mode (native vs processed)
   * Guardrail #1 & #3: Single output path and Native reference
   */
  setAudioPipelineMode(mode: AudioPipelineMode): void {
    this.audioPipelineMode = mode;
    console.log('[WIBBY AUDIO] Switching audio pipeline mode to:', mode);

    if (mode === 'native') {
      // 1. Unmute the HTMLAudioElement — direct playback is the output.
      if (this.remoteAudioElement) {
        this.remoteAudioElement.muted = false;
        this.remoteAudioElement.volume = 1.0;
      }
      // 2. Tear down the full processing chain (and its AudioContext).
      //    Then restart the minimal analyser-only path for speaking detection.
      this.teardownVoiceEngine();
      if (this.remoteStream) {
        this.startNativeSpeakingDetection(this.remoteStream);
      }
    } else {
      // PROCESSED mode: Mute HTMLAudioElement; all audio comes from Web Audio chain.
      if (this.remoteAudioElement) {
        this.remoteAudioElement.muted = true;
      }
      // If a remote stream is available, build the Voice Engine now.
      if (this.remoteStream) {
        this.setupVoiceEngine(this.remoteStream);
      } else if (this.audioCtx) {
        // Voice Engine already running — reconnect outputs to destination
        // according to current voiceExperience.
        try {
          if (this.voiceExperience === 'natural' && this.naturalGain) {
            this.naturalGain.connect(this.audioCtx.destination);
          } else if (this.voiceExperience === 'focused' && this.focusedGain) {
            this.focusedGain.connect(this.audioCtx.destination);
          } else if (this.voiceExperience === 'spatial') {
            if (this.spatialPanner) {
              this.spatialPanner.connect(this.audioCtx.destination);
            } else if (this.spatialGain) {
              this.spatialGain.connect(this.audioCtx.destination);
            }
          }
        } catch (err) {
          console.warn('[WIBBY AUDIO] Error reconnecting Web Audio output:', err);
        }
      }
    }
  }

  getAudioPipelineMode(): AudioPipelineMode {
    return this.audioPipelineMode;
  }

  /**
   * Set video quality mode (auto, 1080p, 720p, data-saver)
   */
  async setVideoQualityMode(mode: VideoQualityMode): Promise<void> {
    this.videoQualityMode = mode;
    console.log('[WIBBY VIDEO] Switching video quality mode to:', mode);
    await this.applyVideoSenderParameters(mode);
    await this.applyAudioSenderParameters();
  }

  getVideoQualityMode(): VideoQualityMode {
    return this.videoQualityMode;
  }

  getCurrentCaptureSettings(): { width: number; height: number; fps: number } {
    return {
      width: this.currentCaptureWidth,
      height: this.currentCaptureHeight,
      fps: this.currentCaptureFps
    };
  }

  setOnTelemetryCallback(cb: ((telemetry: RealtimeCallTelemetry) => void) | null): void {
    this.onTelemetryCallback = cb;
  }

  /**
   * Register a callback that fires when screen sharing ends (e.g. via OS Stop Sharing button).
   * Used by CallContext to keep isScreenSharing React state in sync.
   */
  setOnScreenSharingEndedCallback(cb: (() => void) | null): void {
    this.onScreenSharingEndedCallback = cb;
  }

  /** Returns true when screen sharing is currently active. */
  isScreenSharingActive(): boolean {
    return this.isScreenSharing;
  }

  /**
   * Phase 10: Start Screen Sharing.
   *
   * 1. Calls getDisplayMedia({ video: true, audio: true }) — browser decides audio availability.
   * 2. Replaces the existing video sender track with the screen video track (no renegotiation).
   * 3. If the browser returned a display audio track, adds it as a second audio sender alongside
   *    the existing microphone sender and triggers renegotiation via `onNegotiationNeeded`.
   * 4. The microphone sender is NEVER replaced or modified.
   *
   * Returns:
   *   'started'   — screen sharing is active
   *   'cancelled' — user dismissed the browser picker
   *   'error'     — unexpected failure (browser unsupported, permission error, etc.)
   */
  async startScreenSharing(
    onNegotiationNeeded: (offer: RTCSessionDescriptionInit) => void
  ): Promise<'started' | 'cancelled' | 'error'> {
    if (!this.peerConnection || this.callType !== 'video' || this.isScreenSharing) {
      console.warn('[WIBBY SCREEN] startScreenSharing guard failed: pc missing, not a video call, or already sharing');
      return 'error';
    }

    let screenStream: MediaStream;
    try {
      console.log('[WIBBY SCREEN] Requesting display media with high quality video and audio...');
      screenStream = await (navigator.mediaDevices as any).getDisplayMedia({
        video: {
          cursor: 'always',
          width: { ideal: 1920, max: 3840 },
          height: { ideal: 1080, max: 2160 },
          frameRate: { ideal: 30, max: 60 }
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2
        },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include'
      } as any);
    } catch (err: any) {
      const name = err?.name;
      if (name === 'NotAllowedError' || name === 'AbortError' || name === 'InvalidStateError') {
        console.log('[WIBBY SCREEN] User cancelled screen picker or permission denied:', name);
        return 'cancelled';
      }
      try {
        console.log('[WIBBY SCREEN] Retrying getDisplayMedia with simple audio/video constraints...');
        screenStream = await (navigator.mediaDevices as any).getDisplayMedia({
          video: true,
          audio: true
        } as any);
      } catch (fallbackWithAudioErr: any) {
        if (fallbackWithAudioErr?.name === 'NotAllowedError' || fallbackWithAudioErr?.name === 'AbortError') {
          return 'cancelled';
        }
        try {
          console.log('[WIBBY SCREEN] Retrying getDisplayMedia with video only...');
          screenStream = await (navigator.mediaDevices as any).getDisplayMedia({
            video: true
          } as any);
        } catch (videoOnlyErr) {
          console.error('[WIBBY SCREEN] getDisplayMedia completely failed:', videoOnlyErr);
          return 'error';
        }
      }
    }

    const screenVideoTrack = screenStream.getVideoTracks()[0];
    if (!screenVideoTrack) {
      console.warn('[WIBBY SCREEN] No video track in display media stream');
      screenStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
      return 'error';
    }

    // Prioritize fine detail, sharp text, and full resolution for screenshare
    if ('contentHint' in screenVideoTrack) {
      (screenVideoTrack as any).contentHint = 'detail';
    }

    const displayAudioTrack = screenStream.getAudioTracks()[0] ?? null;
    console.log('[WIBBY SCREEN] Display media acquired:', {
      videoTrack: screenVideoTrack.label,
      audioTrack: displayAudioTrack?.label ?? 'none (browser did not provide display audio)'
    });

    if (!displayAudioTrack && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wibby:screen-audio-notice', {
        detail: "Screen audio isn't available for this share source/browser."
      }));
    }

    this.screenStream = screenStream;

    // ── VIDEO: addTrack() for screen sharing so camera video keeps streaming! ──
    try {
      this.screenVideoSender = this.peerConnection.addTrack(screenVideoTrack, screenStream);
      console.log('[WIBBY SCREEN] Added dedicated screen video track to RTCPeerConnection');

      // Maximize bitrate for crisp, uncompressed 1080p screen share (Guardrail: maintain-resolution)
      try {
        const params = this.screenVideoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = 5_000_000; // 5 Mbps for razor-sharp text
        params.encodings[0].scaleResolutionDownBy = 1.0;
        if ('degradationPreference' in params) {
          (params as any).degradationPreference = 'maintain-resolution';
        }
        await this.screenVideoSender.setParameters(params);
      } catch (tuneErr) {
        console.warn('[WIBBY SCREEN] Could not tune screen video sender params:', tuneErr);
      }
    } catch (trackErr) {
      console.warn('[WIBBY SCREEN] addTrack for screen video failed, attempting fallback replaceTrack:', trackErr);
      let videoSender = this.peerConnection.getSenders().find(s => s.track?.kind === 'video' || (s as any).kind === 'video');
      if (!videoSender) {
        const videoTransceiver = this.peerConnection.getTransceivers().find(
          t => t.sender && (t.sender.track?.kind === 'video' || t.receiver?.track?.kind === 'video' || (t as any).kind === 'video')
        );
        if (videoTransceiver) {
          videoSender = videoTransceiver.sender;
        }
      }
      if (videoSender) {
        this.preSharingVideoTrack = this.localStream?.getVideoTracks()[0] ?? null;
        try {
          await videoSender.replaceTrack(screenVideoTrack);
          console.log('[WIBBY SCREEN] Fallback replaceTrack succeeded');
        } catch (repErr) {
          screenStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
          this.screenStream = null;
          return 'error';
        }
      } else {
        screenStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        this.screenStream = null;
        return 'error';
      }
    }

    // Dedicated screen video elements show the high-definition screen stream
    // Local camera preview elements remain untouched displaying localStream webcam
    this.screenVideoElements.forEach(el => {
      el.srcObject = screenStream;
      el.play().catch(() => {});
    });

    // ── DISPLAY AUDIO: addTrack() (only if browser provided audio) ──
    if (displayAudioTrack && displayAudioTrack.readyState === 'live') {
      try {
        this.displayAudioSender = this.peerConnection.addTrack(displayAudioTrack, screenStream);
        console.log('[WIBBY SCREEN] Display audio track added to RTCPeerConnection');
      } catch (audioErr) {
        console.warn('[WIBBY SCREEN] Failed to add display audio sender (non-fatal):', audioErr);
        this.displayAudioSender = null;
      }
    } else {
      console.log('[WIBBY SCREEN] No display audio track returned by browser — screen video only, mic continues');
    }

    // Trigger renegotiation if dedicated screenVideoSender or displayAudioSender was added
    if (this.screenVideoSender || this.displayAudioSender) {
      try {
        const offer = await this.createOffer();
        onNegotiationNeeded(offer);
        console.log('[WIBBY SCREEN] Renegotiation offer emitted for screen sharing');
      } catch (offerErr) {
        console.warn('[WIBBY SCREEN] Error emitting renegotiation offer for screen sharing:', offerErr);
      }
    }

    // ── Track ended listener (OS Stop Sharing / tab close) ───────────────────
    screenVideoTrack.onended = () => {
      console.log('[WIBBY SCREEN] Screen video track ended (OS or browser stop) — stopping screen share');
      this.stopScreenSharing().then(() => {
        if (this.onScreenSharingEndedCallback) {
          this.onScreenSharingEndedCallback();
        }
      });
    };

    this.isScreenSharing = true;
    console.log('[WIBBY SCREEN] Screen sharing started successfully');
    return 'started';
  }

  /**
   * Phase 10: Stop Screen Sharing.
   *
   * 1. Stops all display media tracks.
   * 2. Removes dedicated screen video sender and display audio sender, then renegotiates.
   * 3. Restores camera track if fallback replaceTrack was used.
   * 4. The microphone sender is NEVER touched.
   *
   * Idempotent — safe to call multiple times.
   */
  async stopScreenSharing(): Promise<void> {
    if (!this.isScreenSharing) return;
    this.isScreenSharing = false;

    console.log('[WIBBY SCREEN] Stopping screen sharing...');

    // ── Stop all screen tracks ────────────────────────────────────────────────
    if (this.screenStream) {
      this.screenStream.getTracks().forEach(t => {
        try { t.stop(); } catch {}
      });
      this.screenStream = null;
    }

    // Clear dedicated screen preview elements
    this.screenVideoElements.forEach(el => {
      try {
        el.srcObject = null;
      } catch {}
    });

    // Schedule a deferred video recovery so that after React re-mounts the
    // normal stacked-layout elements, all camera/remote streams are re-attached.
    setTimeout(() => {
      this.recoverVideoPlayback();
    }, 150);
    setTimeout(() => {
      this.recoverVideoPlayback();
    }, 500);

    let needsRenegotiation = false;

    // ── VIDEO: remove screen video sender ─────────────────────────────────────
    if (this.screenVideoSender && this.peerConnection) {
      try {
        this.peerConnection.removeTrack(this.screenVideoSender);
        console.log('[WIBBY SCREEN] Screen video sender removed from RTCPeerConnection');
        needsRenegotiation = true;
      } catch (err) {
        console.warn('[WIBBY SCREEN] removeTrack for screen video failed:', err);
      }
      this.screenVideoSender = null;
    }

    // Fallback restore if replaceTrack was used
    if (this.preSharingVideoTrack) {
      let videoSender = this.peerConnection?.getSenders().find(s =>
        s.track === null || s.track?.kind === 'video' || (s as any).kind === 'video'
      );
      if (!videoSender && this.peerConnection) {
        const videoTransceiver = this.peerConnection.getTransceivers().find(
          t => t.sender && (t.sender.track?.kind === 'video' || t.receiver?.track?.kind === 'video' || (t as any).kind === 'video' || t.mid !== null)
        );
        if (videoTransceiver) {
          videoSender = videoTransceiver.sender;
        }
      }
      if (videoSender) {
        try {
          await videoSender.replaceTrack(this.preSharingVideoTrack);
          console.log('[WIBBY SCREEN] Restored camera track from fallback replaceTrack');
        } catch (err) {
          console.warn('[WIBBY SCREEN] replaceTrack back to camera failed:', err);
        }
      }
      this.preSharingVideoTrack = null;
    }

    // Restore local preview elements to camera stream
    if (this.localStream) {
      this.localVideoElements.forEach(el => {
        el.srcObject = this.localStream;
        el.play().catch(() => {});
      });
    }

    // ── DISPLAY AUDIO: removeTrack + renegotiation ────────────────────────────
    if (this.displayAudioSender && this.peerConnection) {
      try {
        this.peerConnection.removeTrack(this.displayAudioSender);
        console.log('[WIBBY SCREEN] Display audio sender removed');
        needsRenegotiation = true;
      } catch (err) {
        console.warn('[WIBBY SCREEN] removeTrack for display audio failed:', err);
      }
      this.displayAudioSender = null;
    }

    if (needsRenegotiation && this.peerConnection) {
      try {
        const offer = await this.createOffer();
        if (this.onScreenSharingEndedCallback) {
          (this as any)._pendingStopOffer = offer;
        }
      } catch (err) {
        console.warn('[WIBBY SCREEN] createOffer for stopScreenSharing failed:', err);
      }
    }

    // Restore standard video sender parameters (maintain-framerate) for camera
    try {
      await this.applyVideoSenderParameters();
    } catch {}

    console.log('[WIBBY SCREEN] Screen sharing stopped');
  }

  /**
   * Apply video encoding parameters on RTCRtpSender.
   * Ensures high-clarity 720p (2.0–2.5 Mbps) or 1080p (2.5–4.5 Mbps) @ 30 FPS under normal conditions.
   * Supports temporary adaptiveOverride during confirmed network congestion, which automatically
   * recovers back to full quality when network improves.
   */
  async applyVideoSenderParameters(
    mode?: VideoQualityMode,
    adaptiveOverride?: { maxBitrate?: number; scaleResolutionDownBy?: number }
  ): Promise<void> {
    if (!this.peerConnection) return;
    const currentMode = mode || this.videoQualityMode;
    const videoSender = this.peerConnection.getSenders().find(s => s.track?.kind === 'video');
    if (!videoSender) return;

    try {
      const params = videoSender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }

      if (this.isScreenSharing) {
        // SCREEN SHARE: Absolute highest clarity & sharp resolution for slides/documents/code
        params.degradationPreference = 'maintain-resolution';
        params.encodings[0].maxBitrate = 6_000_000; // 6 Mbps for pristine 1080p+ text
        params.encodings[0].maxFramerate = 30;
        params.encodings[0].scaleResolutionDownBy = 1.0;
        if ('minBitrate' in params.encodings[0]) {
          (params.encodings[0] as any).minBitrate = 1_500_000;
        }
      } else {
        // Camera video: 'maintain-resolution' ensures crisp spatial clarity and full pixel resolution
        params.degradationPreference = 'maintain-resolution';

        const is4KCapture = this.currentCaptureWidth >= 3840;
        const is1080pCapture = this.currentCaptureWidth >= 1920 || this.currentCaptureHeight >= 1080;
        const baseScale = is4KCapture ? 2.0 : 1.0;

        if (adaptiveOverride) {
          // Dynamic network adaptation (temporary during verified congestion)
          if (adaptiveOverride.maxBitrate) {
            params.encodings[0].maxBitrate = adaptiveOverride.maxBitrate;
          }
          if (adaptiveOverride.scaleResolutionDownBy) {
            params.encodings[0].scaleResolutionDownBy = adaptiveOverride.scaleResolutionDownBy;
          }
          params.encodings[0].maxFramerate = 30;
        } else if (currentMode === 'data-saver') {
          // Conservative data-saver: 1.2 Mbps HD, 24 FPS
          params.encodings[0].maxBitrate = 1_200_000;
          params.encodings[0].maxFramerate = 24;
          params.encodings[0].scaleResolutionDownBy = baseScale;
        } else if (currentMode === '720p' || (!is1080pCapture && currentMode === 'auto')) {
          // Normal 720p HD target: 2.2–2.5 Mbps @ 30 FPS (high clarity)
          params.encodings[0].maxBitrate = 2_500_000;
          params.encodings[0].maxFramerate = 30;
          params.encodings[0].scaleResolutionDownBy = baseScale;
          if ('minBitrate' in params.encodings[0]) {
            (params.encodings[0] as any).minBitrate = 1_000_000;
          }
        } else {
          // 1080p FHD target: 3.5–4.5 Mbps @ 30 FPS
          const default1080pTarget = 3_800_000;
          const targetBps = Math.min(Math.max(Math.round(this.videoBitrateTargetMbps * 1_000_000), 2_800_000), 4_500_000);
          params.encodings[0].maxBitrate = targetBps || default1080pTarget;
          params.encodings[0].maxFramerate = 30;
          params.encodings[0].scaleResolutionDownBy = baseScale;
          if ('minBitrate' in params.encodings[0]) {
            (params.encodings[0] as any).minBitrate = 1_500_000;
          }
        }
      }

      await videoSender.setParameters(params);
      console.log(`[WIBBY WEBRTC] Applied video sender parameters [isScreenSharing=${this.isScreenSharing}, mode=${currentMode}, adaptation=${this.currentNetworkAdaptationState}]:`, {
        maxBitrate: params.encodings[0].maxBitrate,
        maxFramerate: params.encodings[0].maxFramerate,
        scaleResolutionDownBy: params.encodings[0].scaleResolutionDownBy,
        degradationPreference: params.degradationPreference
      });
    } catch (err) {
      console.warn('[WIBBY WEBRTC] Could not set video sender parameters:', err);
    }
  }

  /**
   * Apply optimized audio encoding parameters on RTCRtpSender.
   * Configures Opus maxBitrate at 64 kbps (high-clarity speech) under normal conditions,
   * stepping down to 32 kbps under data-saver mode.
   */
  async applyAudioSenderParameters(): Promise<void> {
    if (!this.peerConnection) return;
    const audioSender = this.peerConnection.getSenders().find(s => s.track?.kind === 'audio');
    if (!audioSender) return;

    try {
      const params = audioSender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const targetAudioBps = this.videoQualityMode === 'data-saver' ? 32_000 : 64_000;
      params.encodings[0].maxBitrate = targetAudioBps;
      await audioSender.setParameters(params);
      console.log(`[WIBBY AUDIO] Applied audio sender maxBitrate: ${targetAudioBps} bps`);
    } catch (err) {
      console.warn('[WIBBY AUDIO] Could not set audio sender parameters:', err);
    }
  }

  setEnableSdpBandwidthPacing(enabled: boolean): void {
    this.enableSdpBandwidthPacing = enabled;
    console.log('[WIBBY VIDEO] SDP Bandwidth Pacing set to:', enabled);
  }

  getEnableSdpBandwidthPacing(): boolean {
    return this.enableSdpBandwidthPacing;
  }

  setVideoBitrateTargetMbps(mbps: number): Promise<void> {
    this.videoBitrateTargetMbps = mbps;
    return this.applyVideoSenderParameters();
  }

  getVideoBitrateTargetMbps(): number {
    return this.videoBitrateTargetMbps;
  }

  async setVideoCodecPreference(pref: VideoCodecPreference): Promise<void> {
    this.videoCodecPreference = pref;
    console.log('[WIBBY VIDEO] Codec preference set to:', pref);
    this.applyTransceiverCodecPreferences();
  }

  getVideoCodecPreference(): VideoCodecPreference {
    return this.videoCodecPreference;
  }

  getActiveNegotiatedVideoCodec(): string {
    return this.activeNegotiatedVideoCodec;
  }

  getLatestTelemetry(): RealtimeCallTelemetry | null {
    return this.latestTelemetry;
  }

  /**
   * Returns true if WebRTC peer connection is actively connected
   */
  isConnected(): boolean {
    return this.peerConnection?.connectionState === 'connected';
  }

  /**
   * Setup receive-side Web Audio Voice Engine pipeline:
   *
   *              [remote MediaStream]
   *                       │
   *            [MediaStreamAudioSource]
   *            ┌──────────┴──────────────┬────────────────────────┐
   *            │                         │                        │
   *      [naturalGain]          [Highpass 80Hz]            [AnalyserNode 64]
   *            │                         │                        │
   *            │                [Presence 3kHz +2dB]      (RMS Speaking Detection)
   *            │                         │
   *            │                [Lowpass 15kHz]
   *            │                         │
   *            │                [DynamicsCompressor]
   *            │                         │
   *            │                 [voiceGainNode]
   *            │                  ┌──────┴──────┐
   *            │                  │             │
   *            │            [focusedGain]  [spatialGain]
   *            │                  │             │
   *            │                  │       [HRTF Panner]
   *            │                  │             │
   *            └──────────┬───────┴─────────────┘
   *                       ↓
   *             [AudioContext.destination] (ONLY in 'processed' mode)
   * ONLY CALLED IN PROCESSED MODE.
   * In native mode, audio plays directly via HTMLAudioElement.
   */
  private setupVoiceEngine(stream: MediaStream): void {
    try {
      this.teardownVoiceEngine();

      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtxClass) {
        console.warn('[WIBBY VOICE ENGINE] Web Audio API not supported; falling back to direct HTMLAudioElement');
        if (this.remoteAudioElement) this.remoteAudioElement.muted = false;
        return;
      }

      const ctx = new AudioCtxClass();
      this.audioCtx = ctx;

      // Resume context if browser started it in suspended state
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      // 1. Source Node
      this.mediaStreamSource = ctx.createMediaStreamSource(stream);

      // 2. Natural Route (Pure WebRTC baseline bypass)
      this.naturalGain = ctx.createGain();
      this.naturalGain.gain.setValueAtTime(this.voiceExperience === 'natural' ? 1.0 : 0.0, ctx.currentTime);
      this.mediaStreamSource.connect(this.naturalGain);
      if (this.audioPipelineMode === 'processed') {
        this.naturalGain.connect(ctx.destination);
      }

      // 3. Highpass Filter (80Hz Butterworth, Q=0.707) - cuts low-end rumble, HVAC, mic handling
      this.highpassFilter = ctx.createBiquadFilter();
      this.highpassFilter.type = 'highpass';
      this.highpassFilter.frequency.setValueAtTime(80, ctx.currentTime);
      this.highpassFilter.Q.setValueAtTime(0.707, ctx.currentTime);

      // 4. Presence Peaking Filter (3000Hz, +2dB, Q=1.0) - vocal intelligibility & articulation
      this.presenceFilter = ctx.createBiquadFilter();
      this.presenceFilter.type = 'peaking';
      this.presenceFilter.frequency.setValueAtTime(3000, ctx.currentTime);
      this.presenceFilter.gain.setValueAtTime(2.0, ctx.currentTime);
      this.presenceFilter.Q.setValueAtTime(1.0, ctx.currentTime);

      // 5. Lowpass Filter (15000Hz, Q=0.707) - gentle wideband rolloff preserving vocal presence & air
      this.lowpassFilter = ctx.createBiquadFilter();
      this.lowpassFilter.type = 'lowpass';
      this.lowpassFilter.frequency.setValueAtTime(15000, ctx.currentTime);
      this.lowpassFilter.Q.setValueAtTime(0.707, ctx.currentTime);

      // 6. Dynamics Compressor - transparent vocal leveling without pumping
      this.dynamicsCompressor = ctx.createDynamicsCompressor();
      this.dynamicsCompressor.threshold.setValueAtTime(-18, ctx.currentTime);
      this.dynamicsCompressor.knee.setValueAtTime(20, ctx.currentTime);
      this.dynamicsCompressor.ratio.setValueAtTime(2.0, ctx.currentTime);
      this.dynamicsCompressor.attack.setValueAtTime(0.005, ctx.currentTime);
      this.dynamicsCompressor.release.setValueAtTime(0.200, ctx.currentTime);

      // 7. Master Processed Voice Gain (unity)
      this.voiceGainNode = ctx.createGain();
      this.voiceGainNode.gain.setValueAtTime(1.0, ctx.currentTime);

      // 8. Focused Route (Centered gentle EQ + compression) -> Destination (only in processed mode)
      this.focusedGain = ctx.createGain();
      this.focusedGain.gain.setValueAtTime(this.voiceExperience === 'focused' ? 1.0 : 0.0, ctx.currentTime);
      if (this.audioPipelineMode === 'processed') {
        this.focusedGain.connect(ctx.destination);
      }

      // 9. Spatial Route: HRTF PannerNode (front: x=0, y=0.1, z=-1.0) -> Destination (only in processed mode)
      // Mono Safety: Because positionX is 0 (median plane), left and right channels receive
      // identical signals in both phase and amplitude, guaranteeing 0dB loss and 0 comb filtering on mono summing.
      this.spatialGain = ctx.createGain();
      this.spatialGain.gain.setValueAtTime(this.voiceExperience === 'spatial' ? 1.0 : 0.0, ctx.currentTime);

      try {
        this.spatialPanner = ctx.createPanner();
        this.spatialPanner.panningModel = 'HRTF';
        this.spatialPanner.distanceModel = 'inverse';
        this.spatialPanner.refDistance = 1.0;
        this.spatialPanner.maxDistance = 10000;
        this.spatialPanner.rolloffFactor = 1.0;
        this.spatialPanner.coneInnerAngle = 360;

        if (this.spatialPanner.positionX) {
          this.spatialPanner.positionX.setValueAtTime(0.0, ctx.currentTime);
          this.spatialPanner.positionY.setValueAtTime(0.1, ctx.currentTime);
          this.spatialPanner.positionZ.setValueAtTime(-1.0, ctx.currentTime);
          this.spatialPanner.orientationX.setValueAtTime(0.0, ctx.currentTime);
          this.spatialPanner.orientationY.setValueAtTime(0.0, ctx.currentTime);
          this.spatialPanner.orientationZ.setValueAtTime(1.0, ctx.currentTime);
        } else {
          (this.spatialPanner as any).setPosition(0.0, 0.1, -1.0);
          (this.spatialPanner as any).setOrientation(0.0, 0.0, 1.0);
        }

        this.spatialGain.connect(this.spatialPanner);
        if (this.audioPipelineMode === 'processed') {
          this.spatialPanner.connect(ctx.destination);
        }
      } catch (pannerErr) {
        console.warn('[WIBBY VOICE ENGINE] HRTF PannerNode fallback to direct stereo:', pannerErr);
        if (this.audioPipelineMode === 'processed') {
          this.spatialGain.connect(ctx.destination);
        }
      }

      // Connect processing chain
      this.mediaStreamSource.connect(this.highpassFilter);
      this.highpassFilter.connect(this.presenceFilter);
      this.presenceFilter.connect(this.lowpassFilter);
      this.lowpassFilter.connect(this.dynamicsCompressor);
      this.dynamicsCompressor.connect(this.voiceGainNode);
      this.voiceGainNode.connect(this.focusedGain);
      this.voiceGainNode.connect(this.spatialGain);

      // 10. Remote Audio Speaking Detection (RMS from mediaStreamSource) - ALWAYS active
      this.analyserNode = ctx.createAnalyser();
      this.analyserNode.fftSize = 64;
      this.mediaStreamSource.connect(this.analyserNode);
      this.startSpeakingDetection();

      this.voiceEngineActive = true;

      // Output Routing (Single Path Hard Rule):
      if (this.audioPipelineMode === 'native') {
        if (this.remoteAudioElement) {
          this.remoteAudioElement.muted = false;
          this.remoteAudioElement.volume = 1.0;
        }
      } else {
        if (this.remoteAudioElement) {
          this.remoteAudioElement.muted = true;
        }
      }

      console.log('[WIBBY VOICE ENGINE] Pipeline successfully engaged:', {
        audioPipelineMode: this.audioPipelineMode,
        voiceExperience: this.voiceExperience,
        sampleRate: ctx.sampleRate,
        state: ctx.state
      });

      // Handle user gesture unlock if AudioContext started suspended
      const unlockContext = () => {
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
      };
      window.addEventListener('pointerdown', unlockContext, { once: true, passive: true });
      window.addEventListener('keydown', unlockContext, { once: true, passive: true });

    } catch (err) {
      console.error('[WIBBY VOICE ENGINE] Initialization failed, falling back to native audio element:', err);
      this.teardownVoiceEngine();
      if (this.remoteAudioElement) {
        this.remoteAudioElement.muted = false;
        this.remoteAudioElement.volume = 1.0;
      }
    }
  }

  /**
   * Monitor remote speech activity via AnalyserNode RMS with debouncing to prevent React render loops
   */
  private startSpeakingDetection(): void {
    this.stopSpeakingDetection();
    if (!this.analyserNode) return;

    const bufferLength = this.analyserNode.fftSize;
    const dataArray = new Uint8Array(bufferLength);
    this.isRemoteSpeaking = false;
    this.lastSpeechTime = 0;

    this.speakingInterval = setInterval(() => {
      if (!this.analyserNode) return;

      this.analyserNode.getByteTimeDomainData(dataArray);

      // Compute RMS deviation from center 128
      let sumSquares = 0;
      for (let i = 0; i < bufferLength; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / bufferLength);

      const now = Date.now();
      // RMS threshold ~0.035 indicates active human vocal energy
      if (rms > 0.035) {
        this.lastSpeechTime = now;
        if (!this.isRemoteSpeaking) {
          this.isRemoteSpeaking = true;
          if (this.onSpeakingChangeCallback) {
            this.onSpeakingChangeCallback(true);
          }
        }
      } else {
        // Continuous silence for at least 350ms before switching state to false
        if (this.isRemoteSpeaking && now - this.lastSpeechTime > 350) {
          this.isRemoteSpeaking = false;
          if (this.onSpeakingChangeCallback) {
            this.onSpeakingChangeCallback(false);
          }
        }
      }
    }, 100);
  }

  private stopSpeakingDetection(): void {
    if (this.speakingInterval) {
      clearInterval(this.speakingInterval);
      this.speakingInterval = null;
    }
    if (this.isRemoteSpeaking) {
      this.isRemoteSpeaking = false;
      if (this.onSpeakingChangeCallback) {
        this.onSpeakingChangeCallback(false);
      }
    }
  }

  private teardownVoiceEngine(): void {
    this.voiceEngineActive = false;
    this.stopSpeakingDetection();

    try {
      this.mediaStreamSource?.disconnect();
      this.naturalGain?.disconnect();
      this.highpassFilter?.disconnect();
      this.presenceFilter?.disconnect();
      this.lowpassFilter?.disconnect();
      this.dynamicsCompressor?.disconnect();
      this.voiceGainNode?.disconnect();
      this.focusedGain?.disconnect();
      this.spatialGain?.disconnect();
      this.spatialPanner?.disconnect();
      this.analyserNode?.disconnect();
    } catch (e) {
      // Ignore disconnect errors during teardown
    }

    this.mediaStreamSource = null;
    this.naturalGain = null;
    this.highpassFilter = null;
    this.presenceFilter = null;
    this.lowpassFilter = null;
    this.dynamicsCompressor = null;
    this.voiceGainNode = null;
    this.focusedGain = null;
    this.spatialGain = null;
    this.spatialPanner = null;
    this.analyserNode = null;

    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try {
        this.audioCtx.close();
      } catch (e) {}
    }
    this.audioCtx = null;
  }

  /**
   * Enumerate audio output devices where supported by browser
   */
  async getAudioOutputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(d => d.kind === 'audiooutput');
    } catch (e) {
      console.warn('[WIBBY AUDIO] Failed to enumerate audio output devices:', e);
      return [];
    }
  }

  /**
   * Route audio to specific output device via setSinkId where supported
   */
  async setAudioOutputDevice(deviceId: string): Promise<boolean> {
    this.selectedOutputDeviceId = deviceId;
    let success = false;
    try {
      if (this.remoteAudioElement && typeof (this.remoteAudioElement as any).setSinkId === 'function') {
        await (this.remoteAudioElement as any).setSinkId(deviceId);
        console.log('[WIBBY AUDIO] Remote audio element setSinkId succeeded:', deviceId);
        if (this.remoteAudioElement.paused && this.remoteAudioElement.srcObject) {
          this.remoteAudioElement.play().catch(() => {});
        }
        success = true;
      }
      if (this.remoteDisplayAudioElement && typeof (this.remoteDisplayAudioElement as any).setSinkId === 'function') {
        await (this.remoteDisplayAudioElement as any).setSinkId(deviceId);
        console.log('[WIBBY AUDIO] Remote display audio element setSinkId succeeded:', deviceId);
        if (this.remoteDisplayAudioElement.paused && this.remoteDisplayAudioElement.srcObject) {
          this.remoteDisplayAudioElement.play().catch(() => {});
        }
        success = true;
      }
      if (this.audioCtx && typeof (this.audioCtx as any).setSinkId === 'function') {
        await (this.audioCtx as any).setSinkId(deviceId);
        console.log('[WIBBY AUDIO] AudioContext setSinkId succeeded:', deviceId);
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
        success = true;
      }
    } catch (e) {
      console.warn('[WIBBY AUDIO] setSinkId error or unsupported by browser:', e);
    }
    return success;
  }

  /**
   * NATIVE MODE (default):
   *   remoteAudioElement (unmuted) → speaker
   *   + minimal AnalyserNode-only AudioContext for speaking detection
   *   NO full processing chain — eliminates any potential dual-decode interference.
   *
   * PROCESSED MODE:
   *   remoteAudioElement (muted) → [silent]
   *   setupVoiceEngine → Web Audio chain → ctx.destination → speaker
   */
  private attachRemoteAudio(stream: MediaStream) {
    try {
      this.unlockRemoteAudio();
      if (!this.remoteAudioElement) return;

      console.log('[WIBBY WEBRTC] attachRemoteAudio:', {
        streamId: stream.id,
        active: stream.active,
        audioPipelineMode: this.audioPipelineMode,
        audioTracks: stream.getAudioTracks().map(t => ({
          id: t.id, label: t.label,
          readyState: t.readyState, enabled: t.enabled, muted: t.muted
        }))
      });

      if (this.remoteAudioElement.srcObject !== stream) {
        this.remoteAudioElement.srcObject = stream;
      }

      if (this.selectedOutputDeviceId && typeof (this.remoteAudioElement as any).setSinkId === 'function') {
        (this.remoteAudioElement as any).setSinkId(this.selectedOutputDeviceId).catch(() => {});
      }

      if (this.audioPipelineMode === 'native') {
        // ── NATIVE PATH ───────────────────────────────────────────────
        // Single output: HTMLAudioElement plays stream directly.
        // No Web Audio processing chain is created.
        // This is the cleanest possible path — browser's own AEC works
        // best when audio is rendered by the native audio element.
        this.teardownVoiceEngine();
        this.remoteAudioElement.muted = false;
        this.remoteAudioElement.volume = 1.0;
        // Start minimal analyser-only context for speaking detection.
        this.startNativeSpeakingDetection(stream);

      } else {
        // ── PROCESSED PATH ────────────────────────────────────────────
        // Audio element is muted — all audio comes from Web Audio graph.
        this.remoteAudioElement.muted = true;
        this.setupVoiceEngine(stream);
      }

      // Start playback on the audio element (needed in both modes).
      // In processed mode the element is muted, so this just keeps the
      // browser from garbage-collecting the MediaStream.
      if (this.remoteAudioElement.paused) {
        this.remoteAudioElement.play().catch(e => {
          console.warn('[WIBBY WEBRTC] Autoplay prevented; waiting for user gesture:', e);
          const resume = () => {
            this.remoteAudioElement?.play().catch(() => {});
            if (this.audioCtx?.state === 'suspended') this.audioCtx.resume().catch(() => {});
            window.removeEventListener('pointerdown', resume);
            window.removeEventListener('keydown', resume);
          };
          window.addEventListener('pointerdown', resume, { once: true, passive: true });
          window.addEventListener('keydown', resume, { once: true, passive: true });
        });
      }
    } catch (err) {
      console.error('[WIBBY WEBRTC] Error attaching remote audio:', err);
    }
  }

  /**
   * Dedicated display audio playback (for computer audio / YouTube sound shared via screen share)
   */
  private attachRemoteDisplayAudio(stream: MediaStream) {
    try {
      this.unlockRemoteAudio();
      if (!this.remoteDisplayAudioElement) {
        const displayAudio = document.createElement('audio');
        displayAudio.autoplay = true;
        (displayAudio as any).playsInline = true;
        (displayAudio as any).webkitPlaysInline = true;
        document.body.appendChild(displayAudio);
        this.remoteDisplayAudioElement = displayAudio;
      }
      console.log('[WIBBY WEBRTC] Attaching remote display audio for screen share playback');
      this.remoteDisplayAudioElement.srcObject = stream;
      this.remoteDisplayAudioElement.volume = 1.0;
      this.remoteDisplayAudioElement.muted = false;
      this.remoteDisplayAudioElement.play().catch(e => {
        console.warn('[WIBBY WEBRTC] Display audio playback error:', e);
      });
    } catch (err) {
      console.error('[WIBBY WEBRTC] Error attaching remote display audio:', err);
    }
  }

  /**
   * Minimal AudioContext with ONLY an AnalyserNode for speaking detection in native mode.
   * No output is connected to ctx.destination — the AudioContext is purely for RMS analysis.
   * Uses an audio-only MediaStream to avoid any interaction with the video element stream.
   */
  private startNativeSpeakingDetection(stream: MediaStream): void {
    this.stopSpeakingDetection();
    // Tear down any prior Voice Engine state (nodes, AudioContext) without
    // affecting the remoteAudioElement playback.
    try {
      this.mediaStreamSource?.disconnect();
      this.analyserNode?.disconnect();
    } catch {}
    this.mediaStreamSource = null;
    this.analyserNode = null;
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try { this.audioCtx.close(); } catch {}
    }
    this.audioCtx = null;

    try {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtxClass) {
        // No Web Audio: fall back to stats-based detection (polled every 2s)
        this.startStatsSpeakingDetection();
        return;
      }

      // 48 kHz context matches Opus/WebRTC native sample rate — no resampling.
      const ctx = new AudioCtxClass({ latencyHint: 'playback', sampleRate: 48000 });
      this.audioCtx = ctx;

      // Resume immediately if started suspended (requires prior user gesture).
      if (ctx.state === 'suspended') {
        ctx.resume().then(() => {
          this.finishNativeAnalyser(ctx, stream);
        }).catch(() => {
          // No user gesture yet — fall back to stats-based detection.
          this.startStatsSpeakingDetection();
        });
      } else {
        this.finishNativeAnalyser(ctx, stream);
      }
    } catch (err) {
      console.warn('[WIBBY WEBRTC NATIVE] Analyser init failed; using stats detection:', err);
      this.startStatsSpeakingDetection();
    }
  }

  /** Attach the AnalyserNode once AudioContext is running. */
  private finishNativeAnalyser(ctx: AudioContext, stream: MediaStream): void {
    try {
      this.mediaStreamSource = ctx.createMediaStreamSource(stream);
      this.analyserNode = ctx.createAnalyser();
      this.analyserNode.fftSize = 64;
      // Source → Analyser only. No connection to ctx.destination.
      this.mediaStreamSource.connect(this.analyserNode);
      this.startSpeakingDetection();
      console.log('[WIBBY WEBRTC NATIVE] AnalyserNode ready for speaking detection. ctx.sampleRate:', ctx.sampleRate);
    } catch (err) {
      console.warn('[WIBBY WEBRTC NATIVE] Could not connect analyser:', err);
      this.startStatsSpeakingDetection();
    }
  }

  /**
   * Fallback speaking detection using the audioLevel stat from getStats().
   * Activated when AudioContext is unavailable or suspended with no user gesture.
   * Fires at the same 500 ms cadence as the RMS analyser.
   */
  private startStatsSpeakingDetection(): void {
    this.stopSpeakingDetection();
    this.speakingInterval = setInterval(() => {
      const level = this.lastAudioLevelFromStats;
      const nowSpeaking = level > 0.01;
      if (nowSpeaking !== this.isRemoteSpeaking) {
        this.isRemoteSpeaking = nowSpeaking;
        if (this.onSpeakingChangeCallback) this.onSpeakingChangeCallback(nowSpeaking);
      }
    }, 500);
  }

  /**
   * Periodically sample getStats for real-time audio quality telemetry
   */
  /**
   * Periodically sample getStats for real-time video & audio quality telemetry
   * Independently measures camera capture, WebRTC sender, and remote receiver.
   */
  private startStatsMonitoring() {
    this.stopStatsMonitoring();
    this.prevPacketsReceived = 0;
    this.prevPacketsLost = 0;
    this.prevAudioBytesReceived = 0;
    this.prevVideoBytesSent = 0;
    this.prevVideoBytesReceived = 0;
    this.prevVideoPacketsReceived = 0;
    this.prevVideoPacketsLost = 0;
    this.prevTimestamp = Date.now();

    this.statsInterval = setInterval(async () => {
      if (!this.peerConnection || this.peerConnection.connectionState !== 'connected') {
        return;
      }
      try {
        const stats = await this.peerConnection.getStats();
        const now = Date.now();
        const elapsedSecs = Math.max(0.5, (now - this.prevTimestamp) / 1000);

        // Video Sender
        let sendWidth = 0;
        let sendHeight = 0;
        let sendFps = 0;
        let sendBitrateMbps = 0;
        let framesSent = 0;
        let framesEncoded = 0;
        let qualityLimitationReason = 'none';
        let encoderImplementation = '';

        // Video Receiver
        let receiveWidth = 0;
        let receiveHeight = 0;
        let receiveFps = 0;
        let receiveBitrateMbps = 0;
        let framesReceived = 0;
        let framesDecoded = 0;
        let framesDropped = 0;
        let decoderImplementation = '';
        let videoPacketsLost = 0;
        let videoPacketLossRate = 0;

        // Audio Receiver
        let inPkts = 0;
        let inLost = 0;
        let jitter = 0;
        let inAudioLevel = 0;
        let concealed = 0;
        let audioBitrateKbps = 0;
        let audioSampleRate = 48000;
        let audioCodec = 'opus';
        let audioJitterBufferDelayMs = 0;

        // Network
        let rtt = 0;
        let availableOutgoingBitrateKbps = 0;
        let availableIncomingBitrateKbps = 0;
        let iceCandidateType = 'unknown';

        // Codec lookup map
        const codecMap = new Map<string, string>();
        stats.forEach(report => {
          if (report.type === 'codec') {
            codecMap.set(report.id, report.mimeType?.replace('audio/', '')?.replace('video/', '') || report.mimeType);
          }
        });

        let qualityLimitationDurationsStr = '';
        let candidatePairRoute = 'Direct P2P (UDP)';
        let turnStatus = 'TURN NOT DEPLOYED (Direct P2P active)';
        let videoJitterMs = 0;

        stats.forEach(report => {
          if (report.type === 'outbound-rtp' && report.kind === 'video') {
            sendWidth = report.frameWidth || sendWidth;
            sendHeight = report.frameHeight || sendHeight;
            sendFps = Math.round(report.framesPerSecond || 0);
            framesSent = report.framesSent || 0;
            framesEncoded = report.framesEncoded || 0;
            qualityLimitationReason = report.qualityLimitationReason || 'none';
            encoderImplementation = report.encoderImplementation || '';
            if (report.qualityLimitationDurations) {
              const qd = report.qualityLimitationDurations;
              qualityLimitationDurationsStr = `none: ${(qd.none || 0).toFixed(0)}s • cpu: ${(qd.cpu || 0).toFixed(0)}s • bw: ${(qd.bandwidth || 0).toFixed(0)}s`;
            }
            if (report.bytesSent !== undefined) {
              const deltaBytes = Math.max(0, report.bytesSent - this.prevVideoBytesSent);
              sendBitrateMbps = Number(((deltaBytes * 8) / (elapsedSecs * 1000000)).toFixed(2));
              this.prevVideoBytesSent = report.bytesSent;

              // Track static vs motion bitrate
              if (sendBitrateMbps > 0) {
                if (sendBitrateMbps > 2.5) {
                  this.peakMotionBitrateMbps = Math.max(this.peakMotionBitrateMbps, sendBitrateMbps);
                } else if (sendBitrateMbps < 2.0) {
                  this.minStaticBitrateMbps = this.minStaticBitrateMbps === 0 ? sendBitrateMbps : Math.min(this.minStaticBitrateMbps, sendBitrateMbps);
                }
              }
            }
          } else if (report.type === 'inbound-rtp' && report.kind === 'video') {
            receiveWidth = report.frameWidth || receiveWidth;
            receiveHeight = report.frameHeight || receiveHeight;
            receiveFps = Math.round(report.framesPerSecond || 0);
            framesReceived = report.packetsReceived || report.framesReceived || 0;
            framesDecoded = report.framesDecoded || 0;
            framesDropped = report.framesDropped || 0;
            decoderImplementation = report.decoderImplementation || '';
            videoPacketsLost = report.packetsLost || 0;
            videoJitterMs = report.jitter ? Number((report.jitter * 1000).toFixed(1)) : 0;
            if (report.bytesReceived !== undefined) {
              const deltaBytes = Math.max(0, report.bytesReceived - this.prevVideoBytesReceived);
              receiveBitrateMbps = Number(((deltaBytes * 8) / (elapsedSecs * 1000000)).toFixed(2));
              this.prevVideoBytesReceived = report.bytesReceived;
            }
            const inVidPkts = report.packetsReceived || 0;
            const deltaVidReceived = Math.max(0, inVidPkts - this.prevVideoPacketsReceived);
            const deltaVidLost = Math.max(0, videoPacketsLost - this.prevVideoPacketsLost);
            const totalVidDelta = deltaVidReceived + deltaVidLost;
            videoPacketLossRate = totalVidDelta > 0 ? Number((deltaVidLost / totalVidDelta).toFixed(3)) : 0;
            this.prevVideoPacketsReceived = inVidPkts;
            this.prevVideoPacketsLost = videoPacketsLost;
          } else if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            inPkts = report.packetsReceived || 0;
            inLost = report.packetsLost || 0;
            jitter = report.jitter ? Number(report.jitter.toFixed(4)) : 0;
            inAudioLevel = report.audioLevel !== undefined ? Number(report.audioLevel.toFixed(2)) : 0;
            concealed = report.concealedSamples || 0;
            if (report.jitterBufferDelay && report.jitterBufferEmittedCount) {
              audioJitterBufferDelayMs = Number(((report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000).toFixed(1));
            }
            if (report.codecId && codecMap.has(report.codecId)) {
              audioCodec = codecMap.get(report.codecId) || 'opus';
            }
            if (report.bytesReceived !== undefined) {
              const deltaAudioBytes = Math.max(0, report.bytesReceived - this.prevAudioBytesReceived);
              audioBitrateKbps = Number(((deltaAudioBytes * 8) / (elapsedSecs * 1000)).toFixed(1));
              this.prevAudioBytesReceived = report.bytesReceived;
            }
          } else if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            rtt = report.currentRoundTripTime ? Number((report.currentRoundTripTime * 1000).toFixed(1)) : 0;
            if (report.availableOutgoingBitrate) {
              availableOutgoingBitrateKbps = Math.round(report.availableOutgoingBitrate / 1000);
            }
            if (report.availableIncomingBitrate) {
              availableIncomingBitrateKbps = Math.round(report.availableIncomingBitrate / 1000);
            }
            if (report.remoteCandidateId) {
              const candidateReport = stats.get(report.remoteCandidateId);
              if (candidateReport && candidateReport.candidateType) {
                iceCandidateType = candidateReport.candidateType;
              }
            }
            if (report.remoteCandidateId && report.localCandidateId) {
              const localReport = stats.get(report.localCandidateId);
              const remoteReport = stats.get(report.remoteCandidateId);
              const localType = localReport?.candidateType || 'host';
              const remoteType = remoteReport?.candidateType || 'host';
              candidatePairRoute = `${localType} ➔ ${remoteType} (${report.protocol || 'UDP'})`;
              if (localType === 'relay' || remoteType === 'relay') {
                turnStatus = 'TURN RELAY ACTIVE';
              } else {
                turnStatus = 'TURN NOT DEPLOYED (Direct P2P STUN host/srflx active)';
              }
            }
          }
        });

        // Compute delta rates for encoded, sent, decoded, and dropped frames
        const deltaFramesSent = Math.max(0, framesSent - this.prevFramesSent);
        const deltaFramesEncoded = Math.max(0, framesEncoded - this.prevFramesEncoded);
        const sentFps = elapsedSecs > 0 ? Math.round(deltaFramesSent / elapsedSecs) : (sendFps || 0);
        const encodedFps = elapsedSecs > 0 ? Math.round(deltaFramesEncoded / elapsedSecs) : sentFps;
        this.prevFramesSent = framesSent;
        this.prevFramesEncoded = framesEncoded;

        const deltaFramesReceived = Math.max(0, framesReceived - this.prevFramesReceived);
        const deltaFramesDecoded = Math.max(0, framesDecoded - this.prevFramesDecoded);
        const deltaFramesDropped = Math.max(0, framesDropped - this.prevFramesDropped);
        const actualReceiveFps = elapsedSecs > 0 && deltaFramesReceived > 0 ? Math.round(deltaFramesReceived / elapsedSecs) : (receiveFps || 0);
        const decodedFps = elapsedSecs > 0 ? Math.round(deltaFramesDecoded / elapsedSecs) : actualReceiveFps;
        const droppedFps = elapsedSecs > 0 ? Math.round(deltaFramesDropped / elapsedSecs) : 0;
        this.prevFramesReceived = framesReceived;
        this.prevFramesDecoded = framesDecoded;
        this.prevFramesDropped = framesDropped;

        // Compute delta audio packet loss rate
        const deltaReceived = Math.max(0, inPkts - this.prevPacketsReceived);
        const deltaLost = Math.max(0, inLost - this.prevPacketsLost);
        const totalDelta = deltaReceived + deltaLost;
        const packetLossRate = totalDelta > 0 ? Number((deltaLost / totalDelta).toFixed(3)) : 0;

        this.prevPacketsReceived = inPkts;
        this.prevPacketsLost = inLost;
        this.prevTimestamp = now;

        const jitterMs = jitter * 1000;
        let quality: CallAudioQuality = 'excellent';

        const isTransportDisconnected = this.peerConnection.iceConnectionState === 'disconnected' || (this.peerConnection.connectionState as string) === 'disconnected';
        const hasSeverePacketLoss = packetLossRate > 0.15;
        const hasModeratePacketLoss = packetLossRate > 0.05;
        const hasSevereJitter = jitterMs > 150;
        const hasModerateJitter = jitterMs > 80;
        const hasHighDrops = droppedFps > 5;
        const hasSevereRtt = rtt > 600;

        if (isTransportDisconnected) {
          quality = 'poor';
          this.consecutivePoorStatsCount = 3;
        } else if (hasSeverePacketLoss || (hasSevereJitter && hasModeratePacketLoss) || (hasSevereRtt && hasModeratePacketLoss)) {
          this.consecutivePoorStatsCount++;
          if (this.consecutivePoorStatsCount >= 3) {
            quality = 'poor';
          } else {
            quality = 'degraded';
          }
        } else if ((hasModeratePacketLoss && (hasModerateJitter || hasHighDrops)) || (rtt > 400 && hasModeratePacketLoss)) {
          this.consecutivePoorStatsCount = 0;
          quality = 'degraded';
        } else {
          this.consecutivePoorStatsCount = 0;
          quality = 'excellent';
        }

        // Check current camera track for capture res/fps
        const vTrack = this.localStream?.getVideoTracks()[0];
        if (vTrack && vTrack.getSettings) {
          const s = vTrack.getSettings();
          if (s.width) this.currentCaptureWidth = s.width;
          if (s.height) this.currentCaptureHeight = s.height;
          if (s.frameRate) this.currentCaptureFps = Math.round(s.frameRate);
        }

        // Build full RealtimeCallTelemetry (5 Forensic Stages)
        const telemetry: RealtimeCallTelemetry = {
          // 1. Capture & Local Camera Monitor (Test 1)
          cameraCapability: this.cameraHardwareCapability,
          actualCaptureResolution: `${this.currentCaptureWidth}×${this.currentCaptureHeight}@${this.currentCaptureFps}fps`,
          captureWidth: this.currentCaptureWidth,
          captureHeight: this.currentCaptureHeight,
          captureFps: this.currentCaptureFps,
          localPresentedFps: this.localDisplayPresentedFps || this.currentCaptureFps,
          localAvgFrameIntervalMs: this.localDisplayAvgFrameIntervalMs || (this.currentCaptureFps > 0 ? Number((1000 / this.currentCaptureFps).toFixed(1)) : 33.3),
          localFrameIntervalVarianceMs: this.localDisplayFrameIntervalVarianceMs,
          localMaxFrameGapMs: this.localDisplayMaxFrameGapMs,

          // 2. WebRTC Outbound Sender (Test 2)
          sendWidth,
          sendHeight,
          sendFps,
          encodedFps,
          sentFps,
          sendBitrateMbps,
          staticBitrateMbps: this.minStaticBitrateMbps,
          motionBitrateMbps: this.peakMotionBitrateMbps || sendBitrateMbps,
          bitrateCeilingMbps: this.videoBitrateTargetMbps,
          framesSent,
          framesEncoded,
          qualityLimitationReason,
          qualityLimitationDurations: qualityLimitationDurationsStr,
          encoderImplementation,

          // 3. WebRTC Inbound Receiver (Test 4)
          receiveWidth,
          receiveHeight,
          receiveFps: actualReceiveFps || receiveFps,
          decodedFps,
          droppedFps,
          receiveBitrateMbps,
          framesReceived,
          framesDecoded,
          framesDropped,
          decoderImplementation,
          videoPacketsLost,
          videoPacketLossRate,
          videoJitterMs,

          // Audio Receiver
          audioCodec,
          audioSampleRate,
          audioBitrateKbps,
          audioPacketsLost: inLost,
          audioPacketLossRate: packetLossRate,
          audioJitterMs: jitterMs,
          audioJitterBufferDelayMs,
          audioConcealedSamples: concealed,
          audioLevel: inAudioLevel,

          // 4. Network & Transport (Test 3)
          rttMs: rtt,
          availableOutgoingBitrateKbps,
          availableIncomingBitrateKbps,
          iceCandidateType,
          candidatePairRoute,
          turnStatus,
          qualityScore: quality,

          // 5. Remote Display Pacing & Freeze Telemetry (Test 5 - rVFC)
          presentedFps: this.displayPresentedFps || receiveFps,
          avgFrameIntervalMs: this.displayAvgFrameIntervalMs || (receiveFps > 0 ? Number((1000 / receiveFps).toFixed(1)) : 33.3),
          frameIntervalVarianceMs: this.displayFrameIntervalVarianceMs,
          maxFrameGapMs: this.displayMaxFrameGapMs,
          freezeCount: this.displayFreezeCount,
          maxFreezeDurationMs: this.displayMaxFreezeDurationMs,
          activeVideoCodec: this.activeNegotiatedVideoCodec || 'VP8'
        };

        this.latestTelemetry = telemetry;

        if (this.onTelemetryCallback) {
          this.onTelemetryCallback(telemetry);
        }

        const metrics: CallQualityMetrics = {
          packetLossRate,
          jitterMs,
          rttMs: rtt,
          audioLevel: inAudioLevel,
          packetsReceived: inPkts,
          packetsLost: inLost
        };

        if (this.onQualityChangeCallback && (quality !== this.currentAudioQuality || inPkts % 10 === 0)) {
          this.currentAudioQuality = quality;
          this.onQualityChangeCallback(quality, metrics);
        }

        // Intelligent Multi-Stat Network Adaptation (Section 2 & 10)
        // Only adapt when multiple confirming metrics prove actual sustained congestion.
        // Never degrade simply due to high RTT when packet loss is 0.
        const isActuallyCongested = !isTransportDisconnected && (
          (videoPacketLossRate > 0.08 && videoPacketsLost > 5) ||
          (packetLossRate > 0.08 && inLost > this.prevPacketsLost + 3) ||
          (packetLossRate > 0.05 && jitterMs > 100 && rtt > 350) ||
          (availableOutgoingBitrateKbps > 0 && availableOutgoingBitrateKbps < 900 && (packetLossRate > 0.03 || videoPacketLossRate > 0.03))
        );

        const isCleanNetwork = !isTransportDisconnected &&
          packetLossRate <= 0.02 &&
          videoPacketLossRate <= 0.02 &&
          jitterMs < 60 &&
          (availableOutgoingBitrateKbps === 0 || availableOutgoingBitrateKbps > 2000);

        if (isActuallyCongested) {
          this.consecutiveCongestedStatsCount++;
          this.consecutiveCleanStatsCount = 0;

          if (this.consecutiveCongestedStatsCount >= 3 && this.currentNetworkAdaptationState === 'normal') {
            // Tier 1 Congestion: Temporarily step down bitrate to relieve network while keeping full resolution
            this.currentNetworkAdaptationState = 'degraded_bitrate';
            const is1080p = this.currentCaptureWidth >= 1920 || this.currentCaptureHeight >= 1080;
            const adaptiveBitrate = is1080p ? 1_800_000 : 1_200_000;
            console.warn(`[WIBBY ADAPTIVE] Sustained congestion detected (${(packetLossRate * 100).toFixed(1)}% loss). Temporarily adapting maxBitrate to ${adaptiveBitrate} bps.`);
            this.applyVideoSenderParameters(undefined, { maxBitrate: adaptiveBitrate }).catch(() => {});
          } else if (this.consecutiveCongestedStatsCount >= 6 && this.currentNetworkAdaptationState === 'degraded_bitrate' && (packetLossRate > 0.15 || videoPacketLossRate > 0.15)) {
            // Tier 2 Severe Congestion: Temporarily scale resolution down slightly to prevent call dropout
            this.currentNetworkAdaptationState = 'degraded_resolution';
            console.warn(`[WIBBY ADAPTIVE] Severe sustained congestion (${(packetLossRate * 100).toFixed(1)}% loss). Temporarily adapting resolution.`);
            const baseScale = this.currentCaptureWidth >= 3840 ? 2.0 : 1.0;
            this.applyVideoSenderParameters(undefined, { maxBitrate: 900_000, scaleResolutionDownBy: baseScale * 1.5 }).catch(() => {});
          }
        } else if (isCleanNetwork) {
          this.consecutiveCleanStatsCount++;
          this.consecutiveCongestedStatsCount = 0;

          // When network recovers cleanly for 3 consecutive seconds: AUTOMATICALLY RESTORE HIGH QUALITY!
          if (this.currentNetworkAdaptationState !== 'normal' && this.consecutiveCleanStatsCount >= 3) {
            console.log('[WIBBY ADAPTIVE] Network conditions improved and stabilized. AUTOMATICALLY RESTORING HIGH-QUALITY VIDEO.');
            this.currentNetworkAdaptationState = 'normal';
            this.applyVideoSenderParameters().catch(() => {});
          }
        } else {
          // Conditions in-between: do not abruptly change state
          this.consecutiveCongestedStatsCount = Math.max(0, this.consecutiveCongestedStatsCount - 1);
          this.consecutiveCleanStatsCount = Math.max(0, this.consecutiveCleanStatsCount - 1);
        }

        // Update lastAudioLevelFromStats for native-mode speaking detection fallback
        this.lastAudioLevelFromStats = inAudioLevel;

        // Autonomous Frozen-Video Recovery Watchdog (Requirement #3 / #11)
        // Guard against false positives: Skip if tab is backgrounded (browser throttles video rendering) or remote camera is disabled
        const isTabVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
        if (
          this.callType === 'video' && 
          this.remoteVideoStream && 
          isTabVisible && 
          !this.isRemoteCameraOff
        ) {
          const videoEl = this.remoteVideoElement || (this.remoteVideoElements.size > 0 ? this.remoteVideoElements.values().next().value : null);
          const liveVideoTrack = this.remoteVideoStream.getVideoTracks().find(t => t.readyState === 'live' && t.enabled && !t.muted);

          if (videoEl && liveVideoTrack) {
            // Guarantee srcObject is bound to remote stream and not stalled
            if (videoEl.srcObject !== this.remoteVideoStream) {
              console.warn('[WIBBY WEBRTC WATCHDOG] remote video srcObject was missing/mismatched. Re-binding stream.');
              videoEl.srcObject = this.remoteVideoStream;
              videoEl.play().catch(() => {});
            } else if (videoEl.paused) {
              videoEl.play().catch(() => {});
            }

            const curTime = videoEl.currentTime;
            const nowTs = Date.now();

            if (this.lastRemoteVideoCurrentTime >= 0 && Math.abs(curTime - this.lastRemoteVideoCurrentTime) < 0.001) {
              const stalledDurationMs = nowTs - this.lastRemoteVideoProgressTimestamp;

              // Tier 1 (3.0s stall): Nudge HTMLVideoElement.play() in case browser suspended playback
              if (stalledDurationMs >= 3000 && (nowTs - this.lastWatchdogRecoveryTimestamp) >= 3000) {
                console.warn(`[WIBBY WEBRTC WATCHDOG] Remote video playback stalled at ${curTime.toFixed(2)}s for ${stalledDurationMs}ms. Kicking video play().`);
                videoEl.play().catch(() => {});
                this.lastWatchdogRecoveryTimestamp = nowTs;
              }

              // Tier 2 (6.0s stall): Full pipeline recovery + request IDR keyframe from sender
              if (stalledDurationMs >= 6000 && (nowTs - this.lastWatchdogRecoveryTimestamp) >= 5000) {
                console.warn(`[WIBBY WEBRTC WATCHDOG] Remote video stalled for ${stalledDurationMs}ms. Triggering recoverVideoPlayback() & keyframe request.`);
                this.recoverVideoPlayback();
                this.sendKeyframe();
                this.lastWatchdogRecoveryTimestamp = nowTs;
              }

              // Tier 3 (10.0s stall): Transport stall check.
              // CRITICAL: NEVER trigger an ICE restart if the transport is connected and healthy!
              if (stalledDurationMs >= 10000 && (nowTs - this.lastWatchdogRecoveryTimestamp) >= 10000) {
                const iceState = this.peerConnection?.iceConnectionState;
                if (iceState === 'disconnected' || iceState === 'failed') {
                  console.error(`[WIBBY WEBRTC WATCHDOG] Remote video frozen for ${stalledDurationMs}ms and transport state is ${iceState}. Triggering attemptIceRestart().`);
                  this.attemptIceRestart();
                } else {
                  console.warn(`[WIBBY WEBRTC WATCHDOG] Remote video playback stalled for ${stalledDurationMs}ms but transport is healthy (${iceState}). Requesting keyframe refresh.`);
                  this.sendKeyframe();
                }
                this.lastWatchdogRecoveryTimestamp = nowTs;
              }
            } else {
              this.lastRemoteVideoCurrentTime = curTime;
              this.lastRemoteVideoProgressTimestamp = nowTs;
            }
          }
        }

        // Throttle verbose RTP stats sample logging to 10 seconds to eliminate main thread lag
        if (!this.lastStatsLogTimestamp || (now - this.lastStatsLogTimestamp >= 10000)) {
          this.lastStatsLogTimestamp = now;
          console.log(
            `[WIBBY RTP STATS] Capture: ${this.currentCaptureWidth}x${this.currentCaptureHeight}@${this.currentCaptureFps}fps | Send: ${sendWidth}x${sendHeight}@${sendFps}fps (${Math.round(sendBitrateMbps * 1000)} kbps, codec: ${this.activeNegotiatedVideoCodec || 'H264/VP8'}) | Recv: ${receiveWidth}x${receiveHeight}@${receiveFps}fps (${Math.round(receiveBitrateMbps * 1000)} kbps, loss: ${(videoPacketLossRate * 100).toFixed(1)}%) | RTT: ${rtt}ms`
          );
        }
      } catch (e) {
        // Silently ignore stats reading errors
      }
    }, 1000); // 1-second sampling as mandated in Section 6
  }

  private stopStatsMonitoring() {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.lastRemoteVideoCurrentTime = -1;
    this.lastRemoteVideoProgressTimestamp = 0;
    this.lastWatchdogRecoveryTimestamp = 0;
    this.consecutiveCongestedStatsCount = 0;
    this.consecutiveCleanStatsCount = 0;
    this.currentNetworkAdaptationState = 'normal';
  }

  /**
   * Check if remote audio stream is actively present and attached
   */
  hasRemoteAudio(): boolean {
    if (!this.remoteStream || !this.remoteAudioElement) return false;
    const tracks = this.remoteStream.getAudioTracks();
    return tracks.length > 0 && tracks[0].readyState === 'live' && !this.remoteAudioElement.paused;
  }

  /**
   * Log comprehensive pipeline diagnostics
   */
  logPipelineDiagnostics(trigger: string): void {
    const pc = this.peerConnection;
    const localTrack = this.localStream?.getAudioTracks()[0];
    const remoteTrack = this.remoteStream?.getAudioTracks()[0];
    const audioEl = this.remoteAudioElement;

    const sender = pc?.getSenders().find(s => s.track?.kind === 'audio');
    const receiver = pc?.getReceivers().find(r => r.track?.kind === 'audio');

    console.log(`[WIBBY WEBRTC PIPELINE DIAGNOSTICS] (${trigger})`, {
      callId: this.currentCallId,
      pcId: this.pcId,
      pcConnectionState: pc?.connectionState,
      pcIceConnectionState: pc?.iceConnectionState,
      pcIceGatheringState: pc?.iceGatheringState,
      pcSignalingState: pc?.signalingState,
      localMic: {
        streamId: this.localStream?.id,
        streamActive: this.localStream?.active,
        trackId: localTrack?.id,
        trackReadyState: localTrack?.readyState,
        trackEnabled: localTrack?.enabled,
        trackMuted: localTrack?.muted
      },
      sender: {
        trackReadyState: sender?.track?.readyState,
        trackEnabled: sender?.track?.enabled
      },
      receiver: {
        trackReadyState: receiver?.track?.readyState,
        trackEnabled: receiver?.track?.enabled,
        trackMuted: receiver?.track?.muted
      },
      remoteStream: {
        streamId: this.remoteStream?.id,
        streamActive: this.remoteStream?.active,
        trackId: remoteTrack?.id,
        trackReadyState: remoteTrack?.readyState,
        trackEnabled: remoteTrack?.enabled,
        trackMuted: remoteTrack?.muted
      },
      remoteAudioElement: {
        exists: !!audioEl,
        paused: audioEl?.paused,
        muted: audioEl?.muted,
        volume: audioEl?.volume,
        readyState: audioEl?.readyState,
        networkState: audioEl?.networkState,
        currentTime: audioEl?.currentTime,
        hasSrcObject: !!audioEl?.srcObject
      }
    });
  }

  /**
   * Toggle local microphone mute
   */
  setMuted(muted: boolean): boolean {
    if (!this.localStream) return false;
    this.localStream.getAudioTracks().forEach(track => {
      track.enabled = !muted;
      console.log(`[WIBBY WEBRTC] Local track ${track.label} enabled=${track.enabled}`);
    });
    return muted;
  }

  /**
   * Clean up PeerConnection without stopping local mic if needed
   */
  private cleanupPeerConnection() {
    this.stopStatsMonitoring();

    if (this.iceDisconnectTimeout) {
      clearTimeout(this.iceDisconnectTimeout);
      this.iceDisconnectTimeout = null;
    }

    if (this.peerConnection) {
      this.peerConnection.onicecandidate = null;
      this.peerConnection.onconnectionstatechange = null;
      this.peerConnection.oniceconnectionstatechange = null;
      this.peerConnection.ontrack = null;
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];
  }

  /**
   * Full cleanup of all microphone tracks, audio elements, and WebRTC resources
   */
  cleanup(): void {
    console.log('[WIBBY WEBRTC] Performing full WebRTC & microphone cleanup...');

    // Phase 10: Ensure screen sharing is stopped first (stops tracks, clears state)
    if (this.isScreenSharing) {
      // Synchronous best-effort teardown — peer connection will be closed below
      this.isScreenSharing = false;
      if (this.screenStream) {
        this.screenStream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        this.screenStream = null;
      }
      this.screenVideoElements.forEach(el => {
        try { el.srcObject = null; } catch {}
      });
      this.screenVideoElements.clear();
      this.preSharingVideoTrack = null;
      this.displayAudioSender = null;
      this.screenVideoSender = null;
      this.remoteScreenTrack = null;
      this.remoteScreenStream = null;
    } else {
      this.screenVideoElements.forEach(el => {
        try { el.srcObject = null; } catch {}
      });
      this.screenVideoElements.clear();
      this.screenVideoSender = null;
      this.remoteScreenTrack = null;
      this.remoteScreenStream = null;
    }

    // 1. Stop all local tracks (mic + camera)
    if (this.localStream) {
      this.localStream.getTracks().forEach(track => {
        try {
          track.stop();
          console.log('[WIBBY WEBRTC] Local track stopped:', track.kind, track.label);
        } catch (e) {
          console.warn('[WIBBY WEBRTC] Error stopping track:', e);
        }
      });
      this.localStream = null;
    }

    // 2. Stop remote audio and video streams
    if (this.remoteStream) {
      this.remoteStream.getTracks().forEach(track => {
        try {
          track.stop();
        } catch {}
      });
      this.remoteStream = null;
    }

    if (this.remoteVideoStream) {
      this.remoteVideoStream.getTracks().forEach(track => {
        try {
          track.stop();
        } catch {}
      });
      this.remoteVideoStream = null;
    }
    this.remoteVideoTrack = null;

    // 3. Reset video elements and display pacing monitor
    this.stopDisplayPacingMonitor();
    this.frameTimestamps = [];
    this.frameIntervals = [];
    this.lastPresentationTime = 0;
    this.totalPresentedFrames = 0;
    this.displayPresentedFps = 0;
    this.displayAvgFrameIntervalMs = 0;
    this.displayFrameIntervalVarianceMs = 0;
    this.displayMaxFrameGapMs = 0;
    this.displayFreezeCount = 0;
    this.displayMaxFreezeDurationMs = 0;
    this.latestTelemetry = null;

    this.localVideoElements.forEach(el => {
      try { el.srcObject = null; } catch {}
    });
    this.localVideoElements.clear();
    this.localVideoElement = null;

    this.remoteVideoElements.forEach(el => {
      try { el.srcObject = null; } catch {}
    });
    this.remoteVideoElements.clear();
    this.remoteVideoElement = null;

    // 4. Remove remote audio elements
    if (this.remoteAudioElement) {
      try {
        this.remoteAudioElement.pause();
        this.remoteAudioElement.srcObject = null;
        if (this.remoteAudioElement.parentNode) {
          this.remoteAudioElement.parentNode.removeChild(this.remoteAudioElement);
        }
      } catch (e) {
        console.warn('[WIBBY WEBRTC] Error removing remote audio element:', e);
      }
      this.remoteAudioElement = null;
    }

    if (this.remoteDisplayAudioElement) {
      try {
        this.remoteDisplayAudioElement.pause();
        this.remoteDisplayAudioElement.srcObject = null;
        if (this.remoteDisplayAudioElement.parentNode) {
          this.remoteDisplayAudioElement.parentNode.removeChild(this.remoteDisplayAudioElement);
        }
      } catch (e) {
        console.warn('[WIBBY WEBRTC] Error removing remote display audio element:', e);
      }
      this.remoteDisplayAudioElement = null;
    }
    this.remoteDisplayAudioTrack = null;
    this.remoteAudioTrack = null;

    // 5. Close PeerConnection
    this.cleanupPeerConnection();

    // 6. Teardown Voice Engine & Web Audio resources
    this.teardownVoiceEngine();

    this.sessionGeneration++;
    this.currentCallId = null;
    this.pcId = null;
    this.sessionId = null;
    this.callType = 'voice';
    this.isCameraOff = false;
    this.isCameraUnavailable = false;

    this.onIceCandidateCallback = null;
    this.onConnectionStateChangeCallback = null;
    this.onIceConnectionStateChangeCallback = null;
    this.onRemoteAudioActiveCallback = null;
    this.onRemoteVideoActiveCallback = null;
    this.onRemoteVideoTrackCallback = null;
    this.onIceRestartNeededCallback = null;
    this.onQualityChangeCallback = null;
    this.currentAudioQuality = 'excellent';
    this.consecutivePoorStatsCount = 0;
    this.consecutiveCongestedStatsCount = 0;
    this.consecutiveCleanStatsCount = 0;
    this.currentNetworkAdaptationState = 'normal';
    this.onScreenSharingEndedCallback = null;
  }
}

export const rtcService = new RTCService();
