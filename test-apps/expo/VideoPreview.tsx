import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { createVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import type { LocalReplayPreview } from './local-media';

export default function VideoPreview({ clip }: { clip: LocalReplayPreview }) {
  const [playback, setPlayback] = useState<{ clip: LocalReplayPreview; player: VideoPlayer | null }>();
  useEffect(() => {
    let player: VideoPlayer;
    try { player = createVideoPlayer(clip.uri ?? null); }
    catch { setPlayback({ clip, player: null }); return; }
    setPlayback({ clip, player });
    let stopped: Promise<void> | undefined;
    const stop = () => stopped ??= (async () => {
      try { player.pause(); } catch {}
      try { await player.replaceAsync(null); } catch {}
    })();
    clip.stop = stop;
    // Create in the effect so Strict Mode always mounts a live player.
    return () => { void stop().then(() => { try { player.release(); } catch {} }); };
  }, [clip]);
  if (playback?.clip !== clip) return null;
  return playback.player
    ? <VideoView testID="test.previewVideo" player={playback.player} nativeControls contentFit="contain" style={{ width: '100%', height: 220 }} />
    : <Text>Video playback is unavailable. The local recording is still collected.</Text>;
}
