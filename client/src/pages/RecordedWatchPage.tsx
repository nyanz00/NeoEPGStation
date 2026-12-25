import ArrowBackOutlined from '@mui/icons-material/ArrowBackOutlined';
import ChatBubbleOutlineOutlined from '@mui/icons-material/ChatBubbleOutlineOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import MenuOutlined from '@mui/icons-material/MenuOutlined';
import Pause from '@mui/icons-material/Pause';
import PlayArrow from '@mui/icons-material/PlayArrow';
import RuleOutlined from '@mui/icons-material/RuleOutlined';
import SubtitlesOutlined from '@mui/icons-material/SubtitlesOutlined';
import Twitter from '@mui/icons-material/Twitter';
import {
    Alert,
    BottomNavigation,
    BottomNavigationAction,
    Box,
    Button,
    CircularProgress,
    Divider,
    FormControl,
    IconButton,
    InputLabel,
    MenuItem,
    Select,
    Stack,
    SvgIcon,
    Tooltip,
    Typography,
    useTheme,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChannelItem, RecordedItem, Rule, VideoSubtitle } from '../../../api';
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createPath, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAppLayout } from '../components/AppLayout';
import { TwitterPanel } from '../components/TwitterPanel';
import { api } from '../core/api/queries';
import { recordedDetailQueryOptions } from '../core/api/recordedDetail';
import {
    createRecordedRelatedSearchOption,
    getRecordedStreamOptions,
    getRecordedStreamURL,
    getRecordedVideoPlayURL,
    loadRecordedSelectStreamSettings,
    saveRecordedSelectStreamSettings,
    type RecordedStreamType,
} from '../core/media/recorded';
import { initialSubtitleIndex, isDanmakuSubtitle, preferredSubtitleIndex } from '../core/media/subtitles';
import { useAppBack } from '../core/navigation';
import { useNotifications } from '../core/notifications/Notifications';
import { withBasePath } from '../core/path';
import { AssCommentCore } from '../core/player/AssCommentCore';
import { type DPlayerTrackSetting, updateDPlayerTrackSettings } from '../core/player/DPlayerUi';
import { CanvasSubtitleRenderer } from '../core/player/CanvasSubtitleRenderer';
import { RecordedPlayerCore, type RecordedPlayerSourceType, type RecordedPlayerState } from '../core/player/RecordedPlayerCore';
import { usePlayerPointerControls } from '../core/player/usePlayerPointerControls';
import { useTouchPlayerControls } from '../core/player/useTouchPlayerControls';
import { RecordedPlaybackTracker, type RecordedPlaybackSample } from '../core/player/RecordedPlaybackTracker';
import type { JikkyoComment } from '../core/player/jikkyoComment';
import { getRecordedCommentPolicy } from '../core/player/recordedCommentPolicy';
import { formatProgramDate, formatProgramTime, programDuration, programGenrePathLabels } from '../core/program';
import { useActiveUser } from '../core/storage/activeUser';
import { useSettings, type WatchDanmakuFrameRateLimit, type WebKitPlaybackMode } from '../core/storage/settings';
import { usePlayerPanelOpen } from '../core/storage/playerPanel';
import { useViewerProfile } from '../core/storage/viewerProfile';

type PanelTab = 'program' | 'rules' | 'comments' | 'twitter';

const PLAY_SUBTITLE_PREVIEW_LOOK_BEHIND = 30;
const PLAY_SUBTITLE_PREVIEW_DURATION = 3 * 60 + PLAY_SUBTITLE_PREVIEW_LOOK_BEHIND;

interface PlayerSource {
    mseAudio?: { index: number; fallback: () => void; rejected: (previous: number) => void; applied: (index: number) => void };
    onStreamReady?: () => void;
    src: string;
    type: RecordedPlayerSourceType;
    enableAribSubtitle: boolean;
    commentsUrl?: string;
    vodSessionId?: string;
}

function createSessionId(): string {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const mdiSeekPaths = {
    rewind30:
        'M19,14V20C19,21.11 18.11,22 17,22H15A2,2 0 0,1 13,20V14A2,2 0 0,1 15,12H17C18.11,12 19,12.9 19,14M15,14V20H17V14H15M11,20C11,21.11 10.1,22 9,22H5V20H9V18H7V16H9V14H5V12H9A2,2 0 0,1 11,14V15.5A1.5,1.5 0 0,1 9.5,17A1.5,1.5 0 0,1 11,18.5V20M12.5,3C17.15,3 21.08,6.03 22.47,10.22L20.1,11C19.05,7.81 16.04,5.5 12.5,5.5C10.54,5.5 8.77,6.22 7.38,7.38L10,10H3V3L5.6,5.6C7.45,4 9.85,3 12.5,3Z',
    rewind10:
        'M12.5,3C17.15,3 21.08,6.03 22.47,10.22L20.1,11C19.05,7.81 16.04,5.5 12.5,5.5C10.54,5.5 8.77,6.22 7.38,7.38L10,10H3V3L5.6,5.6C7.45,4 9.85,3 12.5,3M10,12V22H8V14H6V12H10M18,14V20C18,21.11 17.11,22 16,22H14A2,2 0 0,1 12,20V14A2,2 0 0,1 14,12H16C17.11,12 18,12.9 18,14M14,14V20H16V14H14Z',
    forward10:
        'M10,12V22H8V14H6V12H10M18,14V20C18,21.11 17.11,22 16,22H14A2,2 0 0,1 12,20V14A2,2 0 0,1 14,12H16C17.11,12 18,12.9 18,14M14,14V20H16V14H14M11.5,3C14.15,3 16.55,4 18.4,5.6L21,3V10H14L16.62,7.38C15.23,6.22 13.46,5.5 11.5,5.5C7.96,5.5 4.95,7.81 3.9,11L1.53,10.22C2.92,6.03 6.85,3 11.5,3Z',
    forward30:
        'M11.5,3C6.85,3 2.92,6.03 1.53,10.22L3.9,11C4.95,7.81 7.96,5.5 11.5,5.5C13.46,5.5 15.23,6.22 16.62,7.38L14,10H21V3L18.4,5.6C16.55,4 14.15,3 11.5,3M19,14V20C19,21.11 18.11,22 17,22H15A2,2 0 0,1 13,20V14A2,2 0 0,1 15,12H17C18.11,12 19,12.9 19,14M15,14V20H17V14H15M11,20C11,21.11 10.1,22 9,22H5V20H9V18H7V16H9V14H5V12H9A2,2 0 0,1 11,14V15.5A1.5,1.5 0 0,1 9.5,17A1.5,1.5 0 0,1 11,18.5V20Z',
} as const;

function MdiSeekIcon({ path }: { path: string }): ReactNode {
    return (
        <SvgIcon viewBox="0 0 24 24">
            <path d={path} />
        </SvgIcon>
    );
}

function isNicoJkSubtitle(subtitle: VideoSubtitle | undefined): boolean {
    if (subtitle === undefined) return false;
    return isDanmakuSubtitle(subtitle);
}

function RecordedPlayer({
    source,
    playAudioIndex,
    subtitleText,
    subtitleIsNicoJk,
    danmakuSubtitleText,
    subtitleDanmaku,
    commentSubtitleIndex,
    forceSubtitleStroke,
    danmakuHighRefreshRate,
    danmakuFrameRateLimit,
    webkitPlaybackMode,
    persistentBottomControls,
    showVolumePercent,
    trackSettings,
    volumeBoostEnabled,
    volumeBoostMaxPercent,
    onCommentsChange,
    onCommentPositionChange,
    onCommentsReset,
    onCommentStatus,
    onControlsVisibilityChange,
    onVideoReady,
    startPosition,
    resumePlaying,
    sessionIdentity,
    qualityOptions,
    selectedQualityIndex,
    onQualityChange,
    playbackBlocked,
    children,
}: {
    source: PlayerSource;
    playAudioIndex?: number;
    subtitleText: string | null;
    subtitleIsNicoJk: boolean;
    danmakuSubtitleText: string | null;
    subtitleDanmaku: boolean;
    commentSubtitleIndex: number | null;
    forceSubtitleStroke: boolean;
    danmakuHighRefreshRate: boolean;
    danmakuFrameRateLimit: WatchDanmakuFrameRateLimit;
    webkitPlaybackMode: WebKitPlaybackMode;
    persistentBottomControls: boolean;
    showVolumePercent: boolean;
    trackSettings: DPlayerTrackSetting[];
    volumeBoostEnabled: boolean;
    volumeBoostMaxPercent: number;
    onCommentsChange: (comments: JikkyoComment[]) => void;
    onCommentPositionChange: (nextCommentIndex: number) => void;
    onCommentsReset: () => void;
    onCommentStatus: (detail: string) => void;
    onControlsVisibilityChange: (visible: boolean) => void;
    onVideoReady: (video: HTMLVideoElement | null) => void;
    startPosition: number | null;
    resumePlaying: boolean;
    sessionIdentity: string;
    qualityOptions?: Array<{ index: number; name: string }>;
    selectedQualityIndex?: number;
    onQualityChange?: (index: number) => void;
    playbackBlocked: boolean;
    children: ReactNode;
}): ReactNode {
    const theme = useTheme();
    const container = useRef<HTMLDivElement | null>(null);
    const coreRef = useRef<RecordedPlayerCore | null>(null);
    const rendererRef = useRef(new CanvasSubtitleRenderer());
    const assCommentRef = useRef<{ core: AssCommentCore; mode: 'danmaku' | 'subtitle'; video: HTMLVideoElement; subtitleIndex: number } | null>(null);
    const [video, setVideo] = useState<HTMLVideoElement | null>(null);
    const [controlsVisible, setControlsVisible] = useState(true);
    const [controlsPortal, setControlsPortal] = useState<HTMLElement | null>(null);
    const [paused, setPaused] = useState(true);
    const [state, setState] = useState<RecordedPlayerState>({ isLoading: true, isBuffering: false, loadingText: 'プレイヤーを初期化中...' });
    const playbackBlockedRef = useRef(playbackBlocked);
    const playbackResumeRef = useRef(resumePlaying);
    const qualityChangeRef = useRef(onQualityChange);
    useLayoutEffect(() => {
        qualityChangeRef.current = onQualityChange;
    }, [onQualityChange]);
    playbackBlockedRef.current = playbackBlocked;
    const showPlayerControls = useCallback((): void => {
        setControlsVisible(true);
        coreRef.current?.showControls();
    }, []);
    const hidePlayerControls = useCallback((): void => {
        setControlsVisible(false);
        coreRef.current?.hideControls();
    }, []);
    const activatePlayerAudio = useCallback((): void => coreRef.current?.activateAudio(), []);
    const touchControls = useTouchPlayerControls(controlsVisible, showPlayerControls, hidePlayerControls, activatePlayerAudio);
    const { handlePointerMove, handlePointerLeave, handleControlsVisibilityChange } = usePlayerPointerControls(
        persistentBottomControls,
        showPlayerControls,
        setControlsVisible,
        onControlsVisibilityChange,
    );

    useLayoutEffect(() => {
        if (container.current === null) return;
        const sessionUrl = source.vodSessionId === undefined ? null : withBasePath(`/api/streams/recorded/vodhls/sessions/${encodeURIComponent(source.vodSessionId)}`);
        let released = false;
        const keepSession = (): void => {
            if (sessionUrl === null || released) return;
            void fetch(sessionUrl, { method: 'PUT', keepalive: true }).catch(() => {});
        };
        const releaseSession = (): void => {
            if (sessionUrl === null || released) return;
            released = true;
            void fetch(sessionUrl, { method: 'DELETE', keepalive: true }).catch(() => {});
        };
        const handlePageHide = (event: PageTransitionEvent): void => {
            if (!event.persisted) releaseSession();
        };
        const keepTimer = sessionUrl === null ? null : window.setInterval(keepSession, 10_000);
        window.addEventListener('pagehide', handlePageHide);
        setVideo(null);
        rendererRef.current.clear();
        onCommentsReset();
        const audioEvents = new AbortController();
        const core = new RecordedPlayerCore({
            container: container.current,
            src: source.src,
            mseAudio: source.mseAudio && { ...source.mseAudio, position: startPosition ?? 0 },
            type: source.type,
            enableAribSubtitle: source.enableAribSubtitle,
            enableDanmaku: subtitleDanmaku,
            forceSubtitleStroke,
            danmakuHighRefreshRate,
            danmakuFrameRateLimit,
            volumeBoostEnabled,
            volumeBoostMaxPercent,
            webkitPlaybackMode,
            themeColor: theme.palette.primary.main,
            commentsUrl: source.commentsUrl,
            qualityOptions,
            selectedQualityIndex,
            onQualityChange: index => qualityChangeRef.current?.(index),
            autoplay: resumePlaying && !playbackBlockedRef.current,
            onReady: (nextVideo, restartState) => {
                if (source.onStreamReady) {
                    if (nextVideo.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) source.onStreamReady();
                    else nextVideo.addEventListener('canplay', source.onStreamReady, { once: true, signal: audioEvents.signal });
                }
                const position = restartState?.position ?? startPosition;
                playbackResumeRef.current = restartState === undefined ? resumePlaying : !restartState.paused;
                setVideo(nextVideo);
                setPaused(nextVideo.paused);
                onVideoReady(nextVideo);
                const restorePlayback = (): void => {
                    if (position !== null && Number.isFinite(position) && Number.isFinite(nextVideo.duration)) nextVideo.currentTime = Math.min(position, nextVideo.duration);
                    if (!playbackResumeRef.current || playbackBlockedRef.current) nextVideo.pause();
                };
                if (nextVideo.readyState >= HTMLMediaElement.HAVE_METADATA) restorePlayback();
                else nextVideo.addEventListener('loadedmetadata', restorePlayback, { once: true });
            },
            onStateChange: setState,
            onCommentsChange,
            onCommentPositionChange,
            onCommentStatus,
            onControlsVisibilityChange: handleControlsVisibilityChange,
            onControlsPortalReady: setControlsPortal,
            onError: error => console.error('[RecordedWatch]', error),
        });
        coreRef.current = core;
        void core.init();
        return () => {
            audioEvents.abort();
            onVideoReady(null);
            coreRef.current = null;
            rendererRef.current.clear();
            assCommentRef.current?.core.destroy();
            assCommentRef.current = null;
            core.destroy();
            if (keepTimer !== null) window.clearInterval(keepTimer);
            window.removeEventListener('pagehide', handlePageHide);
            releaseSession();
        };
    }, [
        forceSubtitleStroke,
        danmakuHighRefreshRate,
        danmakuFrameRateLimit,
        webkitPlaybackMode,
        onCommentsChange,
        onCommentPositionChange,
        onCommentStatus,
        onCommentsReset,
        handleControlsVisibilityChange,
        onVideoReady,
        qualityOptions,
        resumePlaying,
        selectedQualityIndex,
        sessionIdentity,
        source,
        startPosition,
        subtitleDanmaku,
        theme.palette.primary.main,
        volumeBoostEnabled,
        volumeBoostMaxPercent,
    ]);

    useEffect(() => {
        if (playAudioIndex !== undefined) coreRef.current?.setAudioTrack(playAudioIndex);
    }, [playAudioIndex, video]);

    useEffect(() => {
        if (container.current === null || controlsPortal === null) return;
        updateDPlayerTrackSettings(container.current, trackSettings);
    }, [controlsPortal, trackSettings]);

    useEffect(() => {
        if (video === null) return;
        if (playbackBlocked) {
            const keepPaused = (): void => video.pause();
            video.pause();
            video.addEventListener('play', keepPaused);
            return () => video.removeEventListener('play', keepPaused);
        }
        if (playbackResumeRef.current) void video.play().catch(error => console.error('[RecordedWatch:play]', error));
    }, [playbackBlocked, resumePlaying, video]);

    useEffect(() => {
        if (video === null) return;
        const handlePlay = (): void => setPaused(false);
        const handlePause = (): void => setPaused(true);
        video.addEventListener('play', handlePlay);
        video.addEventListener('pause', handlePause);
        setPaused(video.paused);
        return () => {
            video.removeEventListener('play', handlePlay);
            video.removeEventListener('pause', handlePause);
        };
    }, [video]);

    useEffect(() => {
        if (video === null || subtitleText === null) {
            rendererRef.current.clear();

            return;
        }

        // Ordinary captions and the optional danmaku track can be shown together.
        void rendererRef.current.setSubtitle(video, subtitleText, subtitleIsNicoJk).catch(error => console.error('[RecordedWatch:subtitles]', error));
    }, [subtitleIsNicoJk, subtitleText, video]);

    const assCommentMode = subtitleDanmaku ? 'danmaku' : subtitleIsNicoJk ? 'subtitle' : null;
    const commentAss = assCommentMode === 'danmaku' ? danmakuSubtitleText : assCommentMode === 'subtitle' ? subtitleText : null;
    useEffect(() => {
        const current = assCommentRef.current;
        if (video === null || video !== coreRef.current?.getVideoElement() || assCommentMode === null || commentAss === null || commentSubtitleIndex === null) {
            if (current === null) return;
            current.core.destroy();
            assCommentRef.current = null;
            coreRef.current?.clearDanmaku();
            onCommentsReset();

            return;
        }

        if (current !== null && current.mode === assCommentMode && current.video === video && current.subtitleIndex === commentSubtitleIndex) {
            current.core.updateAss(commentAss);

            return;
        }

        current?.core.destroy();
        coreRef.current?.clearDanmaku();
        onCommentsReset();
        const comments = new AssCommentCore({
            ass: commentAss,
            video,
            onComment: assCommentMode === 'danmaku' ? comment => coreRef.current?.drawDanmaku(comment) : () => {},
            onCommentsChange,
            onPositionChange: onCommentPositionChange,
            getDisplayTime: assCommentMode === 'danmaku' ? (comment, originalTime) => coreRef.current?.getDanmakuDisplayTime(comment, originalTime) ?? originalTime : undefined,
            onReset:
                assCommentMode === 'danmaku'
                    ? () => {
                          coreRef.current?.clearDanmaku();
                      }
                    : undefined,
        });
        assCommentRef.current = { core: comments, mode: assCommentMode, video, subtitleIndex: commentSubtitleIndex };
        comments.start();
    }, [assCommentMode, commentAss, commentSubtitleIndex, onCommentPositionChange, onCommentsChange, onCommentsReset, video]);

    const seekBy = (seconds: number): void => {
        if (video === null) return;
        const duration = Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY;
        video.currentTime = Math.min(Math.max(video.currentTime + seconds, 0), duration);
        showPlayerControls();
    };
    const togglePlay = (): void => {
        if (video === null) return;
        if (video.paused) void video.play().catch(error => console.error('[RecordedWatch:play]', error));
        else video.pause();
        showPlayerControls();
    };

    return (
        <Box
            {...touchControls}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            sx={{
                position: 'relative',
                width: '100%',
                height: { xs: 'auto', lg: '100%' },
                aspectRatio: { xs: persistentBottomControls ? 'auto' : '16 / 9', lg: 'auto' },
                minHeight: { xs: persistentBottomControls ? 'calc(100vw * 9 / 16 + 56px)' : undefined, lg: 0 },
                bgcolor: '#000',
                overflow: 'hidden',
                '& .recorded-dplayer': { position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 1 },
                '& .recorded-dplayer.dplayer': { width: '100%', height: '100%', bgcolor: 'transparent' },
                '& .recorded-dplayer .dplayer-video-wrap': { bgcolor: '#000 !important' },
                '& .recorded-dplayer .dplayer-video-wrap-aspect, & .recorded-dplayer video': { width: '100%', height: '100%' },
                '& .recorded-dplayer video': { objectFit: 'contain', opacity: '1 !important' },
                // DPlayer's WebGL danmaku renderer composites the video into
                // its own canvas and makes the native video transparent.
                // A subtitle canvas inserted immediately after the video would
                // otherwise remain behind that opaque composite canvas, so
                // keep subtitle layers above danmaku while leaving controls
                // above them. The native video remains visible underneath as a
                // fallback while the WebGL canvas is resized.
                '& .recorded-dplayer .dplayer-danmaku': { zIndex: 2 },
                '& .recorded-dplayer .neo-player-arib-canvas': { zIndex: 3 },
                '& .recorded-dplayer .neo-player-ass-canvas': {
                    zIndex: 3,
                    pointerEvents: 'none',
                },
                '& .recorded-dplayer .dplayer-controller-mask, & .recorded-dplayer .dplayer-controller, & .recorded-dplayer .dplayer-bezel, & .recorded-dplayer .dplayer-setting-box, & .recorded-dplayer .dplayer-comment-setting-box, & .recorded-dplayer .dplayer-notice':
                    {
                        zIndex: 4,
                    },
                '& .recorded-dplayer .dplayer-setting-box, & .recorded-dplayer .dplayer-comment-setting-box': {
                    zIndex: 8,
                },
                '& .recorded-dplayer .neo-player-track-settings': {
                    borderBottom: '1px solid rgba(255,255,255,.15)',
                    pb: 0.5,
                    mb: 0.5,
                },
                '& .recorded-dplayer .neo-player-track-setting': {
                    display: 'block',
                    px: 1.25,
                    py: 0.5,
                    color: '#eee',
                },
                '& .recorded-dplayer .neo-player-track-setting-label': {
                    display: 'block',
                    mb: 0.35,
                    fontSize: 12,
                    lineHeight: 1.2,
                },
                '& .recorded-dplayer .neo-player-track-setting-select': {
                    width: '100%',
                    height: 32,
                    px: 0.75,
                    border: '1px solid rgba(255,255,255,.35)',
                    borderRadius: 0.75,
                    color: '#eee',
                    bgcolor: 'rgba(0,0,0,.38)',
                    font: 'inherit',
                    fontSize: 12,
                },
                '& .recorded-dplayer .neo-player-track-setting-select option': {
                    color: '#fff',
                    bgcolor: '#1c1c1c',
                },
                '& .recorded-dplayer .dplayer-controller-mask': {
                    height: '82px !important',
                    background: 'linear-gradient(to top, rgba(0,0,0,.86), transparent) !important',
                },
                '& .recorded-dplayer .dplayer-controller': { bottom: '0 !important', px: { xs: '8px !important', sm: '16px !important' }, pb: '10px !important' },
                '& .recorded-dplayer .dplayer-comment-box, & .recorded-dplayer .dplayer-comment': { display: 'none !important' },
                '& .recorded-dplayer.dplayer-mobile .dplayer-mobile-icon-wrap': { display: 'none !important' },
                '& .recorded-dplayer [data-dplayer-custom-control="mobile-volume"]': { display: 'none' },
                '& .recorded-dplayer.dplayer-mobile [data-dplayer-custom-control="mobile-volume"]': { display: 'inline-block' },
                '& .recorded-dplayer .neo-player-central-controls-host': {
                    position: 'absolute',
                    inset: persistentBottomControls ? '0 0 56px' : 0,
                    zIndex: 6,
                    pointerEvents: 'none',
                },
                ...(persistentBottomControls
                    ? {
                          '& .recorded-dplayer .dplayer-video-wrap': {
                              height: 'calc(100% - 56px) !important',
                          },
                          '& .recorded-dplayer .dplayer-video-wrap-aspect': {
                              height: '100% !important',
                          },
                          '& .recorded-dplayer .dplayer-controller-mask': {
                              height: '56px !important',
                              bottom: '0 !important',
                              opacity: '1 !important',
                              background: '#10151b !important',
                          },
                          '& .recorded-dplayer .dplayer-controller': {
                              bottom: '0 !important',
                              height: '56px !important',
                              opacity: '1 !important',
                              visibility: 'visible !important',
                              transform: 'none !important',
                              background: '#10151b !important',
                          },
                          '& .recorded-dplayer.dplayer-hide-controller .dplayer-controller, & .recorded-dplayer.dplayer-hide-controller .dplayer-controller-mask': {
                              opacity: '1 !important',
                              visibility: 'visible !important',
                              transform: 'none !important',
                          },
                      }
                    : {}),
                '& .recorded-dplayer .neo-player-volume-percent': {
                    display: showVolumePercent ? 'inline-flex' : 'none',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    minWidth: 28,
                    mx: 0.25,
                    verticalAlign: 'middle',
                    color: '#fff',
                    fontSize: 10,
                    lineHeight: 1,
                    textAlign: 'center',
                    pointerEvents: 'none',
                },
                '& .recorded-dplayer .dplayer-volume': {
                    marginLeft: showVolumePercent ? '-13px' : 0,
                },
                '@media (max-width: 600px) and (orientation: portrait)': {
                    '& .recorded-dplayer.dplayer-mobile .dplayer-controller': {
                        paddingLeft: '6px !important',
                        paddingRight: '6px !important',
                    },
                    '& .recorded-dplayer.dplayer-mobile .dplayer-icons-right': {
                        right: '4px !important',
                    },
                    '& .recorded-dplayer.dplayer-mobile .dplayer-bar-wrap': {
                        left: '6px !important',
                        right: '6px !important',
                        width: 'auto !important',
                    },
                    '& .recorded-dplayer.dplayer-mobile .dplayer-icons-left .dplayer-icon, & .recorded-dplayer.dplayer-mobile .dplayer-icons-right .dplayer-icon': {
                        width: 'clamp(29px, 8.6vw, 34px) !important',
                        padding: 'clamp(4px, 1.5vw, 6px) !important',
                    },
                    '& .recorded-dplayer.dplayer-mobile .dplayer-time': {
                        fontSize: 'clamp(10px, 3vw, 12px)',
                        whiteSpace: 'nowrap',
                    },
                    '& .recorded-dplayer.dplayer-mobile .neo-player-volume-percent': {
                        display: 'none !important',
                    },
                    '& .recorded-dplayer.dplayer-mobile .dplayer-volume': {
                        marginLeft: '0 !important',
                    },
                },
            }}
        >
            {(state.isLoading || state.isBuffering || playbackBlocked) && (
                <Box
                    sx={{
                        position: 'absolute',
                        inset: persistentBottomControls ? '0 0 56px' : 0,
                        zIndex: 5,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 1.25,
                        color: '#fff',
                        background: 'radial-gradient(circle, rgba(27,36,48,.62), rgba(0,0,0,.9))',
                    }}
                >
                    <CircularProgress size={46} thickness={4.5} sx={{ color: '#fff' }} />
                    <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {playbackBlocked ? '字幕を抽出中…' : state.loadingText}
                    </Typography>
                </Box>
            )}
            <Box ref={container} className={`recorded-dplayer${persistentBottomControls ? ' neo-player-persistent-bottom-controls' : ''}`} />
            {controlsPortal !== null &&
                createPortal(
                    <Stack
                        data-player-control-ui
                        direction="row"
                        spacing={0}
                        onPointerDown={event => event.stopPropagation()}
                        onClick={event => event.stopPropagation()}
                        sx={{
                            position: 'absolute',
                            top: '50%',
                            left: '50%',
                            zIndex: 6,
                            alignItems: 'center',
                            transform: 'translate(-50%, -50%)',
                            opacity: !state.isLoading && !state.isBuffering && !playbackBlocked && controlsVisible ? 1 : 0,
                            pointerEvents: !state.isLoading && !state.isBuffering && !playbackBlocked && controlsVisible ? 'auto' : 'none',
                            transition: 'opacity 120ms ease',
                            color: '#fff',
                            '& .MuiIconButton-root': {
                                color: 'inherit',
                                filter: 'drop-shadow(0 2px 4px rgba(0,0,0,.95))',
                            },
                            '& .seek-button': {
                                width: { xs: 50, sm: 62 },
                                height: { xs: 50, sm: 62 },
                                mx: { xs: 1, sm: 3 },
                                '& .MuiSvgIcon-root': { fontSize: { xs: 40, sm: 50 } },
                            },
                        }}
                    >
                        <IconButton className="seek-button" title="30秒戻す" aria-label="30秒戻す" onClick={() => seekBy(-30)}>
                            <MdiSeekIcon path={mdiSeekPaths.rewind30} />
                        </IconButton>
                        <IconButton className="seek-button" title="10秒戻す" aria-label="10秒戻す" onClick={() => seekBy(-10)}>
                            <MdiSeekIcon path={mdiSeekPaths.rewind10} />
                        </IconButton>
                        <IconButton
                            title={paused ? '再生' : '一時停止'}
                            aria-label={paused ? '再生' : '一時停止'}
                            onClick={togglePlay}
                            disabled={state.isLoading || state.isBuffering || playbackBlocked}
                            sx={{ width: { xs: 58, sm: 68 }, height: { xs: 58, sm: 68 }, mx: { xs: 0.75, sm: 2.5 } }}
                        >
                            {paused ? <PlayArrow sx={{ fontSize: { xs: 46, sm: 60 } }} /> : <Pause sx={{ fontSize: { xs: 46, sm: 60 } }} />}
                        </IconButton>
                        <IconButton className="seek-button" title="10秒送る" aria-label="10秒送る" onClick={() => seekBy(10)}>
                            <MdiSeekIcon path={mdiSeekPaths.forward10} />
                        </IconButton>
                        <IconButton className="seek-button" title="30秒送る" aria-label="30秒送る" onClick={() => seekBy(30)}>
                            <MdiSeekIcon path={mdiSeekPaths.forward30} />
                        </IconButton>
                    </Stack>,
                    controlsPortal,
                )}
            {children}
        </Box>
    );
}

function ProgramPanel({ item, channel }: { item: RecordedItem; channel: ChannelItem | undefined }): ReactNode {
    const genres = programGenrePathLabels(item);
    return (
        <Stack spacing={1.5} sx={{ p: { xs: 1.75, sm: 2 } }}>
            <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
                {channel?.hasLogoData === true && (
                    <Box component="img" src={withBasePath(`/api/channels/${channel.id}/logo`)} alt="" sx={{ width: 62, height: 38, objectFit: 'contain', flex: '0 0 auto' }} />
                )}
                <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 800 }}>{channel?.name ?? item.channelId.toString(10)}</Typography>
                    <Typography variant="caption" color="text.secondary">
                        録画済み
                    </Typography>
                </Box>
            </Stack>
            <Box>
                <Typography variant="h6" sx={{ fontWeight: 850, lineHeight: 1.45 }}>
                    {item.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    {formatProgramDate(item.startAt)} - {formatProgramTime(item.endAt)}（{programDuration(item)}分）
                </Typography>
            </Box>
            {item.description !== undefined && (
                <Typography variant="body2" sx={{ lineHeight: 1.75, whiteSpace: 'pre-wrap' }}>
                    {item.description}
                </Typography>
            )}
            {genres.length > 0 && (
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
                    {genres.map((genre, index) => (
                        <Box key={`${index.toString(10)}-${genre}`} sx={{ px: 1, py: 0.35, borderRadius: 1, bgcolor: 'action.selected' }}>
                            <Typography variant="caption" sx={{ fontWeight: 700 }}>
                                {genre}
                            </Typography>
                        </Box>
                    ))}
                </Stack>
            )}
            {item.extended !== undefined && (
                <Box sx={{ pt: 0.5 }}>
                    <Typography sx={{ mb: 0.75, fontWeight: 800 }}>番組内容</Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.75, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        {item.extended}
                    </Typography>
                </Box>
            )}
        </Stack>
    );
}

function RulePanel({
    rule,
    searchKeyword,
    records,
    currentId,
    onSelect,
}: {
    rule: Rule | undefined;
    searchKeyword: string | undefined;
    records: RecordedItem[];
    currentId: number;
    onSelect: (recordedId: number) => void;
}): ReactNode {
    const conditionLabel =
        rule !== undefined
            ? `ルール「${rule.searchOption.keyword?.trim() || `#${rule.id.toString(10)}`}」`
            : searchKeyword !== undefined && searchKeyword.trim().length > 0
              ? `検索ワード「${searchKeyword.trim()}」`
              : '関連する録画';
    return (
        <Stack spacing={1.25} sx={{ p: 1.5 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <RuleOutlined />
                <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 800 }}>
                        {rule?.searchOption.keyword?.trim() || searchKeyword || (rule === undefined ? '関連する録画' : `ルール #${rule.id.toString(10)}`)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                        {conditionLabel}・{records.length.toLocaleString('ja-JP')} 件
                    </Typography>
                </Box>
            </Stack>
            <Divider />
            {records.length === 0 ? (
                <Typography color="text.secondary" sx={{ py: 5, textAlign: 'center' }}>
                    searchと同じ条件に一致する録画は見つかりませんでした。
                </Typography>
            ) : (
                <Stack spacing={0.75}>
                    {records.map(record => (
                        <Box
                            component="button"
                            type="button"
                            key={record.id}
                            onClick={() => onSelect(record.id)}
                            sx={{
                                width: '100%',
                                minHeight: 72,
                                display: 'flex',
                                alignItems: 'stretch',
                                appearance: 'none',
                                p: 0,
                                color: 'text.primary',
                                bgcolor: record.id === currentId ? 'action.selected' : 'background.default',
                                border: 1,
                                borderColor: record.id === currentId ? 'primary.main' : 'divider',
                                borderRadius: 1,
                                overflow: 'hidden',
                                textAlign: 'left',
                                cursor: 'pointer',
                                '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' },
                            }}
                        >
                            {record.thumbnails?.[0] !== undefined && (
                                <Box
                                    component="img"
                                    src={withBasePath(`/api/thumbnails/${record.thumbnails[0]}`)}
                                    alt=""
                                    sx={{ width: 112, objectFit: 'cover', flex: '0 0 auto' }}
                                />
                            )}
                            <Box sx={{ minWidth: 0, flex: 1, px: 1.25, py: 0.9 }}>
                                <Tooltip
                                    title={record.name}
                                    placement="left"
                                    arrow
                                    enterDelay={500}
                                    enterNextDelay={500}
                                    slotProps={{ tooltip: { sx: { maxWidth: 360, fontSize: '0.875rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } } }}
                                >
                                    <Typography noWrap sx={{ fontWeight: 750 }}>
                                        {record.name}
                                    </Typography>
                                </Tooltip>
                                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                                    {formatProgramDate(record.startAt)} - {formatProgramTime(record.endAt)}（{programDuration(record)}分）
                                </Typography>
                                {record.description !== undefined && (
                                    <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block', mt: 0.2 }}>
                                        {record.description}
                                    </Typography>
                                )}
                            </Box>
                        </Box>
                    ))}
                </Stack>
            )}
        </Stack>
    );
}

function commentTime(comment: JikkyoComment): string {
    if (comment.postedAt > 0) return new Date(comment.postedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const seconds = Math.max(0, Math.round((comment.vpos ?? 0) / 100));
    const minutes = Math.floor(seconds / 60);
    return `${minutes.toString(10).padStart(2, '0')}:${(seconds % 60).toString(10).padStart(2, '0')}`;
}

function CommentPanel({
    comments,
    status,
    listRef,
    autoFollow,
    onScroll,
    onReturnToCurrent,
    subtitleError,
    commentCountKnown,
}: {
    comments: JikkyoComment[];
    status: string;
    listRef: RefObject<HTMLDivElement | null>;
    autoFollow: boolean;
    onScroll: (list: HTMLDivElement) => void;
    onReturnToCurrent: () => void;
    subtitleError?: { message: string; onRetry: () => void };
    commentCountKnown: boolean;
}): ReactNode {
    return (
        <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <Stack component="header" direction="row" spacing={1} sx={{ p: 1.5, flexShrink: 0, alignItems: 'center' }}>
                <ChatBubbleOutlineOutlined />
                <Typography variant="h6" sx={{ fontWeight: 800 }}>
                    {commentCountKnown ? `コメント (${comments.length.toLocaleString('ja-JP')})` : 'コメント'}
                </Typography>
            </Stack>
            <Box ref={listRef} onScroll={event => onScroll(event.currentTarget)} sx={{ minHeight: 0, flex: 1, overflowY: 'auto', px: 1.5, pb: 1.5 }}>
                {subtitleError && (
                    <Alert
                        severity="error"
                        sx={{ mb: 1.5 }}
                        action={
                            <Button color="inherit" size="small" onClick={subtitleError.onRetry}>
                                再試行
                            </Button>
                        }
                    >
                        {subtitleError.message}
                    </Alert>
                )}
                {!autoFollow && comments.length > 0 && (
                    <Button fullWidth size="small" variant="contained" onClick={onReturnToCurrent} sx={{ position: 'sticky', top: 0, zIndex: 2, mb: 1.25 }}>
                        現在位置に戻る
                    </Button>
                )}
                {comments.length === 0 ? (
                    <Typography color="text.secondary" sx={{ py: 5, textAlign: 'center', whiteSpace: 'pre-wrap' }}>
                        {subtitleError ? null : status}
                    </Typography>
                ) : (
                    <Stack spacing={0.85}>
                        {comments.map((comment, index) => (
                            <Stack
                                key={`${comment.id.toString(10)}-${comment.postedAt.toString(10)}-${index.toString(10)}`}
                                data-comment-index={index}
                                direction="row"
                                spacing={1}
                                sx={{
                                    alignItems: 'flex-start',
                                    contentVisibility: 'auto',
                                    containIntrinsicSize: '28px',
                                }}
                            >
                                <Typography sx={{ minWidth: 0, flex: 1, lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>{comment.text}</Typography>
                                <Typography variant="caption" color="text.secondary" sx={{ pt: 0.2, flex: '0 0 auto' }}>
                                    {commentTime(comment)}
                                </Typography>
                            </Stack>
                        ))}
                    </Stack>
                )}
            </Box>
        </Box>
    );
}

function SubtitlePanel({
    subtitles,
    selectedIndex,
    preparingIndex,
    enabled,
    onSelect,
}: {
    subtitles: VideoSubtitle[];
    selectedIndex: number | null;
    preparingIndex: number | 'none' | null;
    enabled: boolean;
    onSelect: (index: number | null) => void;
}): ReactNode {
    const entries: Array<{ key: string; index: number | null; title: string; detail: string }> = [
        { key: 'none', index: null, title: '字幕なし', detail: '字幕を焼き込まずに再生します' },
        ...subtitles.map(subtitle => ({
            key: subtitle.subtitleIndex.toString(10),
            index: subtitle.subtitleIndex,
            title: subtitle.displayName,
            detail: [subtitle.language, subtitle.codecName, subtitle.isDefault ? 'デフォルト' : undefined, subtitle.isForced ? '強制字幕' : undefined]
                .filter((value): value is string => value !== undefined && value.length > 0)
                .join(' / '),
        })),
    ];
    return (
        <Box sx={{ height: '100%', overflowY: 'auto', p: 1.5 }}>
            <Stack direction="row" spacing={1} sx={{ mb: 1.5, alignItems: 'center' }}>
                <SubtitlesOutlined />
                <Typography variant="h6" sx={{ fontWeight: 800 }}>
                    字幕
                </Typography>
            </Stack>
            {!enabled && (
                <Typography color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>
                    TS STREAMINGの字幕は映像内字幕として再生されます。
                </Typography>
            )}
            {enabled && subtitles.length === 0 && (
                <Typography color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>
                    この録画ファイルには切り替え可能な字幕がありません。
                </Typography>
            )}
            {enabled && (
                <Stack spacing={0.75}>
                    {entries.map(entry => {
                        const selected = selectedIndex === entry.index;
                        const preparing = preparingIndex === (entry.index ?? 'none');
                        return (
                            <Box
                                component="button"
                                type="button"
                                key={entry.key}
                                disabled={preparingIndex !== null}
                                onClick={() => onSelect(entry.index)}
                                sx={{
                                    width: '100%',
                                    minHeight: 54,
                                    px: 1.25,
                                    py: 0.75,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 1,
                                    color: 'text.primary',
                                    bgcolor: selected ? 'action.selected' : 'background.default',
                                    border: 1,
                                    borderColor: selected ? 'primary.main' : 'divider',
                                    borderRadius: 1.5,
                                    cursor: preparingIndex === null ? 'pointer' : 'default',
                                    textAlign: 'left',
                                    font: 'inherit',
                                    '&:hover': { bgcolor: preparingIndex === null ? 'action.hover' : undefined },
                                    '&:disabled': { opacity: 0.72 },
                                }}
                            >
                                <SubtitlesOutlined color={selected ? 'primary' : 'inherit'} />
                                <Box sx={{ minWidth: 0, flex: 1 }}>
                                    <Typography sx={{ fontWeight: 750 }} noWrap>
                                        {entry.title}
                                    </Typography>
                                    {entry.detail.length > 0 && (
                                        <Typography variant="caption" color="text.secondary" noWrap>
                                            {entry.detail}
                                        </Typography>
                                    )}
                                </Box>
                                {preparing && <CircularProgress size={22} />}
                            </Box>
                        );
                    })}
                </Stack>
            )}
        </Box>
    );
}

export function RecordedWatchPage(): ReactNode {
    const navigate = useNavigate();
    const location = useLocation();
    const [params, setParams] = useSearchParams();
    const settings = useSettings();
    const activeUser = useActiveUser();
    const viewerProfile = useViewerProfile();
    const queryClient = useQueryClient();
    const { notify } = useNotifications();
    const { toggleDrawer } = useAppLayout();
    const streaming = location.pathname.endsWith('/streaming');
    const videoFileId = Number(params.get('videoId'));
    const recordedId = Number(params.get('recordedId'));
    const goBack = useAppBack(`/recorded/detail/${recordedId.toString(10)}`);
    const mode = Number(params.get('mode'));
    const quality = params.get('quality') ?? '';
    const streamType: RecordedStreamType = params.get('type') === 'hls-ts' ? 'HLS-TS' : 'HLS';
    const subtitleIndexParam = params.get('subtitleIndex');
    const danmakuSubtitleIndexParam = params.get('danmakuSubtitleIndex');
    const streamSubtitleIndex = subtitleIndexParam === null || subtitleIndexParam === '-1' ? null : Number(subtitleIndexParam);
    const streamSubtitleFileKey = params.get('subtitleFileKey') ?? undefined;
    const validIds = Number.isSafeInteger(videoFileId) && videoFileId >= 0 && Number.isSafeInteger(recordedId) && recordedId >= 0;
    const valid = validIds && (!streaming || (Number.isSafeInteger(mode) && mode >= 0 && quality.length > 0));
    const [panelOpen, setPanelOpen] = usePlayerPanelOpen('recorded');
    const [panelMounted, setPanelMounted] = useState(panelOpen);
    const [panelTab, setPanelTab] = useState<PanelTab>('program');
    const [overlayVisible, setOverlayVisible] = useState(true);
    const [selectedSubtitleIndex, setSelectedSubtitleIndex] = useState<number | null>(null);
    const [selectedDanmakuSubtitleIndex, setSelectedDanmakuSubtitleIndex] = useState<number | null>(null);
    const [subtitleSelectionSignature, setSubtitleSelectionSignature] = useState<string | null>(null);
    const [subtitleExtractionReadyIdentity, setSubtitleExtractionReadyIdentity] = useState<string | null>(null);
    const [preparingSubtitleIndex, setPreparingSubtitleIndex] = useState<number | 'none' | null>(null);
    const [resumePosition, setResumePosition] = useState<number | null>(null);
    const [resumePlaying, setResumePlaying] = useState(true);

    useEffect(() => {
        if (panelOpen) {
            setPanelMounted(true);
            return;
        }

        const timer = window.setTimeout(() => setPanelMounted(false), 180);
        return () => window.clearTimeout(timer);
    }, [panelOpen]);
    const playerVideo = useRef<HTMLVideoElement | null>(null);
    const [progressVideo, setProgressVideo] = useState<HTMLVideoElement | null>(null);
    const autoWatchLastAttemptAt = useRef(0);
    const autoWatchInFlight = useRef(false);
    const autoWatchFailureNotified = useRef(false);
    const autoWatchRetryTimer = useRef<number | null>(null);
    const attemptAutoWatchRef = useRef<() => Promise<void>>(async () => {});
    const playbackStarted = useRef(false);
    const [comments, setComments] = useState<JikkyoComment[]>([]);
    const [nextCommentIndex, setNextCommentIndex] = useState<number | null>(null);
    const [commentStatus, setCommentStatus] = useState(streaming ? '実況過去ログを取得しています…' : 'ASS実況字幕を選択すると、再生中のコメントをここにも表示します。');
    const [commentAutoFollow, setCommentAutoFollow] = useState(true);
    const commentList = useRef<HTMLDivElement | null>(null);
    const expectedCommentScrollTop = useRef<number | null>(null);
    const recorded = useQuery({
        ...recordedDetailQueryOptions(recordedId, settings.isHalfWidthDisplayed),
        enabled: validIds,
    });
    const playbackUserId = typeof activeUser === 'number' ? activeUser : null;
    const playbackKey = ['recorded-playback', recordedId, playbackUserId] as const;
    const playback = useQuery({
        queryKey: playbackKey,
        queryFn: () => api.getRecordedPlayback(recordedId, playbackUserId!),
        enabled: validIds && playbackUserId !== null,
        retry: false,
    });
    const storedResumePosition =
        playbackUserId !== null &&
        settings.watchResumePlayback &&
        playback.data !== undefined &&
        playback.data.position >= 5 &&
        (playback.data.duration <= 0 || playback.data.position < playback.data.duration - 10)
            ? playback.data.position
            : null;
    const annictEpisodeKey = ['recorded-annict-episode', recordedId, viewerProfile.profileId] as const;
    const annictEpisode = useQuery({
        queryKey: annictEpisodeKey,
        queryFn: () => api.getRecordedAnnictEpisode(recordedId),
        enabled: validIds,
        retry: 2,
        retryDelay: 10_000,
        refetchInterval: query => (settings.annictAutoWatchMode !== 'disabled' && query.state.status === 'error' ? 60_000 : false),
    });
    const annictEpisodeRef = useRef(annictEpisode.data);
    const settingsRef = useRef(settings);
    annictEpisodeRef.current = annictEpisode.data;
    settingsRef.current = settings;
    const channels = useQuery({ queryKey: ['channels'], queryFn: api.getChannels, staleTime: 60_000, enabled: validIds });
    const config = useQuery({ queryKey: ['config'], queryFn: api.getConfig, staleTime: Number.POSITIVE_INFINITY, enabled: streaming });
    const selectedVideo = recorded.data?.videoFiles?.find(video => video.id === videoFileId);
    const { usesJikkyo, usesClientSubtitles, subtitleDanmaku } = getRecordedCommentPolicy(selectedVideo?.type, streaming, settings);
    const subtitles = useQuery({
        queryKey: ['video-subtitles', videoFileId],
        queryFn: () => api.getVideoSubtitles(videoFileId),
        enabled: validIds && selectedVideo?.type === 'encoded',
        staleTime: Number.POSITIVE_INFINITY,
    });
    const subtitleItems = useMemo(() => subtitles.data?.items ?? [], [subtitles.data]);
    const danmakuSubtitleItems = useMemo(() => subtitleItems.filter(subtitle => isDanmakuSubtitle(subtitle)), [subtitleItems]);
    const selectableSubtitleItems = useMemo(
        () => (subtitleDanmaku ? subtitleItems.filter(subtitle => !isDanmakuSubtitle(subtitle)) : subtitleItems),
        [subtitleDanmaku, subtitleItems],
    );
    const audioTracks = useQuery({
        queryKey: ['video-audio-tracks', videoFileId, playbackUserId],
        queryFn: () => api.getVideoAudioTracks(videoFileId, playbackUserId),
        enabled: valid && selectedVideo !== undefined,
        gcTime: 0,
        staleTime: Infinity,
        retry: 1,
    });
    type AudioSelection = { videoFileId: number; userId: number | null; index: number };
    const [audioSelection, setAudioSelection] = useState<AudioSelection | null>(null);
    const pendingAudio = useRef<AudioSelection | null>(null);
    const audioWrites = useRef(Promise.resolve());
    const audioApplied = useCallback(
        (index: number) => {
            const pending = pendingAudio.current;
            if (!pending || pending.videoFileId !== videoFileId || pending.userId !== playbackUserId || pending.index !== index) return;
            pendingAudio.current = null;
            if (playbackUserId === null) return;
            audioWrites.current = audioWrites.current
                .then(() => api.saveVideoAudioTrack(videoFileId, playbackUserId, index))
                .catch(() => {
                    notify('音声の選択を保存できませんでした。', 'warning');
                });
        },
        [notify, playbackUserId, videoFileId],
    );
    const tracks = audioTracks.data?.items;
    const savedIndex = audioTracks.data?.selectedAudioIndex;
    const initialAudio =
        tracks && tracks.length > 1 ? (tracks.find(track => track.audioIndex === savedIndex)?.audioIndex ?? tracks.find(track => track.isDefault)?.audioIndex ?? 0) : undefined;
    const audioIndex = audioSelection?.videoFileId === videoFileId && audioSelection.userId === playbackUserId ? audioSelection.index : initialAudio;
    const [failedMseFile, setFailedMseFile] = useState<number | null>(null);
    const playDefault = !streaming && failedMseFile !== videoFileId ? initialAudio : undefined;
    const streamAudioIndex = streaming ? audioIndex : undefined;
    const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
    const [playerWidth, setPlayerWidth] = useState(0);
    useLayoutEffect(() => {
        if (overlay === null) return;
        const measure = (): void => setPlayerWidth(overlay.clientWidth);
        const observer = new ResizeObserver(measure);
        observer.observe(overlay);
        measure();
        return () => observer.disconnect();
    }, [overlay]);
    const playerTrackSettings = useMemo<DPlayerTrackSetting[]>(() => {
        const controls: DPlayerTrackSetting[] = [];
        const tracks = audioTracks.data?.items;
        if (tracks !== undefined && tracks.length > 1 && (streaming || playDefault !== undefined)) {
            const current = audioIndex ?? playDefault ?? 0;
            controls.push({
                id: 'audio',
                label: '音声',
                value: String(current),
                options: tracks.map(track => ({
                    value: String(track.audioIndex),
                    label: [`音声 ${track.audioIndex + 1}`, track.title, track.language === 'und' ? undefined : track.language, track.codecName].filter(Boolean).join(' / '),
                })),
                onChange: value => {
                    const index = Number(value);
                    if (index === current || !tracks.some(track => track.audioIndex === index)) return;
                    const video = playerVideo.current;
                    if (streaming && video && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                        setResumePosition(video.currentTime);
                        setResumePlaying(!video.paused);
                    }
                    pendingAudio.current = { videoFileId, userId: playbackUserId, index };
                    setAudioSelection(pendingAudio.current);
                },
            });
        }
        if (!usesClientSubtitles) return controls;
        if (subtitleDanmaku && danmakuSubtitleItems.length > 0) {
            controls.push({
                id: 'danmaku',
                label: '弾幕',
                value: selectedDanmakuSubtitleIndex?.toString(10) ?? 'none',
                options: [
                    { value: 'none', label: '弾幕なし' },
                    ...danmakuSubtitleItems.map(subtitle => ({ value: subtitle.subtitleIndex.toString(10), label: subtitle.displayName })),
                ],
                onChange: value => setSelectedDanmakuSubtitleIndex(value === 'none' ? null : Number(value)),
            });
        }
        if (selectableSubtitleItems.length > 0) {
            controls.push({
                id: 'subtitle',
                label: '字幕',
                value: selectedSubtitleIndex?.toString(10) ?? 'none',
                options: [
                    { value: 'none', label: '字幕なし' },
                    ...selectableSubtitleItems.map(subtitle => ({ value: subtitle.subtitleIndex.toString(10), label: subtitle.displayName })),
                ],
                onChange: value => setSelectedSubtitleIndex(value === 'none' ? null : Number(value)),
            });
        }
        return controls;
    }, [
        danmakuSubtitleItems,
        selectableSubtitleItems,
        selectedDanmakuSubtitleIndex,
        selectedSubtitleIndex,
        subtitleDanmaku,
        audioIndex,
        audioTracks.data,
        playbackUserId,
        playDefault,
        streaming,
        videoFileId,
        usesClientSubtitles,
    ]);
    const hasTwoColumns = playerTrackSettings.length > 1 && playerTrackSettings[0].id === 'audio';
    // Leave room for the navigation buttons, channel logo and program title.
    const tracksInSettings = settings.watchSelectSubtitleInPlayerSettings || playerWidth < (hasTwoColumns ? 720 : 540);
    const selectedSubtitle = subtitles.data?.items.find(item => item.subtitleIndex === selectedSubtitleIndex);
    const selectedDanmakuSubtitle = subtitles.data?.items.find(item => item.subtitleIndex === selectedDanmakuSubtitleIndex);
    const currentSubtitleSelectionSignature = `${videoFileId.toString(10)}:${usesClientSubtitles ? 'client' : 'server'}:${subtitleDanmaku ? 'danmaku' : 'ass'}:${JSON.stringify(settings.watchSubtitlePreferredKeywords)}:${streaming ? JSON.stringify([subtitleIndexParam, danmakuSubtitleIndexParam]) : ''}`;
    const subtitleSelectionReady = subtitleSelectionSignature === currentSubtitleSelectionSignature;
    const subtitlePreviewStartAt = Math.max(0, (resumePosition ?? storedResumePosition ?? 0) - PLAY_SUBTITLE_PREVIEW_LOOK_BEHIND);
    const normalSubtitleEnabled =
        validIds &&
        usesClientSubtitles &&
        subtitleSelectionReady &&
        selectedSubtitleIndex !== null &&
        selectedSubtitle !== undefined &&
        (!subtitleDanmaku || !isDanmakuSubtitle(selectedSubtitle));
    const normalSubtitleTextQueryKey = ['video-subtitle-text', videoFileId, 'normal', selectedSubtitleIndex] as const;
    const normalSubtitleTextCached = queryClient.getQueryData(normalSubtitleTextQueryKey) !== undefined;
    const subtitleTextPreview = useQuery({
        queryKey: ['video-subtitle-text-preview', videoFileId, 'normal', selectedSubtitleIndex, subtitlePreviewStartAt],
        queryFn: ({ signal }) =>
            api.getVideoSubtitleText(
                videoFileId,
                selectedSubtitleIndex!,
                {
                    startAt: subtitlePreviewStartAt,
                    duration: PLAY_SUBTITLE_PREVIEW_DURATION,
                },
                signal,
            ),
        enabled: normalSubtitleEnabled && !normalSubtitleTextCached,
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
    });
    const danmakuSubtitleEnabled =
        validIds &&
        usesClientSubtitles &&
        subtitleSelectionReady &&
        subtitleDanmaku &&
        selectedDanmakuSubtitleIndex !== null &&
        selectedDanmakuSubtitle !== undefined &&
        isDanmakuSubtitle(selectedDanmakuSubtitle);
    const danmakuSubtitleTextQueryKey = ['video-subtitle-text', videoFileId, 'danmaku', selectedDanmakuSubtitleIndex] as const;
    const danmakuSubtitleTextCached = queryClient.getQueryData(danmakuSubtitleTextQueryKey) !== undefined;
    const danmakuSubtitleTextPreview = useQuery({
        queryKey: ['video-subtitle-text-preview', videoFileId, 'danmaku', selectedDanmakuSubtitleIndex, subtitlePreviewStartAt],
        queryFn: ({ signal }) =>
            api.getVideoSubtitleText(
                videoFileId,
                selectedDanmakuSubtitleIndex!,
                {
                    startAt: subtitlePreviewStartAt,
                    duration: PLAY_SUBTITLE_PREVIEW_DURATION,
                },
                signal,
            ),
        enabled: danmakuSubtitleEnabled && !danmakuSubtitleTextCached,
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
    });
    const startupSubtitlePreviewsSettled =
        (!normalSubtitleEnabled || normalSubtitleTextCached || subtitleTextPreview.isSuccess || subtitleTextPreview.isError) &&
        (!danmakuSubtitleEnabled || danmakuSubtitleTextCached || danmakuSubtitleTextPreview.isSuccess || danmakuSubtitleTextPreview.isError);
    const subtitleText = useQuery({
        // Keep the ordinary and danmaku tracks in separate query namespaces.
        // Their numeric subtitleIndex values come from the same file and can
        // otherwise share a cache entry while the two selectors are changing.
        queryKey: normalSubtitleTextQueryKey,
        queryFn: ({ signal }) => api.getVideoSubtitleText(videoFileId, selectedSubtitleIndex!, undefined, signal),
        // Do not let one track's full-file extraction compete with another
        // track that is still being prepared for initial playback.
        enabled: normalSubtitleEnabled && startupSubtitlePreviewsSettled,
        staleTime: Number.POSITIVE_INFINITY,
    });
    const danmakuSubtitleText = useQuery({
        queryKey: danmakuSubtitleTextQueryKey,
        queryFn: ({ signal }) => api.getVideoSubtitleText(videoFileId, selectedDanmakuSubtitleIndex!, undefined, signal),
        enabled: danmakuSubtitleEnabled && startupSubtitlePreviewsSettled,
        staleTime: Number.POSITIVE_INFINITY,
    });
    const commentTrackEnabled = subtitleDanmaku ? danmakuSubtitleEnabled : normalSubtitleEnabled && isNicoJkSubtitle(selectedSubtitle);
    const commentPreview = subtitleDanmaku ? danmakuSubtitleTextPreview : subtitleTextPreview;
    const commentFullText = subtitleDanmaku ? danmakuSubtitleText : subtitleText;
    const waitingForCommentText = commentTrackEnabled && commentPreview.data === undefined && commentFullText.data === undefined;
    const prioritySubtitleFullExtractionsSettled =
        (normalSubtitleEnabled || danmakuSubtitleEnabled) &&
        (!normalSubtitleEnabled || subtitleText.isSuccess || subtitleText.isError) &&
        (!danmakuSubtitleEnabled || danmakuSubtitleText.isSuccess || danmakuSubtitleText.isError);
    const startupSubtitleExtractionsSettled = subtitles.isError || (subtitleSelectionReady && !subtitles.isPending && startupSubtitlePreviewsSettled);
    useEffect(() => {
        if (streaming || !usesClientSubtitles || !settings.watchWaitForPlaySubtitleExtraction || !startupSubtitleExtractionsSettled) return;
        setSubtitleExtractionReadyIdentity(currentSubtitleSelectionSignature);
    }, [currentSubtitleSelectionSignature, settings.watchWaitForPlaySubtitleExtraction, startupSubtitleExtractionsSettled, streaming, usesClientSubtitles]);
    const playbackBlockedForSubtitleExtraction =
        !streaming && usesClientSubtitles && settings.watchWaitForPlaySubtitleExtraction && subtitleExtractionReadyIdentity !== currentSubtitleSelectionSignature;
    useEffect(() => {
        if (streaming || !subtitleSelectionReady || !prioritySubtitleFullExtractionsSettled) return;

        const prioritySubtitleIndexes = new Set<number>();
        if (normalSubtitleEnabled && selectedSubtitleIndex !== null) prioritySubtitleIndexes.add(selectedSubtitleIndex);
        if (danmakuSubtitleEnabled && selectedDanmakuSubtitleIndex !== null) prioritySubtitleIndexes.add(selectedDanmakuSubtitleIndex);
        const remainingSubtitles = subtitleItems.filter(subtitle => !prioritySubtitleIndexes.has(subtitle.subtitleIndex));
        let disposed = false;

        const prefetchRemainingSubtitles = async (): Promise<void> => {
            for (const subtitle of remainingSubtitles) {
                if (disposed) return;
                const role = subtitleDanmaku && isDanmakuSubtitle(subtitle) ? 'danmaku' : 'normal';
                try {
                    await queryClient.prefetchQuery({
                        queryKey: ['video-subtitle-text', videoFileId, role, subtitle.subtitleIndex],
                        queryFn: () => api.getVideoSubtitleText(videoFileId, subtitle.subtitleIndex),
                        retry: false,
                        staleTime: Number.POSITIVE_INFINITY,
                    });
                } catch {
                    // Background preparation must not interrupt playback or
                    // prevent the remaining subtitle tracks from being tried.
                }
            }
        };
        void prefetchRemainingSubtitles();
        return () => {
            disposed = true;
        };
    }, [
        danmakuSubtitleEnabled,
        normalSubtitleEnabled,
        prioritySubtitleFullExtractionsSettled,
        queryClient,
        selectedDanmakuSubtitleIndex,
        selectedSubtitleIndex,
        subtitleDanmaku,
        streaming,
        subtitleItems,
        subtitleSelectionReady,
        videoFileId,
    ]);
    const ruleId = recorded.data?.ruleId;
    const relatedSearch = recorded.data === undefined ? undefined : createRecordedRelatedSearchOption(recorded.data);
    const rule = useQuery({ queryKey: ['rule', ruleId], queryFn: () => api.getRule(ruleId!), enabled: ruleId !== undefined });
    const ruleRecords = useQuery({
        queryKey: ['recorded-related-search', relatedSearch?.ruleId, relatedSearch?.keyword, settings.isHalfWidthDisplayed],
        queryFn: () => api.getRecorded({ isHalfWidth: settings.isHalfWidthDisplayed, ...relatedSearch, offset: 0, limit: 100, isReverse: true }),
        enabled: relatedSearch !== undefined,
    });
    const item = recorded.data;
    const streamingOptions = useMemo(() => getRecordedStreamOptions(selectedVideo ?? null, config.data), [config.data, selectedVideo]);
    const selectedStreamingOption = streamingOptions.find(option => option.type === streamType);
    const streamingQualityOptions = useMemo(() => (selectedStreamingOption?.qualities ?? []).map((name, index) => ({ index, name })), [selectedStreamingOption?.qualities]);

    const replaceComments = useCallback((nextComments: JikkyoComment[]): void => setComments(nextComments), []);
    const updateCommentPosition = useCallback((index: number): void => setNextCommentIndex(index), []);
    const resetComments = useCallback((): void => {
        setComments([]);
        setNextCommentIndex(null);
        setCommentAutoFollow(true);
        expectedCommentScrollTop.current = null;
    }, []);
    const updateCommentStatus = useCallback((detail: string): void => setCommentStatus(detail), []);
    const updateControlsVisibility = useCallback((visible: boolean): void => setOverlayVisible(visible), []);
    const updatePlayerVideo = useCallback((video: HTMLVideoElement | null): void => {
        playerVideo.current = video;
        setProgressVideo(video);
    }, []);

    const attemptAutoWatch = useCallback(async (): Promise<void> => {
        const info = annictEpisodeRef.current;
        if (
            settingsRef.current.annictAutoWatchMode === 'disabled' ||
            info?.state !== 'matched' ||
            info.watched ||
            !info.writeConfigured ||
            autoWatchInFlight.current ||
            Date.now() - autoWatchLastAttemptAt.current < 60_000
        ) {
            return;
        }
        autoWatchInFlight.current = true;
        autoWatchLastAttemptAt.current = Date.now();
        try {
            const result = await api.markRecordedAnnictEpisodeWatched(recordedId, {
                markWorkWatchedOnFinalEpisode: settingsRef.current.annictMarkWatchedOnFinalEpisode,
                disableRulesOnFinalEpisode: settingsRef.current.annictMarkWatchedOnFinalEpisode && settingsRef.current.annictDisableRulesOnFinalEpisode,
            });
            annictEpisodeRef.current = result;
            queryClient.setQueryData(['recorded-annict-episode', recordedId, viewerProfile.profileId], result);
            autoWatchFailureNotified.current = false;
            if (autoWatchRetryTimer.current !== null) {
                window.clearTimeout(autoWatchRetryTimer.current);
                autoWatchRetryTimer.current = null;
            }
            notify('Annictへ「見た」を自動記録しました。', 'success');
        } catch (error) {
            if (!autoWatchFailureNotified.current) {
                autoWatchFailureNotified.current = true;
                notify(`Annictへ自動記録できませんでした。再生は継続します: ${error instanceof Error ? error.message : String(error)}`, 'warning');
            }
            if (autoWatchRetryTimer.current === null) {
                autoWatchRetryTimer.current = window.setTimeout(() => {
                    autoWatchRetryTimer.current = null;
                    autoWatchLastAttemptAt.current = 0;
                    void attemptAutoWatchRef.current();
                }, 60_000);
            }
        } finally {
            autoWatchInFlight.current = false;
        }
    }, [notify, queryClient, recordedId, viewerProfile.profileId]);
    attemptAutoWatchRef.current = attemptAutoWatch;

    useEffect(() => {
        autoWatchLastAttemptAt.current = 0;
        autoWatchInFlight.current = false;
        autoWatchFailureNotified.current = false;
        playbackStarted.current = false;
        if (autoWatchRetryTimer.current !== null) {
            window.clearTimeout(autoWatchRetryTimer.current);
            autoWatchRetryTimer.current = null;
        }
    }, [recordedId, viewerProfile.profileId]);
    useEffect(
        () => () => {
            if (autoWatchRetryTimer.current !== null) window.clearTimeout(autoWatchRetryTimer.current);
        },
        [],
    );

    useEffect(() => {
        if (playbackStarted.current && settings.annictAutoWatchMode === 'start' && annictEpisode.data?.state === 'matched') {
            void attemptAutoWatch();
        }
    }, [annictEpisode.data, attemptAutoWatch, settings.annictAutoWatchMode]);

    useEffect(() => {
        if (progressVideo === null || playbackUserId === null) return;
        const sessionId = createSessionId();
        let pending: { sample: RecordedPlaybackSample; total: number } | null = null;
        let accumulatedTotal = 0;
        let acknowledgedTotal = 0;
        let sending = false;
        let retryTimer: number | null = null;
        let disposed = false;

        const drain = async (): Promise<void> => {
            if (sending || pending === null) return;
            sending = true;
            while (pending !== null) {
                const latest: { sample: RecordedPlaybackSample; total: number } = pending;
                const targetTotal = Math.min(latest.total, acknowledgedTotal + 30);
                pending = latest.total > targetTotal ? latest : null;
                try {
                    const result = await api.updateRecordedPlayback(
                        recordedId,
                        {
                            position: latest.sample.position,
                            duration: latest.sample.duration,
                            sessionId,
                            sessionWatchedSeconds: targetTotal,
                            observedAt: latest.sample.observedAt,
                        },
                        playbackUserId,
                    );
                    acknowledgedTotal = targetTotal;
                    if (
                        settingsRef.current.annictAutoWatchMode === 'progress' &&
                        result.duration > 0 &&
                        (result.watchedSeconds / result.duration) * 100 >= settingsRef.current.annictAutoWatchThresholdPercent
                    ) {
                        void attemptAutoWatch();
                    }
                } catch (error) {
                    const newer = pending;
                    pending = newer ?? latest;
                    console.warn('[RecordedWatch:playback-progress]', error);
                    if (!disposed && retryTimer === null) {
                        retryTimer = window.setTimeout(() => {
                            retryTimer = null;
                            void drain();
                        }, 15_000);
                    }
                    break;
                }
            }
            sending = false;
        };
        const queue = (sample: RecordedPlaybackSample): void => {
            accumulatedTotal += sample.watchedSecondsDelta;
            pending = { sample, total: accumulatedTotal };
            void drain();
        };
        const tracker = new RecordedPlaybackTracker({
            video: progressVideo,
            onStart: () => {
                playbackStarted.current = true;
                if (settingsRef.current.annictAutoWatchMode === 'start') void attemptAutoWatch();
            },
            onProgress: queue,
        });
        return () => {
            tracker.destroy();
            disposed = true;
            if (retryTimer !== null) window.clearTimeout(retryTimer);
        };
    }, [attemptAutoWatch, playbackUserId, progressVideo, recordedId]);

    useEffect(() => {
        setSelectedSubtitleIndex(null);
        setSelectedDanmakuSubtitleIndex(null);
        setSubtitleSelectionSignature(null);
    }, [videoFileId]);
    useEffect(() => {
        setResumePosition(null);
        setResumePlaying(true);
    }, [activeUser, recordedId, streaming, videoFileId]);
    useEffect(() => {
        if (!usesClientSubtitles || subtitles.data === undefined) return;
        if (!subtitleDanmaku) {
            setSelectedSubtitleIndex(preferredSubtitleIndex(subtitles.data.items, settings.watchSubtitlePreferredKeywords));
            setSelectedDanmakuSubtitleIndex(null);
            setSubtitleSelectionSignature(currentSubtitleSelectionSignature);
            return;
        }

        const normalSubtitles = subtitles.data.items.filter(subtitle => !isDanmakuSubtitle(subtitle));
        const danmakuSubtitles = subtitles.data.items.filter(subtitle => isDanmakuSubtitle(subtitle));
        const preferredDanmaku = preferredSubtitleIndex(danmakuSubtitles, settings.watchSubtitlePreferredKeywords);
        const preferredNormal = preferredSubtitleIndex(normalSubtitles, settings.watchSubtitlePreferredKeywords);
        setSelectedDanmakuSubtitleIndex(
            initialSubtitleIndex(danmakuSubtitles, streaming ? danmakuSubtitleIndexParam : null, preferredDanmaku ?? danmakuSubtitles[0]?.subtitleIndex ?? null),
        );
        // When the priority keyword only matches the danmaku track, do not
        // accidentally reuse that track as an ordinary subtitle.
        setSelectedSubtitleIndex(initialSubtitleIndex(normalSubtitles, streaming ? subtitleIndexParam : null, preferredNormal));
        setSubtitleSelectionSignature(currentSubtitleSelectionSignature);
    }, [
        currentSubtitleSelectionSignature,
        subtitleDanmaku,
        settings.watchSubtitlePreferredKeywords,
        usesClientSubtitles,
        subtitles.data,
        streaming,
        subtitleIndexParam,
        danmakuSubtitleIndexParam,
    ]);
    useEffect(() => {
        setCommentStatus(
            usesJikkyo
                ? 'TS録画の実況過去ログを取得しています…'
                : usesClientSubtitles
                  ? subtitleDanmaku
                      ? '弾幕字幕を選択すると、danmakuで表示した内容をここにも表示します。'
                      : 'ASS実況字幕を選択すると、再生中のコメントをここにも表示します。'
                  : selectedVideo?.type === 'encoded'
                    ? 'エンコード済みSTREAMINGでは、選択した字幕を映像へ焼き込んで再生します。'
                    : '録画ファイル情報を確認しています…',
        );
    }, [recordedId, selectedVideo?.type, subtitleDanmaku, usesClientSubtitles, usesJikkyo, videoFileId]);
    useEffect(() => {
        if (usesClientSubtitles) {
            setCommentStatus(
                subtitleDanmaku
                    ? selectedDanmakuSubtitleIndex === null
                        ? '弾幕字幕を選択すると、danmakuで表示します。'
                        : '選択中の字幕をdanmakuで再生しています…'
                    : selectedSubtitleIndex === null
                      ? 'ASS字幕を選択すると、再生中のコメントをここにも表示します。'
                      : isNicoJkSubtitle(selectedSubtitle)
                        ? 'ASS実況コメントを再生しています…'
                        : '選択中のASS字幕は実況コメントではありません。',
            );
        }
    }, [selectedDanmakuSubtitleIndex, selectedSubtitle, selectedSubtitleIndex, subtitleDanmaku, usesClientSubtitles]);
    const scrollCommentsToCurrent = useCallback((): number | null => {
        const list = commentList.current;
        if (panelTab !== 'comments' || list === null || nextCommentIndex === null || comments.length === 0) return null;
        return window.requestAnimationFrame(() => {
            if (commentList.current !== list) return;
            const index = Math.max(0, Math.min(nextCommentIndex - 1, comments.length - 1));
            const item = list.querySelector<HTMLElement>(`[data-comment-index="${index.toString(10)}"]`);
            if (item === null) return;
            const listRect = list.getBoundingClientRect();
            const itemRect = item.getBoundingClientRect();
            const desiredScrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, list.scrollTop + itemRect.top - listRect.top - list.clientHeight * 0.65));
            expectedCommentScrollTop.current = desiredScrollTop;
            list.scrollTop = desiredScrollTop;
        });
    }, [comments, nextCommentIndex, panelTab]);
    const handleCommentScroll = useCallback(
        (list: HTMLDivElement): void => {
            const expected = expectedCommentScrollTop.current;
            if (commentAutoFollow && expected !== null && Math.abs(list.scrollTop - expected) > 4) setCommentAutoFollow(false);
        },
        [commentAutoFollow],
    );
    const returnCommentsToCurrent = useCallback((): void => {
        setCommentAutoFollow(true);
        scrollCommentsToCurrent();
    }, [scrollCommentsToCurrent]);
    useEffect(() => {
        if (!commentAutoFollow) return;
        const frame = scrollCommentsToCurrent();
        return () => {
            if (frame !== null) window.cancelAnimationFrame(frame);
        };
    }, [commentAutoFollow, scrollCommentsToCurrent]);
    const channel = channels.data?.find(value => value.id === item?.channelId);
    const changeStreamingQuality = useCallback(
        (nextMode: number): void => {
            if (!streaming || selectedStreamingOption === undefined || nextMode === mode) return;
            const nextQuality = selectedStreamingOption.qualities[nextMode];
            if (nextQuality === undefined) return;

            const video = playerVideo.current;
            const nextPosition = video?.currentTime ?? 0;
            const shouldResume = video !== null && !video.paused;
            const next = new URLSearchParams(params);
            next.set('mode', nextMode.toString(10));
            next.set('quality', nextQuality);
            setResumePosition(nextPosition);
            setResumePlaying(shouldResume);
            saveRecordedSelectStreamSettings({
                type: streamType,
                mode: nextMode,
                subtitleIndex: usesClientSubtitles ? selectedSubtitleIndex : streamSubtitleIndex,
                danmakuSubtitleIndex: subtitleDanmaku ? selectedDanmakuSubtitleIndex : loadRecordedSelectStreamSettings().danmakuSubtitleIndex,
            });
            setParams(next, { replace: true });
        },
        [
            mode,
            params,
            selectedStreamingOption,
            setParams,
            streamSubtitleIndex,
            streamType,
            streaming,
            usesClientSubtitles,
            subtitleDanmaku,
            selectedSubtitleIndex,
            selectedDanmakuSubtitleIndex,
        ],
    );
    const restoreOriginalAudio = useCallback(() => {
        const video = playerVideo.current;
        if (video && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
            setResumePosition(video.currentTime);
            setResumePlaying(!video.paused);
        }
        setFailedMseFile(videoFileId);
        pendingAudio.current = null;
        setAudioSelection(null);
        notify('音声切り替えを利用できないため、通常再生に戻します。', 'warning');
    }, [notify, videoFileId]);
    const rejectAudioTrack = useCallback(
        (previous: number) => {
            pendingAudio.current = null;
            setAudioSelection({ videoFileId, userId: playbackUserId, index: previous });
            notify('選択した音声を再生できません。', 'warning');
        },
        [notify, playbackUserId, videoFileId],
    );
    const source = useMemo<PlayerSource | null>(() => {
        if (!valid || selectedVideo === undefined) return null;
        if (!streaming)
            return {
                src: getRecordedVideoPlayURL(videoFileId, playDefault),
                mseAudio: playDefault === undefined ? undefined : { index: playDefault, fallback: restoreOriginalAudio, rejected: rejectAudioTrack, applied: audioApplied },
                type: 'normal',
                enableAribSubtitle: false,
                commentsUrl: usesJikkyo ? withBasePath(`/api/videos/${videoFileId.toString(10)}/comments`) : undefined,
            };
        const vodSessionId = createSessionId();
        return {
            src: getRecordedStreamURL(
                videoFileId,
                streamType,
                mode,
                quality,
                settings,
                usesClientSubtitles ? -1 : streamSubtitleIndex,
                usesClientSubtitles ? undefined : streamSubtitleFileKey,
                resumePosition ?? storedResumePosition ?? 0,
                vodSessionId,
                streamAudioIndex,
            ),
            type: 'hls',
            onStreamReady: streamAudioIndex === undefined ? undefined : () => audioApplied(streamAudioIndex),
            enableAribSubtitle: selectedVideo.type === 'ts' && streamType === 'HLS-TS',
            commentsUrl: usesJikkyo ? withBasePath(`/api/videos/${videoFileId.toString(10)}/comments`) : undefined,
            vodSessionId,
        };
    }, [
        streamAudioIndex,
        audioApplied,
        playDefault,
        rejectAudioTrack,
        mode,
        restoreOriginalAudio,
        quality,
        recordedId,
        resumePosition,
        selectedVideo,
        settings,
        storedResumePosition,
        streamSubtitleFileKey,
        streamSubtitleIndex,
        streamType,
        streaming,
        valid,
        videoFileId,
        usesJikkyo,
        usesClientSubtitles,
    ]);

    const changeStreamingSubtitle = async (index: number | null): Promise<void> => {
        if (!streaming || selectedVideo?.type !== 'encoded' || preparingSubtitleIndex !== null || streamSubtitleIndex === index) return;
        const video = playerVideo.current;
        const nextPosition = video?.currentTime ?? 0;
        const shouldResume = video !== null && !video.paused;
        setPreparingSubtitleIndex(index ?? 'none');
        try {
            const prepared = index === null ? undefined : await api.prepareVideoSubtitle(videoFileId, index);
            const next = new URLSearchParams(params);
            next.set('subtitleIndex', index === null ? '-1' : index.toString(10));
            if (prepared === undefined) next.delete('subtitleFileKey');
            else next.set('subtitleFileKey', prepared.subtitleFileKey);
            setResumePosition(nextPosition);
            setResumePlaying(shouldResume);
            setParams(next, { replace: true });
        } catch (error) {
            notify(`字幕の切り替えに失敗しました: ${error instanceof Error ? error.message : String(error)}`, 'error');
        } finally {
            setPreparingSubtitleIndex(null);
        }
    };

    const panelContent = (): ReactNode => {
        if (item === undefined) return <CircularProgress sx={{ m: 3 }} />;
        if (panelTab === 'program') return <ProgramPanel item={item} channel={channel} />;
        if (panelTab === 'rules') {
            return (
                <RulePanel
                    rule={rule.data}
                    searchKeyword={relatedSearch?.keyword}
                    records={ruleRecords.data?.records ?? []}
                    currentId={item.id}
                    onSelect={id => void navigate(`/recorded/detail/${id.toString(10)}`, { state: { appBack: createPath(location) } })}
                />
            );
        }
        if (panelTab === 'comments') {
            return streaming && !usesJikkyo && !usesClientSubtitles ? (
                <SubtitlePanel
                    subtitles={subtitles.data?.items ?? []}
                    selectedIndex={streamSubtitleIndex}
                    preparingIndex={preparingSubtitleIndex}
                    enabled={selectedVideo?.type === 'encoded'}
                    onSelect={index => void changeStreamingSubtitle(index)}
                />
            ) : (
                <CommentPanel
                    comments={comments}
                    commentCountKnown={!waitingForCommentText}
                    status={
                        waitingForCommentText ? (commentPreview.isError ? '弾幕字幕の先行取得に失敗しました。全件を取得しています…' : '弾幕字幕を取得しています…') : commentStatus
                    }
                    listRef={commentList}
                    autoFollow={commentAutoFollow}
                    onScroll={handleCommentScroll}
                    onReturnToCurrent={returnCommentsToCurrent}
                    subtitleError={
                        commentTrackEnabled && commentFullText.isError && !commentFullText.isFetching
                            ? { message: '弾幕字幕の全体を取得できませんでした。', onRetry: () => void commentFullText.refetch() }
                            : undefined
                    }
                />
            );
        }
        return <TwitterPanel programTitle={item.name} channelName={channel?.name} videoSelector=".recorded-dplayer video" />;
    };

    return (
        <Box sx={{ minHeight: '100dvh', height: { lg: '100dvh' }, overflow: { lg: 'hidden' }, bgcolor: 'background.default', color: '#fff' }}>
            {!valid ? (
                <Alert severity="error" sx={{ m: 2 }}>
                    再生パラメーターが正しくありません。録画詳細から再生方法を選び直してください。
                </Alert>
            ) : recorded.isPending || (playbackUserId !== null && playback.isPending) || (valid && selectedVideo !== undefined && audioTracks.isPending) ? (
                <Stack spacing={1.5} sx={{ minHeight: '100dvh', alignItems: 'center', justifyContent: 'center' }}>
                    <CircularProgress />
                    <Typography color="text.secondary">録画ファイル情報を取得しています…</Typography>
                </Stack>
            ) : recorded.error !== null ? (
                <Alert severity="error" sx={{ m: 2 }}>
                    録画情報を取得できません: {recorded.error.message}
                </Alert>
            ) : source === null ? (
                <Alert severity="error" sx={{ m: 2 }}>
                    指定された録画ファイルが見つかりません。録画詳細から再生方法を選び直してください。
                </Alert>
            ) : (
                <Box
                    sx={{
                        minHeight: '100dvh',
                        height: { lg: '100dvh' },
                        display: 'grid',
                        gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: panelOpen || panelMounted ? 'minmax(0, 1fr) 380px' : 'minmax(0, 1fr) 0px' },
                        gridTemplateRows: { xs: 'auto auto', lg: 'minmax(0, 1fr)' },
                        overflow: { lg: 'hidden' },
                    }}
                >
                    <Box component="section" sx={{ minWidth: 0, minHeight: 0, height: { lg: '100dvh' }, overflow: 'hidden', bgcolor: 'background.default' }}>
                        <RecordedPlayer
                            source={source}
                            playAudioIndex={playDefault === undefined ? undefined : (audioIndex ?? playDefault)}
                            subtitleText={usesClientSubtitles ? (subtitleText.data?.subtitleText ?? subtitleTextPreview.data?.subtitleText ?? null) : null}
                            subtitleIsNicoJk={usesClientSubtitles && !subtitleDanmaku && isNicoJkSubtitle(selectedSubtitle)}
                            danmakuSubtitleText={usesClientSubtitles ? (danmakuSubtitleText.data?.subtitleText ?? danmakuSubtitleTextPreview.data?.subtitleText ?? null) : null}
                            subtitleDanmaku={subtitleDanmaku}
                            commentSubtitleIndex={subtitleDanmaku ? selectedDanmakuSubtitleIndex : selectedSubtitleIndex}
                            forceSubtitleStroke={settings.isForceEnableSubtitleStroke}
                            danmakuHighRefreshRate={settings.watchDanmakuHighRefreshRate}
                            danmakuFrameRateLimit={settings.watchDanmakuFrameRateLimit}
                            webkitPlaybackMode={settings.webkitPlaybackMode}
                            persistentBottomControls={settings.watchPersistentBottomControls}
                            showVolumePercent={settings.watchShowVolumePercent}
                            trackSettings={tracksInSettings ? playerTrackSettings : []}
                            volumeBoostEnabled={settings.watchVolumeBoostEnabled}
                            volumeBoostMaxPercent={settings.watchVolumeBoostMaxPercent}
                            onCommentsChange={replaceComments}
                            onCommentPositionChange={updateCommentPosition}
                            onCommentsReset={resetComments}
                            onCommentStatus={updateCommentStatus}
                            onControlsVisibilityChange={updateControlsVisibility}
                            onVideoReady={updatePlayerVideo}
                            startPosition={resumePosition ?? storedResumePosition}
                            resumePlaying={resumePlaying}
                            sessionIdentity={`${String(activeUser ?? 'none')}:${viewerProfile.profileId?.toString(10) ?? 'none'}:${viewerProfile.sessionToken ?? 'locked'}`}
                            qualityOptions={streaming ? streamingQualityOptions : undefined}
                            selectedQualityIndex={streaming ? mode : undefined}
                            onQualityChange={streaming ? changeStreamingQuality : undefined}
                            playbackBlocked={playbackBlockedForSubtitleExtraction}
                        >
                            <Box
                                ref={setOverlay}
                                sx={{
                                    position: 'absolute',
                                    inset: '0 0 auto',
                                    zIndex: 7,
                                    minHeight: { xs: 54, sm: 64 },
                                    px: { xs: 0.25, sm: 0.75 },
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: { xs: 0.1, sm: 0.5 },
                                    color: '#fff',
                                    background: 'linear-gradient(to bottom, rgba(5,9,14,.68), rgba(5,9,14,.24) 66%, transparent)',
                                    opacity: overlayVisible ? 1 : 0,
                                    transform: overlayVisible ? 'translateY(0)' : 'translateY(-8px)',
                                    pointerEvents: overlayVisible ? 'auto' : 'none',
                                    transition: 'opacity 120ms ease, transform 120ms ease',
                                }}
                            >
                                <Tooltip title="メニュー">
                                    <IconButton color="inherit" onClick={toggleDrawer} aria-label="メニュー">
                                        <MenuOutlined />
                                    </IconButton>
                                </Tooltip>
                                <Tooltip title="録画詳細へ戻る">
                                    <IconButton color="inherit" onClick={goBack} aria-label="録画詳細へ戻る">
                                        <ArrowBackOutlined />
                                    </IconButton>
                                </Tooltip>
                                {channel?.hasLogoData === true && (
                                    <Box
                                        component="img"
                                        src={withBasePath(`/api/channels/${channel.id}/logo`)}
                                        alt=""
                                        sx={{ width: { xs: 38, sm: 50 }, height: 30, objectFit: 'contain', mx: 0.35 }}
                                    />
                                )}
                                <Box sx={{ minWidth: 0, flex: 1 }}>
                                    <Typography variant="caption" sx={{ color: 'rgba(255,255,255,.68)', fontWeight: 700, display: 'block' }} noWrap>
                                        {channel?.name ?? '録画再生'}
                                    </Typography>
                                    <Typography sx={{ fontSize: { xs: '0.82rem', sm: '1rem' }, fontWeight: 800 }} noWrap>
                                        {item?.name ?? '録画情報を取得中...'}
                                    </Typography>
                                </Box>
                                {audioTracks.isError && audioTracks.data === undefined && (
                                    <Button color="inherit" size="small" disabled={audioTracks.isFetching} onClick={() => void audioTracks.refetch()}>
                                        音声一覧を再取得
                                    </Button>
                                )}
                                {!tracksInSettings && playerTrackSettings.length > 0 && (
                                    <Box sx={{ display: 'grid', gridTemplateColumns: hasTwoColumns ? '170px 170px' : '170px', gap: 0.25 }}>
                                        {playerTrackSettings.map(control => (
                                            <FormControl
                                                key={control.id}
                                                variant="filled"
                                                size="small"
                                                sx={{ gridColumn: control.id !== 'audio' && hasTwoColumns ? 2 : 1, minWidth: 0, bgcolor: 'rgba(0,0,0,.38)', borderRadius: 1 }}
                                            >
                                                <InputLabel sx={{ color: 'rgba(255,255,255,.72)' }}>{control.label}</InputLabel>
                                                <Select
                                                    inputProps={{ 'aria-label': control.label }}
                                                    value={control.value}
                                                    onChange={event => control.onChange(event.target.value)}
                                                    sx={{ color: '#fff' }}
                                                >
                                                    {control.options.map(option => (
                                                        <MenuItem key={option.value} value={option.value}>
                                                            {option.label}
                                                        </MenuItem>
                                                    ))}
                                                </Select>
                                            </FormControl>
                                        ))}
                                    </Box>
                                )}
                                <Tooltip title={panelOpen ? '情報欄を閉じる' : '情報欄を開く'}>
                                    <IconButton color={panelOpen ? 'primary' : 'inherit'} onClick={() => setPanelOpen(value => !value)} aria-label="情報欄">
                                        <InfoOutlined />
                                    </IconButton>
                                </Tooltip>
                            </Box>
                        </RecordedPlayer>
                    </Box>
                    <Box
                        component="aside"
                        aria-hidden={!panelOpen}
                        sx={{
                            minHeight: 0,
                            minWidth: 0,
                            height: { xs: panelOpen ? '72dvh' : 0, lg: '100dvh' },
                            display: 'flex',
                            flexDirection: 'column',
                            color: 'text.primary',
                            bgcolor: 'background.paper',
                            borderLeft: { lg: panelOpen || panelMounted ? 1 : 0 },
                            borderTop: { xs: panelOpen || panelMounted ? 1 : 0, lg: 0 },
                            borderColor: 'divider',
                            overflow: 'hidden',
                            opacity: panelOpen ? 1 : 0,
                            transform: { xs: panelOpen ? 'translateY(0)' : 'translateY(-6px)', lg: panelOpen ? 'translateX(0)' : 'translateX(8px)' },
                            pointerEvents: panelOpen ? 'auto' : 'none',
                            transition: theme =>
                                theme.transitions.create(['height', 'opacity', 'transform'], {
                                    duration: 160,
                                    easing: theme.transitions.easing.easeInOut,
                                }),
                            '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
                            '@media (max-width: 600px) and (orientation: portrait)': {
                                height: panelOpen ? (settings.watchPersistentBottomControls ? 'calc(100dvh - 56.25vw - 56px)' : 'calc(100dvh - 56.25vw)') : 0,
                            },
                        }}
                    >
                        {(panelOpen || panelMounted) && (
                            <>
                                <Box sx={{ minHeight: 0, flex: 1, overflowY: panelTab === 'comments' ? 'hidden' : 'auto' }}>{panelContent()}</Box>
                                <BottomNavigation
                                    showLabels
                                    value={panelTab}
                                    onChange={(_event, value: PanelTab) => setPanelTab(value)}
                                    sx={{ flex: '0 0 auto', height: 72, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
                                >
                                    <BottomNavigationAction value="program" label="番組情報" icon={<InfoOutlined />} />
                                    <BottomNavigationAction value="rules" label="ルール" icon={<RuleOutlined />} />
                                    <BottomNavigationAction
                                        value="comments"
                                        label={streaming && !usesJikkyo && !usesClientSubtitles ? '字幕' : 'コメント'}
                                        icon={streaming && !usesJikkyo && !usesClientSubtitles ? <SubtitlesOutlined /> : <ChatBubbleOutlineOutlined />}
                                    />
                                    <BottomNavigationAction value="twitter" label="Twitter" icon={<Twitter />} />
                                </BottomNavigation>
                            </>
                        )}
                    </Box>
                </Box>
            )}
        </Box>
    );
}
